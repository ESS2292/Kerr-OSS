import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addProject, listProjectFiles, listProjects, removeProject, setGitMissingForTests } from "./projects.ts";
import { createSessionWorktree } from "./worktrees.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
function root() {
  const r = mkdtempSync(join(tmpdir(), "kerr-projects-"));
  roots.push(r);
  mkdirSync(join(r, "data"));
  return r;
}
function repo(path: string, commit = true) {
  mkdirSync(path, { recursive: true });
  const g = (...args: string[]) => execFileSync("git", args, { cwd: path, stdio: "ignore" });
  g("init", "-q", "-b", "main");
  g("config", "user.email", "k@k");
  g("config", "user.name", "k");
  if (commit) {
    writeFileSync(join(path, "a.txt"), "a");
    g("add", ".");
    g("commit", "-qm", "init");
  }
}

describe("projects", () => {
  it("git repo with an untracked file is dirty on main", async () => {
    const r = root();
    repo(join(r, "alpha"));
    writeFileSync(join(r, "alpha", "new.txt"), "x");
    expect(await listProjects(join(r, "data"), [join(r, "alpha")])).toEqual([{ path: join(r, "alpha"), name: "alpha", branch: "main", dirty: true, git: true }]);
  });
  it("clean repo and an unborn branch", async () => {
    const r = root();
    repo(join(r, "clean"));
    repo(join(r, "fresh"), false);
    const out = await listProjects(join(r, "data"), [join(r, "clean"), join(r, "fresh")]);
    expect(out.map((p) => [p.name, p.branch, p.dirty])).toEqual([["clean", "main", false], ["fresh", "main", false]]);
  });
  it("without the git program, a repo still shows its branch and unknown dirty state", async () => {
    const r = root();
    repo(join(r, "alpha"));
    setGitMissingForTests(true);
    try {
      expect(await listProjects(join(r, "data"), [join(r, "alpha")])).toEqual([{ path: join(r, "alpha"), name: "alpha", branch: "main", dirty: null, git: true }]);
    } finally {
      setGitMissingForTests(false);
    }
  });
  it("a session in a Kerr worktree belongs to its repo's project, not a project of its own", async () => {
    const r = root();
    repo(join(r, "alpha"));
    const wt = await createSessionWorktree(join(r, "data"), join(r, "alpha"), "Feature");
    if (!wt.ok) throw new Error(wt.reason);
    const out = await listProjects(join(r, "data"), [wt.path]);
    expect(out.map((p) => p.name)).toEqual(["alpha"]);
    expect(out[0]!.worktrees).toEqual([{ path: wt.path, branch: wt.branch }]);
  });
  it("non-git folder", async () => {
    const r = root();
    mkdirSync(join(r, "plain"));
    expect(await listProjects(join(r, "data"), [join(r, "plain")])).toEqual([{ path: join(r, "plain"), name: "plain", branch: null, dirty: null, git: false }]);
  });
  it("missing folder dropped; duplicates and relative paths ignored", async () => {
    const r = root();
    mkdirSync(join(r, "p"));
    const out = await listProjects(join(r, "data"), [join(r, "gone"), join(r, "p"), `${join(r, "p")}/`, "relative"]);
    expect(out.map((p) => p.name)).toEqual(["p"]);
  });
  it("saved projects show without sessions; removing hides session folders too", async () => {
    const r = root();
    const data = join(r, "data");
    mkdirSync(join(r, "saved"));
    mkdirSync(join(r, "worked"));
    expect(addProject(data, join(r, "saved"))).toEqual({ ok: true });
    expect(addProject(data, join(r, "nope"))).toEqual({ ok: false, error: "That folder does not exist" });
    expect((await listProjects(data, [join(r, "worked")])).map((p) => p.name)).toEqual(["saved", "worked"]);
    removeProject(data, join(r, "worked"));
    expect((await listProjects(data, [join(r, "worked")])).map((p) => p.name)).toEqual(["saved"]);
    addProject(data, join(r, "worked"));
    expect((await listProjects(data, [])).map((p) => p.name)).toEqual(["saved", "worked"]);
  });
  it("lists files for @ completion: git list in a repo, a walk without git", async () => {
    const r = root();
    repo(join(r, "alpha"));
    writeFileSync(join(r, "alpha", ".gitignore"), "secret.env\n");
    writeFileSync(join(r, "alpha", "secret.env"), "x");
    mkdirSync(join(r, "alpha", "src"));
    writeFileSync(join(r, "alpha", "src", "b.ts"), "x");
    expect((await listProjectFiles(join(r, "alpha"))).sort()).toEqual([".gitignore", "a.txt", "src/b.ts"]);
    mkdirSync(join(r, "plain", "node_modules", "x"), { recursive: true });
    writeFileSync(join(r, "plain", "node_modules", "x", "i.js"), "x");
    writeFileSync(join(r, "plain", "main.py"), "x");
    expect(await listProjectFiles(join(r, "plain"))).toEqual(["main.py"]);
  });
});
