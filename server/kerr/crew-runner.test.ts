import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createCrewRunner, type CrewEffects, type CrewHost } from "./crew-runner.ts";
import { preparePartWorktree, readJob } from "./crews.ts";
import { specPartsToCrewParts } from "./spec-plan.ts";
import type { Job } from "../../shared/kerr-crew-engine.ts";

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "kerr-crew-runner-"));
  roots.push(root);
  const repo = join(root, "repo"), dir = join(root, "data");
  mkdirSync(repo); mkdirSync(dir);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.com");
  writeFileSync(join(repo, "README.md"), "original\n"); git("add", "."); git("commit", "-m", "initial");
  return { repo, dir, git };
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const crew = [{ id: "a", name: "A", model: "a", engine: "opencode" }, { id: "b", name: "B", model: "b", engine: "opencode" }];
describe("server-owned crew execution", () => {
  it("runs a dependency graph and verifies the integrated result without a renderer", async () => {
    const { repo, dir, git } = fixture(), original = git("rev-parse", "HEAD");
    const threads = new Map<string, string>(); let serial = 0;
    const host: CrewHost = {
      createThread(_bot, _title, cwd) { const id = String(++serial); threads.set(id, cwd); return id; },
      async run(_bot, thread, text) {
        const cwd = threads.get(thread)!;
        if (text.startsWith("You lead")) return { ok: true, text: JSON.stringify({ parts: [
          { title: "Foundation", detail: "write foundation", writer: "a", reviewer: "b" },
          { title: "Dependent", detail: "write dependent", writer: "b", reviewer: "a", dependsOn: ["p1"] },
        ] }) };
        if (text.startsWith("You are writing")) {
          if (text.includes("Your part: Foundation")) writeFileSync(join(cwd, "foundation.txt"), "one\n");
          else { expect(existsSync(join(cwd, "foundation.txt"))).toBe(true); writeFileSync(join(cwd, "dependent.txt"), "two\n"); }
          return { ok: true, text: "Implemented" };
        }
        return { ok: true, text: '{"verdict":"approve","notes":"checked"}' };
      },
      async stop() {},
    };
    const runner = createCrewRunner(dir, host);
    const id = await runner.start({ repo, title: "Build", request: "Build two parts", lead: "a", crew, reviewLevel: "hands-off", verificationCommand: "git diff --check" });
    await vi.waitFor(() => expect(readJob(dir, id)?.state).toBe("done"), { timeout: 15000, interval: 50 });
    const job = readJob(dir, id)!;
    expect(job.baseCommit).toBe(original);
    expect(job.verification).toEqual(expect.arrayContaining([expect.objectContaining({ stage: "User-configured integration check", ok: true })]));
    expect(existsSync(join(job.mergeWorktree as string, "dependent.txt"))).toBe(true);
    expect(git("rev-parse", "HEAD")).toBe(original);
    expect(existsSync(join(repo, "foundation.txt"))).toBe(false);
  }, 20000);
  it("pauses rather than replaying an uncertain action after a restart", async () => {
    const { repo, dir } = fixture();
    let calls = 0;
    const host: CrewHost = { createThread: () => "lead", run: () => { calls++; return new Promise(() => {}); }, async stop() {} };
    const first = createCrewRunner(dir, host);
    const id = await first.start({ repo, title: "Build", request: "Build", lead: "a", crew, reviewLevel: "hands-off" });
    await vi.waitFor(() => expect(calls).toBe(1), { timeout: 5000 });
    createCrewRunner(dir, host).recover();
    expect(readJob(dir, id)?.state).toBe("needs-you");
    expect(calls).toBe(1);
  }, 10000);

  function specFixture(verify: CrewEffects["verify"], commit: CrewEffects["commit"]) {
    const { repo, dir } = fixture();
    const threads = new Map<string, string>();
    let serial = 0;
    const host: CrewHost = {
      createThread(_bot, _title, cwd) { const id = String(++serial); threads.set(id, cwd); return id; },
      async run(_bot, _thread, text) {
        if (text.startsWith("You are writing")) return { ok: true, text: "Implemented" };
        return { ok: true, text: '{"verdict":"approve","notes":"checked"}' };
      },
      async stop() {},
    };
    const effects: CrewEffects = {
      worktree: (job, partId, title) => preparePartWorktree(dir, { ...job }, partId, title),
      commit,
      merge: async () => ({ ok: true, path: join(dir, "merged"), branch: "kerr/merged", verification: [] }),
      verify,
    };
    return { repo, dir, host, effects };
  }

  function specInput(repo: string, verifyCommand?: string) {
    return {
      repo,
      title: "Spec",
      request: "Build the spec",
      reviewLevel: "hands-off" as const,
      lead: "a",
      crew,
      parts: [{ id: "schema", title: "Schema", detail: "write schema", writer: "a", reviewer: "b", dependsOn: [], ...(verifyCommand ? { verifyCommand } : {}) }],
      spec: { title: "Spec", approvedAt: "2026-12-08T00:00:00.000Z" },
    };
  }

  it("runs a part's verification command before committing and stores the evidence", async () => {
    const verify = vi.fn(async () => ({ code: 0, output: "ok", timedOut: false, truncated: false }));
    const commit = vi.fn(async () => ({ ok: true as const, hash: "abc123" }));
    const { repo, dir, host, effects } = specFixture(verify, commit);
    const runner = createCrewRunner(dir, host, effects);
    const id = await runner.startSpec(specInput(repo, "pnpm test -- schema"), specPartsToCrewParts(specInput(repo, "pnpm test -- schema").parts));
    await runner.dispatch(id, { type: "approveSplit" });
    await vi.waitFor(() => expect(readJob(dir, id)?.state).toBe("done"), { timeout: 15000, interval: 50 });

    expect(verify).toHaveBeenCalledWith(expect.any(String), "pnpm test -- schema", expect.anything());
    expect(commit).toHaveBeenCalledTimes(1);
    const part = (readJob(dir, id) as unknown as Job).parts[0]!;
    expect(part.verification).toEqual([expect.objectContaining({ stage: "Part verification", ok: true, code: 0 })]);
    expect(verify.mock.invocationCallOrder[0]).toBeLessThan(commit.mock.invocationCallOrder[0]!);
  }, 20000);

  it("does not commit a part whose verification command fails", async () => {
    const verify = vi.fn(async () => ({ code: 1, output: "failed", timedOut: false, truncated: false }));
    const commit = vi.fn(async () => ({ ok: true as const, hash: "abc123" }));
    const { repo, dir, host, effects } = specFixture(verify, commit);
    const runner = createCrewRunner(dir, host, effects);
    const input = specInput(repo, "pnpm test -- schema");
    const id = await runner.startSpec(input, specPartsToCrewParts(input.parts));
    await runner.dispatch(id, { type: "approveSplit" });
    await vi.waitFor(() => expect(readJob(dir, id)?.state).toBe("needs-you"), { timeout: 15000, interval: 50 });

    expect(commit).not.toHaveBeenCalled();
    const job = readJob(dir, id) as unknown as Job;
    expect(job.blocker?.toLowerCase()).toContain("verification");
    expect(job.parts[0]!.verification).toEqual([expect.objectContaining({ ok: false, code: 1 })]);
  }, 20000);

  it("does not replay a part verification that was running at restart", async () => {
    const verify = vi.fn(() => new Promise<never>(() => {}));
    const commit = vi.fn(async () => ({ ok: true as const, hash: "abc123" }));
    const { repo, dir, host, effects } = specFixture(verify, commit);
    const first = createCrewRunner(dir, host, effects);
    const input = specInput(repo, "pnpm test -- schema");
    const id = await first.startSpec(input, specPartsToCrewParts(input.parts));
    await first.dispatch(id, { type: "approveSplit" });
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(1), { timeout: 10000, interval: 50 });

    createCrewRunner(dir, host, effects).recover();
    expect(readJob(dir, id)?.state).toBe("needs-you");
    expect(verify).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
  }, 15000);
});
