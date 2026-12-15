import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { commitAll, gitStatus, openPr, prFor, pushBranch, type GithubDeps } from "./git-actions.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const g = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

/** A repo cloned from a local bare remote, with origin/HEAD set and the remote URL then pointed at GitHub for the API. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), "kerr-git-"));
  roots.push(root);
  const bare = join(root, "remote.git");
  const seed = join(root, "seed");
  mkdirSync(seed);
  g(root, "init", "-q", "--bare", "-b", "main", bare);
  g(seed, "init", "-q", "-b", "main");
  g(seed, "config", "user.email", "k@k"); g(seed, "config", "user.name", "k");
  writeFileSync(join(seed, "a.txt"), "a");
  g(seed, "add", "."); g(seed, "commit", "-qm", "init");
  g(seed, "remote", "add", "origin", bare); g(seed, "push", "-q", "origin", "main");
  const repo = join(root, "repo");
  g(root, "clone", "-q", bare, repo);
  g(repo, "config", "user.email", "k@k"); g(repo, "config", "user.name", "k");
  return { root, bare, repo };
}

describe("git actions", () => {
  it("reads branch, default branch, ahead and changed files", async () => {
    const { repo } = setup();
    g(repo, "switch", "-q", "-c", "kerr/fix");
    writeFileSync(join(repo, "b.txt"), "b");
    expect(await gitStatus(repo)).toMatchObject({ branch: "kerr/fix", upstream: null, defaultBranch: "main", changed: 1, github: null });
    expect(await gitStatus(join(repo, "..", "..")) ).toBeNull();
  });

  it("commits everything and refuses an empty message or nothing to commit", async () => {
    const { repo } = setup();
    expect(await commitAll(repo, "x")).toEqual({ ok: false, reason: "Nothing to commit." });
    writeFileSync(join(repo, "b.txt"), "b");
    expect(await commitAll(repo, "  ")).toEqual({ ok: false, reason: "Write a commit message first." });
    const done = await commitAll(repo, "Add b");
    expect(done.ok).toBe(true);
    expect(g(repo, "log", "-1", "--format=%s")).toBe("Add b");
    expect((await gitStatus(repo))?.changed).toBe(0);
  });

  it("pushes a feature branch, and refuses main unless allowed", async () => {
    const { repo, bare } = setup();
    writeFileSync(join(repo, "c.txt"), "c");
    await commitAll(repo, "on main");
    expect(await pushBranch(repo)).toEqual({ ok: false, reason: "This is main, the repo's main branch. Pushing it needs your OK." });
    g(repo, "switch", "-q", "-c", "kerr/feature");
    expect(await pushBranch(repo)).toEqual({ ok: true, branch: "kerr/feature" });
    expect(g(bare, "branch", "--list", "kerr/feature")).toContain("kerr/feature");
    expect(await gitStatus(repo)).toMatchObject({ upstream: "origin/kerr/feature", ahead: 0 });
    g(repo, "switch", "-q", "main");
    expect((await pushBranch(repo, { allowDefault: true })).ok).toBe(true);
  });

  it("opens a pull request through GitHub and reports its checks", async () => {
    const { repo } = setup();
    g(repo, "switch", "-q", "-c", "kerr/pr");
    writeFileSync(join(repo, "d.txt"), "d");
    await commitAll(repo, "d");
    const pushUrl = g(repo, "remote", "get-url", "origin");
    // GitHub owns the API side; the local bare repo still takes the push.
    g(repo, "remote", "set-url", "origin", "https://github.com/emilio/kerr.git");
    g(repo, "remote", "set-url", "--push", "origin", pushUrl);
    const calls: { method: string; url: string; body?: unknown }[] = [];
    let opened = false;
    const deps: GithubDeps = {
      token: async () => "t0ken",
      fetch: (async (url: string, init?: RequestInit) => {
        calls.push({ method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
        if (url.includes("/pulls?")) return json(opened ? [{ number: 7, html_url: "https://github.com/emilio/kerr/pull/7", state: "open", merged_at: null, head: { sha: "abc" } }] : []);
        if (url.endsWith("/pulls")) { opened = true; return json({ number: 7, html_url: "https://github.com/emilio/kerr/pull/7", state: "open", merged_at: null, head: { sha: "abc" } }, 201); }
        if (url.includes("/check-runs")) return json({ check_runs: [{ status: "completed", conclusion: "success" }, { status: "completed", conclusion: "failure" }] });
        return json({}, 404);
      }) as typeof fetch,
    };
    const out = await openPr(repo, { title: "Fix it", body: "Details" }, deps);
    expect(out).toEqual({ ok: true, pr: { number: 7, url: "https://github.com/emilio/kerr/pull/7", state: "open", draft: false, checks: "pending" } });
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ title: "Fix it", body: "Details", head: "kerr/pr", base: "main" });
    expect(calls.every((c) => c.url.startsWith("https://api.github.com/repos/emilio/kerr/"))).toBe(true);
    expect(await prFor(repo, deps)).toMatchObject({ number: 7, checks: "failing" });
    expect(await openPr(repo, { title: "Again" }, deps)).toMatchObject({ ok: true, pr: { number: 7 } });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("says to connect GitHub when there is no sign-in", async () => {
    const { repo } = setup();
    g(repo, "switch", "-q", "-c", "kerr/x");
    g(repo, "remote", "set-url", "origin", "https://github.com/emilio/kerr.git");
    g(repo, "commit", "-q", "--allow-empty", "-m", "e");
    const deps: GithubDeps = { token: async () => null, fetch: (async () => { throw new Error("no call expected"); }) as typeof fetch };
    expect(await prFor(repo, deps)).toBeNull();
  });
});
