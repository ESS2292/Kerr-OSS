import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { kerrFilesRoutes } from "./kerr-files.ts";
import type { RouteContext } from "./table.ts";

async function call(method: string, path: string, body?: unknown, admin = true) {
  let status = 0;
  let out: Record<string, unknown> = {};
  const url = new URL(`http://x${path}`);
  const r = await kerrFilesRoutes({ req: {}, res: {}, url, path: url.pathname, method, auth: { kind: "loopback", scopes: admin ? ["admin"] : [] },
    json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; }, readBody: async () => body } as unknown as RouteContext);
  return { status, body: out, passed: r !== undefined && status === 0 };
}

describe("files routes", () => {
  const d = mkdtempSync(join(tmpdir(), "kerr-files-route-"));
  writeFileSync(join(d, "a.txt"), "one\n");
  const q = (p: Record<string, string>) => new URLSearchParams(p).toString();

  it("needs admin", async () => {
    expect((await call("GET", `/api/kerr/files?${q({ cwd: d })}`, undefined, false)).status).toBe(403);
  });
  it("lists, reads and saves", async () => {
    const list = await call("GET", `/api/kerr/files?${q({ cwd: d, dir: "" })}`);
    expect(list.status).toBe(200);
    expect((list.body.entries as { name: string }[]).map((e) => e.name)).toEqual(["a.txt"]);
    const read = await call("GET", `/api/kerr/files/read?${q({ cwd: d, path: "a.txt" })}`);
    expect(read.body).toEqual({ text: "one\n" });
    expect((await call("PUT", "/api/kerr/files/write", { cwd: d, path: "a.txt", text: "two\n", base: "one\n" })).status).toBe(200);
    expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("two\n");
  });
  it("answers 409 for a stale save, 404 for a missing file, 400 outside the folder", async () => {
    expect((await call("PUT", "/api/kerr/files/write", { cwd: d, path: "a.txt", text: "x", base: "one\n" })).status).toBe(409);
    expect((await call("GET", `/api/kerr/files/read?${q({ cwd: d, path: "nope.txt" })}`)).status).toBe(404);
    expect((await call("GET", `/api/kerr/files/read?${q({ cwd: d, path: "../etc/passwd" })}`)).status).toBe(400);
    expect((await call("PUT", "/api/kerr/files/write", { cwd: d, path: "a.txt", text: 5 })).status).toBe(400);
  });

  it("runs one command in the folder", async () => {
    const out = await call("POST", "/api/kerr/run", { cwd: d, command: "node -e \"console.log('ran-ok')\"" });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ code: 0 });
    expect(String(out.body.output)).toContain("ran-ok");
    expect((await call("POST", "/api/kerr/run", { cwd: d, command: "" })).status).toBe(400);
    expect((await call("POST", "/api/kerr/run", { cwd: d, command: "echo" }, false)).status).toBe(403);
  });
});
