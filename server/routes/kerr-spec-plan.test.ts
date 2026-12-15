import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCrewRunner, type CrewHost } from "../kerr/crew-runner.ts";
import { readJob } from "../kerr/crews.ts";
import { detectOverlappingFiles, type Job } from "../../shared/kerr-crew-engine.ts";
import { createKerrSpecPlanRoutes, KERR_SPEC_PLAN_START_PATH } from "./kerr-spec-plan.ts";
import type { RouteContext } from "./table.ts";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function makeRepoFixture() {
  const root = mkdtempSync(join(tmpdir(), "kerr-phase3-crew-"));
  roots.push(root);
  const repo = join(root, "repo");
  const dir = join(root, "data");
  mkdirSync(repo);
  mkdirSync(dir);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@kerr.local");
  git("config", "user.name", "Test");
  writeFileSync(join(repo, "math.mjs"), "export function calc(x) { return x + 1; }\n");
  writeFileSync(join(repo, "shared.txt"), "line1\nline2\nline3\nline4\nline5\n");
  git("add", ".");
  git("commit", "-qm", "initial");
  return { root, repo, dir, git };
}

async function callRoute(route: ReturnType<typeof createKerrSpecPlanRoutes>, path: string, body: unknown, scopes: string[] = ["admin"]) {
  let status = 0;
  let out: Record<string, unknown> = {};
  await route({
    req: {},
    res: {},
    url: new URL(`http://x${path}`),
    path,
    method: "POST",
    auth: { kind: "loopback", scopes },
    json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; },
    readBody: async () => body,
  } as unknown as RouteContext);
  return { status, body: out };
}

