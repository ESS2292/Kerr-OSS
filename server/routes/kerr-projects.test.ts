import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createKerrProjectRoutes } from "./kerr-projects.ts";
import type { RouteContext } from "./table.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

async function call(dataDir: string, method: string, query: string, body?: unknown, admin = true, path = "/api/kerr/projects") {
  let status = 0;
  let out: Record<string, unknown> = {};
  await createKerrProjectRoutes(dataDir)({
    req: {}, res: {}, url: new URL(`http://x${path}${query}`), path, method,
    auth: { kind: "loopback", scopes: admin ? ["admin"] : [] },
    json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; },
    readBody: async () => body,
  } as unknown as RouteContext);
  return { status, body: out };
}

describe("kerr project routes", () => {
  it("keeps Code's sessions: seeds once, marks new ones, and promoting one saves its folder as a project", async () => {
    const r = mkdtempSync(join(tmpdir(), "kerr-code-threads-route-"));
    roots.push(r);
    const repo = join(r, "repo"); mkdirSync(repo);
    const agentHome = join(r, "agent"); mkdirSync(agentHome);
    const ct = (method: string, body?: unknown, admin = true) => call(r, method, "", body, admin, "/api/kerr/code-threads");
    expect((await ct("GET", undefined, false)).status).toBe(403);
    expect((await ct("GET")).body).toMatchObject({ threads: [], seeded: false, worktreeRoot: join(r, "kerr", "worktrees") });
    expect((await ct("POST", { seed: [{ threadId: "a", cwd: agentHome }] })).body).toMatchObject({ threads: [], seeded: true });
    expect((await ct("POST", { threadIds: ["code-1"] })).body.threads).toEqual(["code-1"]);
    const promoted = await ct("POST", { threadIds: ["a"], project: agentHome });
    expect(promoted.body.threads).toEqual(["code-1", "a"]);
    expect(((await call(r, "GET", "")).body.projects as { path: string }[]).map((p) => p.path)).toEqual([agentHome]);
    expect((await ct("POST", { threadIds: [42] })).status).toBe(400);
  });

  it("lists, adds and hides", async () => {
    const r = mkdtempSync(join(tmpdir(), "kerr-proj-route-"));
    roots.push(r);
    mkdirSync(join(r, "one"));
    mkdirSync(join(r, "two"));
    expect((await call(r, "GET", "", undefined, false)).status).toBe(403);
    expect((await call(r, "POST", "", { path: "rel" })).status).toBe(400);
    expect((await call(r, "POST", "", { path: join(r, "one") })).status).toBe(200);
    const listed = await call(r, "GET", `?cwd=${encodeURIComponent(join(r, "two"))}`);
    expect((listed.body.projects as { name: string }[]).map((p) => p.name)).toEqual(["one", "two"]);
    await call(r, "DELETE", "", { path: join(r, "one") });
    expect(((await call(r, "GET", "")).body.projects as unknown[]).length).toBe(0);
  });
  it("makes and removes a session worktree", async () => {
    const r = mkdtempSync(join(tmpdir(), "kerr-wt-route-"));
    roots.push(r);
    const repo = join(r, "repo");
    mkdirSync(repo);
    const g = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
    g("init", "-q", "-b", "main"); g("-c", "user.email=k@k", "-c", "user.name=k", "commit", "-q", "--allow-empty", "-m", "i");
    const route = async (method: string, body: unknown) => {
      let status = 0; let out: Record<string, unknown> = {};
      await createKerrProjectRoutes(join(r, "data"))({ req: {}, res: {}, url: new URL("http://x/api/kerr/worktrees"), path: "/api/kerr/worktrees", method,
        auth: { kind: "loopback", scopes: ["admin"] }, json: (_x: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; }, readBody: async () => body } as unknown as RouteContext);
      return { status, body: out };
    };
    expect((await route("POST", { repo: "relative" })).status).toBe(400);
    const made = await route("POST", { repo, title: "Try it" });
    expect(made).toMatchObject({ status: 200, body: { ok: true } });
    expect((await route("DELETE", { path: made.body.path })).status).toBe(200);
  });
});
