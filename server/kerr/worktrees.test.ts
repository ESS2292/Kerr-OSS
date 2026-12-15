import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSessionWorktree, describeWorktrees, removeSessionWorktree, repoOfWorktree, worktreeSlug } from "./worktrees.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
function setup(commit = true) {
  const root = mkdtempSync(join(tmpdir(), "kerr-wt-"));
  roots.push(root);
  const repo = join(root, "my app");
  const data = join(root, "data");
  mkdirSync(repo);
  mkdirSync(data);
  const g = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  g("init", "-q", "-b", "main");
  g("config", "user.email", "k@k");
  g("config", "user.name", "k");
  if (commit) {
    writeFileSync(join(repo, "a.txt"), "a");
    g("add", ".");
    g("commit", "-qm", "init");
  }
  return { repo, data };
}
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

describe("session worktrees", () => {
  it("slugs titles into branch-safe names", () => {
    expect(worktreeSlug("Fix the end-route bug!!")).toBe("fix-the-end-route-bug");
    expect(worktreeSlug("   ")).toBe("session");
    expect(worktreeSlug("x".repeat(80)).length).toBeLessThanOrEqual(40);
  });

  it("creates a worktree on its own branch under Kerr's data folder, never inside the repo", async () => {
    const { repo, data } = setup();
    const out = await createSessionWorktree(data, repo, "Fix end route");
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.path.startsWith(join(data, "kerr", "worktrees"))).toBe(true);
    expect(out.branch).toMatch(/^kerr\/fix-end-route-[0-9a-z]{4,}$/);
    expect(readFileSync(join(out.path, "a.txt"), "utf8")).toBe("a");
    expect(git(out.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(out.branch);
    expect(git(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(repoOfWorktree(data, out.path)).toBe(repo);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("two sessions with the same title get separate worktrees", async () => {
    const { repo, data } = setup();
    const a = await createSessionWorktree(data, repo, "Same");
    const b = await createSessionWorktree(data, repo, "Same");
    expect(a.ok && b.ok && a.path !== b.path && a.branch !== b.branch).toBe(true);
  });

  it("refuses a folder that is not a repo, and a repo with no commit yet", async () => {
    const { repo, data } = setup(false);
    expect(await createSessionWorktree(data, repo, "x")).toEqual({ ok: false, reason: "This repo has no commit to copy yet." });
    const plain = join(data, "..", "plain");
    mkdirSync(plain);
    expect(await createSessionWorktree(data, plain, "x")).toEqual({ ok: false, reason: "This folder is not a Git repo." });
  });

  it("removes a clean worktree and keeps one with uncommitted work unless forced", async () => {
    const { repo, data } = setup();
    const out = await createSessionWorktree(data, repo, "Work");
    if (!out.ok) throw new Error(out.reason);
    writeFileSync(join(out.path, "new.txt"), "x");
    expect(await removeSessionWorktree(data, out.path)).toEqual({ ok: false, reason: "This copy has changes that are not committed. Commit them or remove it anyway." });
    expect(existsSync(out.path)).toBe(true);
    expect(await removeSessionWorktree(data, out.path, { force: true })).toEqual({ ok: true });
    expect(existsSync(out.path)).toBe(false);
    expect(repoOfWorktree(data, out.path)).toBeNull();
    expect(git(repo, "branch", "--list", out.branch)).toContain(out.branch); // the branch and its commits stay
  });

  it("refuses to remove a folder Kerr did not create", async () => {
    const { repo, data } = setup();
    expect(await removeSessionWorktree(data, repo, { force: true })).toEqual({ ok: false, reason: "Kerr did not create this folder." });
    expect(existsSync(join(repo, "a.txt"))).toBe(true);
  });

  it("describes each copy: repo, branch, size on disk, uncommitted work, and copies whose folder is gone", async () => {
    const { repo, data } = setup();
    const a = await createSessionWorktree(data, repo, "Alpha");
    const b = await createSessionWorktree(data, repo, "Beta");
    if (!a.ok || !b.ok) throw new Error("worktree");
    writeFileSync(join(a.path, "big.txt"), "x".repeat(5000));
    rmSync(b.path, { recursive: true, force: true });
    const list = await describeWorktrees(data);
    const one = list.find((w) => w.path === a.path)!;
    expect(one).toMatchObject({ repo, branch: a.branch, exists: true, dirty: true });
    expect(one.bytes).toBeGreaterThanOrEqual(5000);
    expect(list.find((w) => w.path === b.path)).toMatchObject({ exists: false, dirty: false, bytes: 0 });
    expect(await removeSessionWorktree(data, b.path)).toEqual({ ok: true });
    expect((await describeWorktrees(data)).map((w) => w.path)).toEqual([a.path]);
  });
});
