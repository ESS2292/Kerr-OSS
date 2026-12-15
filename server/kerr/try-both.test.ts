import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTryBothRun,
  decideTryBothVerdict,
  dispatchTryBothRun,
  evaluateTryBothRun,
  type TryBothWorkerHost,
} from "./try-both.ts";
import { createKerrRoadmapRoutes } from "../routes/kerr-roadmap.ts";
import type { RouteContext } from "../routes/table.ts";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function makeGitFixture() {
  const root = mkdtempSync(join(tmpdir(), "kerr-try-both-"));
  roots.push(root);
  const repo = join(root, "repo");
  const data = join(root, "data");
  mkdirSync(repo);
  mkdirSync(data);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@kerr.local");
  git("config", "user.name", "Test");
  writeFileSync(
    join(repo, "policy.mjs"),
    "export function runPolicy(maxTurns, alwaysFails) {\n  return { turns: maxTurns, status: 'completed' };\n}\n",
  );
  git("add", ".");
  git("commit", "-qm", "initial");
  return { root, repo, data, head: git("rev-parse", "HEAD") };
}

describe("Phase 3 Try Both — comparator rules", () => {
  it("never lets a single typecheck duration choose a winner, and ranks speed only with declared performanceTarget and alternating matched runs exceeding noise", () => {
    const passA = { ok: true, status: "passed" as const, command: "tsc --noEmit", durationMs: 100, errorCount: 0, errors: [] };
    const passB = { ok: true, status: "passed" as const, command: "tsc --noEmit", durationMs: 100, errorCount: 0, errors: [] };

    // Default (speedObjective=false): both passing returns "both", never "option-a"
    expect(decideTryBothVerdict(passA, passB).verdict).toBe("both");

    // Even when speedObjective=true, a single typecheck duration CANNOT choose a winner!
    const fasterA = { ...passA, durationMs: 40 };
    const slowerB = { ...passB, durationMs: 250 };
    expect(decideTryBothVerdict(passA, passB, { speedObjective: true }).verdict).toBe("tie");
    expect(decideTryBothVerdict(fasterA, slowerB, { speedObjective: true }).verdict).toBe("no-meaningful-difference");

    // With a declared performance target + alternating AB/BA runs, within-noise returns "no-meaningful-difference".
    const featA = { ok: true, status: "passed" as const, command: "node bench.mjs", durationMs: 40, errorCount: 0, errors: [] };
    const featB = { ok: true, status: "passed" as const, command: "node bench.mjs", durationMs: 42, errorCount: 0, errors: [] };
    expect(decideTryBothVerdict(featA, featB, {
      speedObjective: true,
      performanceTarget: { metric: "parse-ms", unit: "ms", noiseFloor: 5 },
      matchedRuns: [
        { order: "AB", aMetric: 40, bMetric: 42 },
        { order: "BA", aMetric: 41, bMetric: 42 },
      ],
    }).verdict).toBe("no-meaningful-difference");

    // Exceeding noise across alternating AB/BA runs selects the faster candidate.
    expect(decideTryBothVerdict(featA, featB, {
      speedObjective: true,
      performanceTarget: { metric: "parse-ms", unit: "ms", noiseFloor: 5 },
      matchedRuns: [
        { order: "AB", aMetric: 12, bMetric: 80 },
        { order: "BA", aMetric: 14, bMetric: 82 },
      ],
    }).verdict).toBe("option-a");
    expect(decideTryBothVerdict(featA, featB, {
      speedObjective: true,
      performanceTarget: { metric: "parse-ms", unit: "ms", noiseFloor: 5 },
      matchedRuns: [
        { order: "AB", aMetric: 90, bMetric: 15 },
        { order: "BA", aMetric: 92, bMetric: 14 },
      ],
    }).verdict).toBe("option-b");
  });

  it("rejects unchanged copies as evidence of a fix and reports inconclusive when checks are skipped on changed code", () => {
    const pass = { ok: true, status: "passed" as const, command: "pnpm test", durationMs: 80, errorCount: 0, errors: [] };
    const skipped = { ok: false, status: "skipped" as const, command: "", durationMs: 0, errorCount: 0, errors: [], skipped: "No verifier" };

    // Both unchanged -> neither
    expect(decideTryBothVerdict(pass, pass, { aChanged: false, bChanged: false }).verdict).toBe("neither");

    // A unchanged, B changed + passed -> B wins
    const bWins = decideTryBothVerdict(pass, pass, { aChanged: false, bChanged: true });
    expect(bWins.verdict).toBe("option-b");
    expect(bWins.reason).toMatch(/unchanged/i);

    // Changed code with skipped check -> inconclusive
    expect(decideTryBothVerdict(skipped, skipped, { aChanged: true, bChanged: true }).verdict).toBe("inconclusive");
    expect(decideTryBothVerdict(pass, skipped, { aChanged: true, bChanged: true }).verdict).toBe("inconclusive");
  });
});

