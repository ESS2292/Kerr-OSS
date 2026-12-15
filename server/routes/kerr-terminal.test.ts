import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTerminals } from "../kerr/terminal.ts";
import { createKerrTerminalRoutes } from "./kerr-terminal.ts";
import type { RouteContext } from "./table.ts";

const terms = createTerminals();
const routes = createKerrTerminalRoutes(terms);
const roots: string[] = [];
afterEach(async () => {
  await terms.closeAllAndWait();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function call(method: string, path: string, body?: unknown, admin = true) {
  let status = 0;
  let out: Record<string, unknown> = {};
  const url = new URL(`http://x${path}`);
  await routes({ req: {}, res: {}, url, path: url.pathname, method, auth: { kind: "loopback", scopes: admin ? ["admin"] : [] },
    json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; }, readBody: async () => body } as unknown as RouteContext);
  return { status, body: out };
}

describe("terminal routes", () => {
  it("needs admin and a full path", async () => {
    expect((await call("POST", "/api/kerr/terminal", { cwd: "/tmp" }, false)).status).toBe(403);
    expect((await call("POST", "/api/kerr/terminal", { cwd: "rel" })).status).toBe(400);
    expect((await call("GET", "/api/kerr/terminal/not-an-id")).status).toBe(400);
  });
  it("opens, runs, reads and closes", async () => {
    const d = mkdtempSync(join(tmpdir(), "kerr-term-route-"));
    roots.push(d);
    const opened = await call("POST", "/api/kerr/terminal", { cwd: d });
    const id = opened.body.id as string;
    expect((await call("POST", `/api/kerr/terminal/${id}/input`, { text: "echo hello-kerr" })).status).toBe(200);
    let output = "";
    for (let i = 0; i < 100 && !output.includes("hello-kerr\n"); i++) {
      output = String((await call("GET", `/api/kerr/terminal/${id}?since=0`)).body.output);
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(output).toContain("hello-kerr\n");
    expect((await call("DELETE", `/api/kerr/terminal/${id}`)).status).toBe(200);
    expect((await call("GET", `/api/kerr/terminal/${id}`)).status).toBe(404);
  });
});

describe("terminal wait detection", () => {
  it("marks only a terminal GET with a wait as a long poll", async () => {
    const { isTerminalWait } = await import("./kerr-terminal.ts");
    const id = "0123abcd-0123-4abc-8def-0123456789ab";
    expect(isTerminalWait("GET", new URL(`http://x/api/kerr/terminal/${id}?since=0&wait=25000`))).toBe(true);
    expect(isTerminalWait("GET", new URL(`http://x/api/kerr/terminal/${id}?since=0`))).toBe(false);
    expect(isTerminalWait("POST", new URL(`http://x/api/kerr/terminal/${id}?wait=1`))).toBe(false);
    expect(isTerminalWait("GET", new URL(`http://x/api/kerr/terminal/${id}/input?wait=1`))).toBe(false);
  });
});
