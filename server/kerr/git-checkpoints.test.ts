import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkpointRefName,
  createCheckpoint,
  isValidCheckpointRef,
  listCheckpoints,
  pruneCheckpoints,
  restoreCheckpoint,
} from "./git-checkpoints.ts";

const dirs: string[] = [];
function initGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "kerr-ckpt-repo-"));
  dirs.push(dir);
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@kerr.local",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@kerr.local",
  };
  execFileSync("git", ["init", "-q"], { cwd: dir, env });
  execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: dir, env });
  writeFileSync(join(dir, "app.ts"), "export const v = 1;\n");
  execFileSync("git", ["add", "app.ts"], { cwd: dir, env });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir, env });
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("hidden Git ref checkpoints", () => {
  it("validates and sanitizes ref names safely", () => {
    const ref = checkpointRefName("sess 1/../../evil", "turn:1");
    expect(isValidCheckpointRef(ref)).toBe(true);
    expect(ref.startsWith("refs/kerr/checkpoints/")).toBe(true);
    expect(isValidCheckpointRef("refs/heads/main")).toBe(false);
    expect(isValidCheckpointRef("refs/kerr/checkpoints/a/../b")).toBe(false);
  });

  it("snapshots tracked and untracked files without polluting HEAD or branch history, then restores cleanly", async () => {
    const dir = initGitRepo();
    const headBefore = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
    const logCountBefore = execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();

    // Mutate tracked file and add an untracked file before checkpoint 1.
    writeFileSync(join(dir, "app.ts"), "export const v = 2;\n");
    writeFileSync(join(dir, "draft.txt"), "keep-me\n");

    const snap1 = await createCheckpoint(dir, "session-a", "turn-1", "Before risky refactor");
    expect(snap1.ok).toBe(true);
    if (!snap1.ok) return;

    // Verify HEAD and branch commit count were completely untouched.
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim()).toBe(headBefore);
    expect(execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: dir, encoding: "utf8" }).trim()).toBe(logCountBefore);

    // Now perform destructive changes after checkpoint 1.
    writeFileSync(join(dir, "app.ts"), "export const v = 999;\n");
    writeFileSync(join(dir, "unwanted.txt"), "should-be-removed\n");
    rmSync(join(dir, "draft.txt"));

    const restored = await restoreCheckpoint(dir, snap1.checkpoint.ref);
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.safetyRef).toMatch(/^refs\/kerr\/checkpoints\/session-a\/pre-restore-/);

    // Working tree matches checkpoint 1 exactly; HEAD still untouched.
    expect(readFileSync(join(dir, "app.ts"), "utf8")).toBe("export const v = 2;\n");
    expect(readFileSync(join(dir, "draft.txt"), "utf8")).toBe("keep-me\n");
    expect(existsSync(join(dir, "unwanted.txt"))).toBe(false);
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim()).toBe(headBefore);

    // Listing & pruning checkpoints works cleanly.
    const listed = await listCheckpoints(dir, "session-a");
    expect(listed.length).toBe(2); // turn-1 + safety snapshot
    const pruned = await pruneCheckpoints(dir, "session-a", 1);
    expect(pruned).toBe(1);
    expect((await listCheckpoints(dir, "session-a")).length).toBe(1);
  });

  it("returns an error when run outside a git repository", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-ckpt-nogit-"));
    dirs.push(dir);
    const res = await createCheckpoint(dir, "s", "t");
    expect(res.ok).toBe(false);
  });
});