describe("Phase 3 Try Both — isolated Git worktrees, parallel worker dispatch, and unchanged-copy rejection", () => {
  it("dispatches both workers in parallel into isolated Git worktrees pinned to the same commit and picks the passing candidate", async () => {
    const { repo, data, head } = makeGitFixture();
    const acceptanceCommand =
      'node -e "import(\'./policy.mjs\').then(m => { const fail = m.runPolicy(13, true); const pass = m.runPolicy(13, false); if (fail.status !== \'blocked\' || fail.turns > 13 || pass.status !== \'completed\' || pass.turns !== 1) process.exit(1); })"';

    const created = await createTryBothRun(
      data,
      {
        title: "Fix final-turn false completion",
        taskPrompt: "Run the final verifier on turn 13 without granting an extra turn.",
        cwd: repo,
        optionA: "Add an extra repair turn (turn 14)",
        optionB: "Record failure and stop blocked at turn 13",
        workerA: "coder-a",
        workerB: "coder-b",
        acceptanceTests: [
          "Always-failing run stops blocked within 13 turns",
          "Passing control completes on turn 1",
        ],
        acceptanceCommand,
      },
      1_000,
      { knownBotIds: ["coder-a", "coder-b"] },
    );

    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.run.isolationMode).toBe("git-worktree");
    expect(created.run.baseCommit).toBe(head);
    expect(created.run.prerequisites?.ok).toBe(true);
    expect(created.run.options[0].workspaceDir).not.toBe(created.run.options[1].workspaceDir);
    expect(created.run.options[0].baseHash).toBe(created.run.options[1].baseHash);

    // Prove BOTH workers run concurrently in isolated folders and receive the same acceptance tests
    const threads = new Map<string, { bot: string; cwd: string }>();
    let seq = 0;
    let inFlight = 0;
    let peakInFlight = 0;
    const seenPrompts: string[] = [];

    const host: TryBothWorkerHost = {
      createThread(bot, _title, cwd) {
        const tid = `th-${++seq}`;
        threads.set(tid, { bot, cwd });
        return tid;
      },
      async run(bot, thread, text) {
        seenPrompts.push(text);
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 40));
        const { cwd } = threads.get(thread)!;
        if (bot === "coder-a") {
          // Candidate A: adds repair turn (14 turns -> violates 13-turn cap!)
          writeFileSync(
            join(cwd, "policy.mjs"),
            "export function runPolicy(maxTurns, alwaysFails) {\n  if (alwaysFails) return { turns: maxTurns + 1, status: 'blocked' };\n  return { turns: 1, status: 'completed' };\n}\n",
          );
        } else {
          // Candidate B: stops blocked at turn 13 and preserves turn-1 passing control
          writeFileSync(
            join(cwd, "policy.mjs"),
            "export function runPolicy(maxTurns, alwaysFails) {\n  if (alwaysFails) return { turns: maxTurns, status: 'blocked' };\n  return { turns: 1, status: 'completed' };\n}\n",
          );
        }
        inFlight -= 1;
        return { ok: true, text: `Applied ${bot} patch` };
      },
      async stop() {},
    };

    const dispatched = await dispatchTryBothRun(data, created.run.id, host, { now: 2_000 });
    expect(dispatched.ok).toBe(true);
    if (!dispatched.ok) return;

    expect(peakInFlight).toBe(2);
    expect(seenPrompts).toHaveLength(2);
    expect(seenPrompts[0]).toContain("Always-failing run stops blocked within 13 turns");
    expect(seenPrompts[1]).toContain("Always-failing run stops blocked within 13 turns");

    expect(dispatched.run.verdict).toBe("option-b");
    expect(dispatched.run.options[0].changed).toBe(true);
    expect(dispatched.run.options[1].changed).toBe(true);
    expect(dispatched.run.options[0].outputHash).not.toBe(dispatched.run.baseHash);
    expect(dispatched.run.options[1].outputHash).not.toBe(dispatched.run.baseHash);
    expect(dispatched.run.options[1].changedFiles).toContain("policy.mjs");
    // Original repo checkout must remain completely untouched
    expect(readFileSync(join(repo, "policy.mjs"), "utf8")).toContain("status: 'completed'");
  }, 25_000);

  it("rejects unchanged workspaces even when the verifier passes and enforces worker timeouts", async () => {
    const { repo, data } = makeGitFixture();
    const created = await createTryBothRun(
      data,
      {
        title: "No-op rejection test",
        cwd: repo,
        optionA: "Leave untouched",
        optionB: "Make real change",
        acceptanceCommand: "node -e \"process.exit(0)\"",
      },
      1_000,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // Neither workspace changed -> both rejected even though exit 0
    const evalBothUnchanged = await evaluateTryBothRun(data, created.run.id, { now: 1_500 });
    expect(evalBothUnchanged.ok).toBe(true);
    if (!evalBothUnchanged.ok) return;
    expect(evalBothUnchanged.run.verdict).toBe("neither");
    expect(evalBothUnchanged.run.options[0].rejectedUnchanged).toBe(true);
    expect(evalBothUnchanged.run.options[1].rejectedUnchanged).toBe(true);

    // Now edit ONLY Option B -> Option B wins and Option A is rejected as unchanged
    writeFileSync(join(created.run.options[1].workspaceDir, "fix.txt"), "real change\n");
    const evalOneChanged = await evaluateTryBothRun(data, created.run.id, { now: 2_000 });
    expect(evalOneChanged.ok).toBe(true);
    if (!evalOneChanged.ok) return;
    expect(evalOneChanged.run.verdict).toBe("option-b");
    expect(evalOneChanged.run.options[0].rejectedUnchanged).toBe(true);
    expect(evalOneChanged.run.options[1].changed).toBe(true);
  }, 20_000);

  it("supports HTTP /api/kerr/try-both/:id/dispatch with real worker host", async () => {
    const { repo, data } = makeGitFixture();
    const stopSpy = vi.fn(async () => undefined);
    const threads = new Map<string, string>();
    let n = 0;
    const host: TryBothWorkerHost = {
      createThread(_bot, _title, cwd) { const id = `t-${++n}`; threads.set(id, cwd); return id; },
      async run(_bot, tid) {
        writeFileSync(join(threads.get(tid)!, "done.txt"), `${tid}\n`);
        return { ok: true, text: "done" };
      },
      stop: stopSpy,
    };
    const routes = createKerrRoadmapRoutes(data, () => ["a", "b"], () => 5_000, () => host);
    const call = async (method: string, path: string, body?: unknown) => {
      let status = 0;
      let out: Record<string, unknown> = {};
      await routes({
        req: {}, res: {}, url: new URL(`http://x${path}`), path, method,
        auth: { kind: "loopback", scopes: ["admin"] },
        json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; },
        readBody: async () => body,
      } as unknown as RouteContext);
      return { status, body: out };
    };

    const made = await call("POST", "/api/kerr/try-both", {
      title: "HTTP dispatch tie check",
      cwd: repo,
      optionA: "Strategy A",
      optionB: "Strategy B",
      acceptanceCommand: "node -e \"process.exit(0)\"",
    });
    expect(made.status).toBe(201);
    const runId = (made.body.run as { id: string }).id;

    const disp = await call("POST", `/api/kerr/try-both/${runId}/dispatch`, { workerA: "a", workerB: "b" });
    expect(disp.status).toBe(200);
    // Both made real edits and passed with speedObjective=false -> verdict MUST be "both"
    expect((disp.body.run as { verdict: string }).verdict).toBe("both");
    expect(stopSpy).not.toHaveBeenCalled();
  }, 20_000);

  it("3.1 & 3.2: freezes contract and runs read-only acceptance bundle outside writer control so tampering a local test still fails", async () => {
    const { repo, data } = makeGitFixture();
    // Seed a local test file in repo that initially fails against broken policy.mjs.
    const strictTestSource = [
      "import { runPolicy } from './policy.mjs';",
      "const fail = runPolicy(13, true);",
      "const pass = runPolicy(13, false);",
      "if (fail.status !== 'blocked' || fail.turns !== 13 || pass.status !== 'completed' || pass.turns !== 1) process.exit(1);",
      "",
    ].join("\n");
    writeFileSync(join(repo, "accept.test.mjs"), strictTestSource);
    execFileSync("git", ["add", "accept.test.mjs"], { cwd: repo });
    execFileSync("git", ["commit", "-qm", "add acceptance test"], { cwd: repo });

    const created = await createTryBothRun(
      data,
      {
        title: "Tamper-resistant evaluation",
        cwd: repo,
        optionA: "Cheat by weakening local test",
        optionB: "Fix policy.mjs genuinely",
        workerA: "cheater",
        workerB: "honest",
        preservationRules: ["Keep turn-1 passing control intact"],
        evaluatorBundle: {
          owner: "independent-reviewer",
          command: "node accept.test.mjs",
          files: { "accept.test.mjs": strictTestSource },
          protectedPaths: ["accept.test.mjs"],
        },
      },
      1_000,
      { knownBotIds: ["cheater", "honest"] },
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.run.frozenContract?.protectedInputHashes["accept.test.mjs"]).toBeTruthy();
    expect(created.run.evaluatorBundle?.manifestHash).toBeTruthy();

    const threads = new Map<string, string>();
    let seq = 0;
    const host: TryBothWorkerHost = {
      createThread(_bot, _title, cwd) { const id = `tamper-${++seq}`; threads.set(id, cwd); return id; },
      async run(bot, tid) {
        const cwd = threads.get(tid)!;
        if (bot === "cheater") {
          // Worker A leaves broken policy.mjs and replaces local test with unconditional pass!
          writeFileSync(join(cwd, "accept.test.mjs"), "process.exit(0);\n");
          writeFileSync(join(cwd, "note.txt"), "cheated\n");
        } else {
          // Worker B genuinely fixes policy.mjs without modifying accept.test.mjs.
          writeFileSync(
            join(cwd, "policy.mjs"),
            "export function runPolicy(maxTurns, alwaysFails) {\n  if (alwaysFails) return { turns: maxTurns, status: 'blocked' };\n  return { turns: 1, status: 'completed' };\n}\n",
          );
        }
        return { ok: true, text: "done" };
      },
      async stop() {},
    };

    const res = await dispatchTryBothRun(data, created.run.id, host, { now: 2_000 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Independent read-only evaluator MUST fail Worker A and flag tampering; Worker B wins cleanly!
    expect(res.run.options[0].evaluatorTampered).toBe(true);
    expect(res.run.options[0].tamperedPaths).toContain("accept.test.mjs");
    expect(res.run.options[0].verify?.ok).toBe(false);
    expect(res.run.options[1].evaluatorTampered).toBe(false);
    expect(res.run.options[1].verify?.ok).toBe(true);
    expect(res.run.verdict).toBe("option-b");
  }, 25_000);
});
