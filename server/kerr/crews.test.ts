import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { claimJob, listJobs, mergeParts, readCrews, readJob, saveCrew, saveJob, verifyMergeTreeAtApproval } from "./crews.ts";
import { createSessionWorktree } from "./worktrees.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const root = () => { const r = mkdtempSync(join(tmpdir(), "kerr-crews-")); roots.push(r); mkdirSync(join(r, "data")); return r; };
const g = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

describe("crews", () => {
  it("saves a team with a lead on it, and refuses bad teams", () => {
    const data = join(root(), "data");
    expect(saveCrew(data, "/r", { coders: ["a", "b"], lead: "b" }, ["a", "b"])).toEqual({ ok: true, crew: { coders: ["a", "b"], lead: "b" } });
    expect(readCrews(data)).toEqual({ [normalize("/r")]: { coders: ["a", "b"], lead: "b" } });
    expect(saveCrew(data, "/r", { coders: [], lead: "a" }, ["a"])).toEqual({ ok: false, error: "Pick at least one coder" });
    expect(saveCrew(data, "/r", { coders: ["a"], lead: "z" }, ["a"])).toEqual({ ok: false, error: "The lead must be on the team" });
    expect(saveCrew(data, "/r", { coders: ["ghost"], lead: "ghost" }, ["a"])).toEqual({ ok: false, error: "Unknown agent: ghost" });
    expect(saveCrew(data, "/r", null, ["a"])).toEqual({ ok: true, crew: null });
    expect(readCrews(data)).toEqual({});
  });
});

describe("jobs", () => {
  it("stores jobs newest first and lets only the lease holder save", () => {
    const data = join(root(), "data");
    expect(saveJob(data, { id: "job001", repo: "/r", createdAt: 1 }, "win-a", 1000)).toEqual({ ok: true });
    expect(saveJob(data, { id: "job002", repo: "/r", createdAt: 2 }, "win-a", 1000)).toEqual({ ok: true });
    expect(listJobs(data).map((j) => j.id)).toEqual(["job002", "job001"]);
    expect(saveJob(data, { id: "job001", repo: "/r", state: "working" }, "win-b", 2000)).toMatchObject({ ok: false, status: 409 });
    expect(claimJob(data, "job001", "win-b", 2000)).toBe(false);
    expect(claimJob(data, "job001", "win-b", 1000 + 31_000)).toBe(true);
    expect(saveJob(data, { id: "job001", repo: "/r", state: "working" }, "win-b", 1000 + 31_000)).toEqual({ ok: true });
    const loaded = readJob(data, "job001");
    expect(loaded?.state).toBe("working");
    if (loaded) loaded.state = "mutated";
    expect(readJob(data, "job001")?.state).toBe("working");
    expect(saveJob(data, { id: "../evil", repo: "/r" }, "w")).toMatchObject({ ok: false, status: 400 });
    expect(readJob(data, "../evil")).toBeNull();
  });
});

