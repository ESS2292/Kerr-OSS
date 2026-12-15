import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { diffStat, mergeIntoMain } from "./git-actions.ts";

const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();
let dirs: string[] = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });

function repo() {
  const root = mkdtempSync(join(tmpdir(), "kerr-merge-"));
  dirs.push(root);
  const main = join(root, "main");
  execFileSync("git", ["init", "-q", "-b", "main", main]);
  run(main, "config", "user.email", "t@t.test");
  run(main, "config", "user.name", "t");
  writeFileSync(join(main, "a.txt"), "one\n");
  run(main, "add", "-A");
  run(main, "commit", "-qm", "init");
  const wt = join(root, "wt");
  run(main, "worktree", "add", "-q", "-b", "feature", wt);
  return { main, wt };
}

describe("worktree merge", () => {
  it("counts changed lines and refuses to merge uncommitted work", async () => {
    const { wt } = repo();
    writeFileSync(join(wt, "a.txt"), "one\ntwo\nthree\n");
    expect(await diffStat(wt)).toMatchObject({ branch: "feature", files: 1, added: 2, removed: 0 });
    expect(await mergeIntoMain(wt)).toMatchObject({ ok: false });
  });
  it("merges a committed branch into the main checkout", async () => {
    const { main, wt } = repo();
    writeFileSync(join(wt, "b.txt"), "new\n");
    run(wt, "add", "-A");
    run(wt, "commit", "-qm", "feature work");
    const out = await mergeIntoMain(wt);
    expect(out).toMatchObject({ ok: true, branch: "feature", into: "main" });
    expect(run(main, "log", "--oneline", "-1")).toContain("Merge feature from Kerr");
  });
  it("refuses when the main checkout has uncommitted changes", async () => {
    const { main, wt } = repo();
    writeFileSync(join(wt, "b.txt"), "new\n");
    run(wt, "add", "-A");
    run(wt, "commit", "-qm", "feature work");
    writeFileSync(join(main, "a.txt"), "dirty\n");
    expect(await mergeIntoMain(wt)).toMatchObject({ ok: false });
  });
});
