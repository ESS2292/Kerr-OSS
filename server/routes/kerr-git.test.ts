import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createKerrGitRoutes } from "./kerr-git.ts";
import type { RouteContext } from "./table.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

describe("git routes", () => {
  it("needs admin, reads status, commits, caches PR lookups", async () => {
    let lookups = 0;
    const routes = createKerrGitRoutes({ token: async () => "t", fetch: (async () => { lookups++; return new Response("[]"); }) as typeof fetch });
    const call = async (method: string, path: string, body?: unknown, admin = true) => {
      let status = 0; let out: Record<string, unknown> = {};
      const url = new URL(`http://x${path}`);
      await routes({ req: {}, res: {}, url, path: url.pathname, method, auth: { kind: "loopback", scopes: admin ? ["admin"] : [] },
        json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; }, readBody: async () => body } as unknown as RouteContext);
      return { status, body: out };
    };
    const repo = mkdtempSync(join(tmpdir(), "kerr-git-route-"));
    roots.push(repo);
    const g = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
    g("init", "-q", "-b", "main"); g("config", "user.email", "k@k"); g("config", "user.name", "k");
    g("commit", "-q", "--allow-empty", "-m", "i"); g("switch", "-q", "-c", "kerr/a");
    g("remote", "add", "origin", "https://github.com/emilio/kerr.git");
    expect((await call("GET", `/api/kerr/git?cwd=${encodeURIComponent(repo)}`, undefined, false)).status).toBe(403);
    writeFileSync(join(repo, "x.txt"), "x");
    const status = await call("GET", `/api/kerr/git?cwd=${encodeURIComponent(repo)}`);
    expect(status.body.status).toMatchObject({ branch: "kerr/a", changed: 1, github: "emilio/kerr" });
    expect((await call("POST", "/api/kerr/git/commit", { cwd: repo, message: "x" })).status).toBe(200);
    expect((await call("POST", "/api/kerr/git/commit", { cwd: repo, message: "x" })).body).toEqual({ ok: false, reason: "Nothing to commit." });
    const before = lookups;
    await call("GET", `/api/kerr/git/prs?cwd=${encodeURIComponent(repo)}`);
    await call("GET", `/api/kerr/git/prs?cwd=${encodeURIComponent(repo)}`);
    expect(lookups - before).toBe(0); // cached from the status read above
  });

  it("coalesces concurrent PR lookups for the same repo into a single GitHub call", async () => {
    let lookups = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const routes = createKerrGitRoutes({
      token: async () => "t",
      fetch: (async () => { lookups++; await gate; return new Response("[]"); }) as typeof fetch,
    });
    const call = async (path: string) => {
      let status = 0; let out: Record<string, unknown> = {};
      const url = new URL(`http://x${path}`);
      await routes({ req: {}, res: {}, url, path: url.pathname, method: "GET", auth: { kind: "loopback", scopes: ["admin"] },
        json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; }, readBody: async () => undefined } as unknown as RouteContext);
      return { status, body: out };
    };
    const repo = mkdtempSync(join(tmpdir(), "kerr-git-coal-"));
    roots.push(repo);
    const g = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
    g("init", "-q", "-b", "main"); g("config", "user.email", "k@k"); g("config", "user.name", "k");
    g("commit", "-q", "--allow-empty", "-m", "i"); g("switch", "-q", "-c", "kerr/coal");
    g("remote", "add", "origin", "https://github.com/emilio/kerr.git");
    const p1 = call(`/api/kerr/git?cwd=${encodeURIComponent(repo)}`);
    const p2 = call(`/api/kerr/git/prs?cwd=${encodeURIComponent(repo)}`);
    await new Promise((r) => setTimeout(r, 80));
    release();
    await Promise.all([p1, p2]);
    expect(lookups).toBe(1);
  });
});