describe("merging a job's parts", () => {
  function repoWithParts() {
    const r = root();
    const repo = join(r, "repo");
    mkdirSync(repo);
    g(repo, "init", "-q", "-b", "main"); g(repo, "config", "user.email", "k@k"); g(repo, "config", "user.name", "k");
    writeFileSync(join(repo, "a.txt"), "1\n2\n3\n"); g(repo, "add", "."); g(repo, "commit", "-qm", "init");
    return { data: join(r, "data"), repo };
  }
  async function part(data: string, repo: string, file: string, text: string) {
    const wt = await createSessionWorktree(data, repo, "part");
    if (!wt.ok) throw new Error(wt.reason);
    writeFileSync(join(wt.path, file), text);
    g(wt.path, "add", "."); g(wt.path, "-c", "user.email=k@k", "-c", "user.name=k", "commit", "-qm", file);
    return wt.branch;
  }

  it("merges separate parts into one branch and leaves main alone", async () => {
    const { data, repo } = repoWithParts();
    const b1 = await part(data, repo, "b.txt", "b");
    const b2 = await part(data, repo, "c.txt", "c");
    const out = await mergeParts(data, repo, "job-x", [b1, b2]);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.verification?.every((v) => v.ok)).toBe(true);
    expect(out.verification).toHaveLength(2);
    expect(readFileSync(join(out.path, "b.txt"), "utf8")).toBe("b");
    expect(readFileSync(join(out.path, "c.txt"), "utf8")).toBe("c");
    expect(g(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(g(repo, "ls-files")).toBe("a.txt");
  });

  it("names the conflict and leaves no half merge", async () => {
    const { data, repo } = repoWithParts();
    const b1 = await part(data, repo, "a.txt", "1\nTWO\n3\n");
    const b2 = await part(data, repo, "a.txt", "1\nzwei\n3\n");
    const out = await mergeParts(data, repo, "job-y", [b1, b2]);
    expect(out).toEqual({ ok: false, conflict: `${b2}: a.txt` });
  });

  it("blocks a merge if the explicit integration check fails", async () => {
    const { data, repo } = repoWithParts();
    const b = await part(data, repo, "b.txt", "b");
    const out = await mergeParts(data, repo, "job-check", [b], "exit 7");
    expect(out.ok).toBe(false);
    expect(out.verification?.at(-1)).toMatchObject({ ok: false, code: 7 });
    expect(g(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  });

  it("pins the original base and rejects a changed approved branch", async () => {
    const { data, repo } = repoWithParts();
    const base = g(repo, "rev-parse", "HEAD");
    const branch = await part(data, repo, "b.txt", "b");
    const tip = g(repo, "rev-parse", branch);
    writeFileSync(join(repo, "new-main.txt"), "unrelated");
    g(repo, "add", "."); g(repo, "commit", "-qm", "advance main");
    const pinned = await mergeParts(data, repo, "pinned", [branch], undefined, base, { [branch]: tip });
    if (!pinned.ok) throw new Error(pinned.reason);
    expect(g(pinned.path, "ls-files")).not.toContain("new-main.txt");
    const refused = await mergeParts(data, repo, "changed", [branch], undefined, base, { [branch]: base });
    expect(refused).toMatchObject({ ok: false, reason: expect.stringContaining("Approved branch changed") });
  });

  it("refuses branches Kerr did not make", async () => {
    const { data, repo } = repoWithParts();
    expect(await mergeParts(data, repo, "j", ["main"])).toEqual({ ok: false, reason: "No part branches to merge" });
  });

  it("3.4: marks no-command merge Unchecked without testedTreeHash, catches broken combined interface, and invalidates post-eval edits", async () => {
    const { data, repo } = repoWithParts();
    // Part A exports compute({ amount }); Part B calls compute(42) -> each compiles alone, fails combined interface!
    const bA = await part(data, repo, "calc.mjs", "export function compute(req) { if (typeof req !== 'object' || req === null) throw new Error('object expected'); return req.amount * 2; }\n");
    const bB = await part(data, repo, "caller.mjs", "import { compute } from './calc.mjs'; export const out = compute(42);\n");

    // 1. No-command case: merge succeeds structurally, MUST be Unchecked with NO testedTreeHash!
    const unchecked = await mergeParts(data, repo, "no-cmd", [bA, bB]);
    expect(unchecked.ok).toBe(true);
    if (!unchecked.ok) return;
    expect(unchecked.verificationStatus).toBe("unchecked");
    expect(unchecked.testedTreeHash).toBeUndefined();
    expect(unchecked.dependencyOrder).toEqual([bA, bB]);
    expect(Object.keys(unchecked.workerTips ?? {})).toEqual([bA, bB]);
    const approveUnchecked = await verifyMergeTreeAtApproval(unchecked.path, { testedTreeHash: unchecked.testedTreeHash });
    expect(approveUnchecked).toMatchObject({ ok: false, status: "unchecked" });

    // 2. Two separately green branches with broken combined interface -> combined check FAILS!
    const brokenCombined = await mergeParts(
      data,
      repo,
      "broken-iface",
      [bA, bB],
      "node -e \"import('./caller.mjs').then(m => { if (m.out !== 84) process.exit(1); })\"",
    );
    expect(brokenCombined.ok).toBe(false);
    expect(brokenCombined.verificationStatus).toBe("failed");

    // 3. Passing combined check sets testedTreeHash + testedTreeDigest, then a post-eval edit invalidates approval!
    const bBFix = await part(data, repo, "caller.mjs", "import { compute } from './calc.mjs'; export const out = compute({ amount: 42 });\n");
    const verified = await mergeParts(
      data,
      repo,
      "verified-merge",
      [bA, bBFix],
      "node -e \"import('./caller.mjs').then(m => { if (m.out !== 84) process.exit(1); })\"",
    );
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.verificationStatus).toBe("verified");
    expect(verified.testedTreeHash).toBeTruthy();
    expect(verified.testedTreeDigest).toBeTruthy();
    expect((await verifyMergeTreeAtApproval(verified.path, {
      testedTreeHash: verified.testedTreeHash,
      testedTreeDigest: verified.testedTreeDigest,
      mergeCommit: verified.commit,
    })).ok).toBe(true);

    // Edit after evaluation -> approval MUST detect drift and refuse!
    writeFileSync(join(verified.path, "caller.mjs"), "import { compute } from './calc.mjs'; export const out = compute({ amount: 99 });\n");
    const drifted = await verifyMergeTreeAtApproval(verified.path, {
      testedTreeHash: verified.testedTreeHash,
      testedTreeDigest: verified.testedTreeDigest,
      mergeCommit: verified.commit,
    });
    expect(drifted).toMatchObject({ ok: false, status: "drifted" });
  }, 25_000);
});