describe("Phase 3 Crew Integration — spec-plan forwarding, combined-failure blocking, and final-tree integrity", () => {
  it("forwards integration check from spec-plan and blocks acceptance when two branches pass alone but fail together", async () => {
    const { repo, dir } = makeRepoFixture();
    const threads = new Map<string, string>();
    let serial = 0;
    const host: CrewHost = {
      createThread(_bot, _title, cwd) {
        const id = `th-${++serial}`;
        threads.set(id, cwd);
        return id;
      },
      async run(_bot, thread, text) {
        const cwd = threads.get(thread)!;
        if (text.startsWith("You are writing")) {
          if (text.includes("Your part: Change calc contract")) {
            // Branch 1 changes calc(x) to multiply by 2 instead of + 1. Passes its own unit check!
            writeFileSync(join(cwd, "math.mjs"), "export function calc(x) { return x * 2; }\n");
          } else if (text.includes("Your part: Add consumer expecting +1")) {
            // Branch 2 adds consumer.mjs expecting base math.mjs (calc(2) === 3). Passes ALONE against base!
            writeFileSync(
              join(cwd, "consumer.mjs"),
              "import { calc } from './math.mjs';\nexport function run() { return calc(2); }\n",
            );
          }
          return { ok: true, text: "Implemented part." };
        }
        return { ok: true, text: '{"verdict":"approve","score":9,"notes":""}' };
      },
      async stop() {},
    };

    // Simulate boot order: route created BEFORE runner is ready, using lazy getter!
    let liveRunner: ReturnType<typeof createCrewRunner> | null = null;
    const routes = createKerrSpecPlanRoutes({
      runner: () => liveRunner,
      bots: () => [
        { id: "w", name: "Writer", model: "model-w", engine: "opencode" },
        { id: "r", name: "Reviewer", model: "model-r", engine: "claude" },
      ],
    });
    liveRunner = createCrewRunner(dir, host);

    // Two independent branches: EACH passes its own per-part verification alone,
    // merges cleanly without git conflict, and FAILS the combined integration check!
    const markdown = `# Incompatible parallel branches

## Requirements

Combine calc update and consumer cleanly.

## Design

Two independent branches run in parallel and merge.

## Tasks

- id: math
  title: Change calc contract
  verify: node -e "import('./math.mjs').then(m => { if (m.calc(2) !== 4) process.exit(1); })"
- id: consumer
  title: Add consumer expecting +1
  verify: node -e "import('./consumer.mjs').then(m => { if (m.run() !== 3) process.exit(1); })"

## Verification

- integration: node -e "import('./consumer.mjs').then(m => { if (m.run() !== 3) process.exit(1); })"
`;

    const forbidden = await callRoute(routes, KERR_SPEC_PLAN_START_PATH, { markdown, repo, writer: "w", reviewer: "r" }, ["read"]);
    expect(forbidden.status).toBe(403);

    const started = await callRoute(routes, KERR_SPEC_PLAN_START_PATH, {
      markdown,
      repo,
      writer: "w",
      reviewer: "r",
    });
    expect(started.status).toBe(200);
    expect(started.body.verificationCommand).toContain("consumer.mjs");
    const jobId = started.body.id as string;

    // Approve split -> both parts write, pass their OWN per-part checks, get reviewed & approved, then merge!
    await liveRunner.dispatch(jobId, { type: "approveSplit" });
    await vi.waitFor(() => {
      const current = readJob(dir, jobId) as unknown as Job | null;
      expect(current?.state).toBe("needs-you");
    }, { timeout: 25_000, interval: 80 });

    const blockedJob = readJob(dir, jobId) as unknown as Job;
    // BOTH parts passed their own isolated verification and were approved alone!
    expect(blockedJob.parts.every((p) => p.state === "approved")).toBe(true);
    expect(blockedJob.parts.every((p) => p.verification?.every((v) => v.ok))).toBe(true);
    // Yet the COMBINED merged version MUST be blocked from acceptance!
    expect(blockedJob.state).toBe("needs-you");
    expect(blockedJob.blocker?.toLowerCase()).toContain("integration");
    expect(blockedJob.verification?.some((v) => v.stage === "User-configured integration check" && !v.ok)).toBe(true);
    await expect(liveRunner.dispatch(jobId, { type: "approveFinal" })).rejects.toThrow();
  }, 30_000);

  it("tracks overlapping files, replays user journey, blocks approveFinal if merged files drift, and allows recheckMerge", async () => {
    const { repo, dir } = makeRepoFixture();
    const threads = new Map<string, string>();
    let serial = 0;
    const host: CrewHost = {
      createThread(_bot, _title, cwd) {
        const id = `th-${++serial}`;
        threads.set(id, cwd);
        return id;
      },
      async run(_bot, thread, text) {
        const cwd = threads.get(thread)!;
        if (text.startsWith("You are writing")) {
          if (text.includes("Your part: Edit top")) {
            writeFileSync(join(cwd, "shared.txt"), "TOP-EDITED\nline2\nline3\nline4\nline5\n");
          } else if (text.includes("Your part: Edit bottom")) {
            writeFileSync(join(cwd, "shared.txt"), "line1\nline2\nline3\nline4\nBOTTOM-EDITED\n");
          }
          return { ok: true, text: "Done." };
        }
        if (text.includes("Summarize what changed")) {
          return { ok: true, text: "Merged summary ready." };
        }
        return { ok: true, text: '{"verdict":"approve","score":9,"notes":""}' };
      },
      async stop() {},
    };

    const runner = createCrewRunner(dir, host);
    const routes = createKerrSpecPlanRoutes({
      runner: () => runner,
      bots: () => [
        { id: "w", name: "Writer", model: "model-w", engine: "opencode" },
        { id: "r", name: "Reviewer", model: "model-r", engine: "claude" },
      ],
    });

    const markdown = `# Non-conflicting overlap + final tree check

## Requirements

Update top and bottom of shared.txt cleanly.

## Design

Two branches touch different hunks of shared.txt.

## Tasks

- id: top
  title: Edit top
- id: bottom
  title: Edit bottom
`;

    const forbidden = await callRoute(routes, KERR_SPEC_PLAN_START_PATH, { markdown, repo, writer: "w", reviewer: "r" }, ["read"]);
    expect(forbidden.status).toBe(403);

    const started = await callRoute(routes, KERR_SPEC_PLAN_START_PATH, {
      markdown,
      repo,
      writer: "w",
      reviewer: "r",
      verificationCommand: 'node -e "import(\'node:fs\').then(fs => { const t = fs.readFileSync(\'shared.txt\',\'utf8\'); if (!t.includes(\'TOP-EDITED\') || !t.includes(\'BOTTOM-EDITED\')) process.exit(1); })"',
      journeyCommand: 'node -e "import(\'node:fs\').then(fs => { if (!fs.existsSync(\'shared.txt\')) process.exit(1); })"',
    });
    expect(started.status).toBe(200);
    const jobId = started.body.id as string;

    await runner.dispatch(jobId, { type: "approveSplit" });
    await vi.waitFor(() => {
      const current = readJob(dir, jobId) as unknown as Job | null;
      expect(current?.state).toBe("final-review");
      expect(current?.jobThread).toBeTruthy();
    }, { timeout: 25_000, interval: 80 });

    const ready = readJob(dir, jobId) as unknown as Job;
    expect(ready.mergeOverlaps).toEqual([{ file: "shared.txt", owners: expect.arrayContaining([expect.any(String), expect.any(String)]) }]);
    expect(ready.testedTreeHash).toBeTruthy();
    expect(ready.mergeTreeHash).toBe(ready.testedTreeHash);
    expect(ready.verification?.some((v) => v.stage === "User-configured integration check" && v.ok)).toBe(true);
    expect(ready.verification?.some((v) => v.stage === "User journey replay check" && v.ok)).toBe(true);

    // Mutate a file in the merged worktree AFTER verification ran!
    writeFileSync(join(ready.mergeWorktree!, "tampered.txt"), "edited after review\n");
    await expect(runner.dispatch(jobId, { type: "approveFinal" })).rejects.toThrow(/uncommitted changes/i);

    // Clean the extra file, commit a real change so treeHash changes, and confirm tree mismatch also blocks approveFinal!
    execFileSync("git", ["add", "tampered.txt"], { cwd: ready.mergeWorktree! });
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@kerr.local", "commit", "-qm", "post-check edit"], { cwd: ready.mergeWorktree! });
    await expect(runner.dispatch(jobId, { type: "approveFinal" })).rejects.toThrow(/changed after verification/i);

    const drifted = readJob(dir, jobId) as unknown as Job;
    expect(drifted.mergeTreeHash).not.toBe(drifted.testedTreeHash);

    // Recheck the merged worktree -> tree hash refreshes and approveFinal now succeeds!
    await runner.dispatch(jobId, { type: "recheckMerge" });
    await vi.waitFor(() => {
      const rechecked = readJob(dir, jobId) as unknown as Job | null;
      expect(rechecked?.state).toBe("final-review");
      expect(rechecked?.testedTreeHash).toBe(rechecked?.mergeTreeHash);
    }, { timeout: 15_000, interval: 80 });

    const approved = await runner.dispatch(jobId, { type: "approveFinal" });
    expect(approved.state).toBe("done");
  }, 30_000);

  it("detects declared overlapping files across parts in shared crew engine", () => {
    const overlaps = detectOverlappingFiles([
      { id: "p1", title: "API", files: ["src/types.ts", "src/api.ts"] },
      { id: "p2", title: "UI", files: ["./src/types.ts", "src/ui.tsx"] },
    ]);
    expect(overlaps).toEqual([{ file: "src/types.ts", owners: ["API", "UI"] }]);
  });
});
