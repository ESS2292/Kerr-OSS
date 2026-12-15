import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RequestAuth } from "../request-auth.ts";
import { createGoalGateStore } from "../host/goal-gates.ts";
import { PASS, type RouteContext } from "./table.ts";
import { createKerrGoalGateRoutes } from "./kerr-goal-gates.ts";

const auth = { kind: "loopback", scopes: ["admin", "client"] } as RequestAuth;
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function request(path: string, body?: unknown, method = "POST") {
  const sent: { status?: number; body?: any } = {};
  const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false });
  const context = {
    req: {} as RouteContext["req"], res: res as unknown as RouteContext["res"],
    url: new URL(`http://x${path}`), path: path.split("?")[0]!, method, auth,
    json: ((_res: unknown, status: number, value: unknown) => { sent.status = status; sent.body = value; res.writableEnded = true; res.writableFinished = true; }) as unknown as RouteContext["json"],
    readBody: (async () => body) as unknown as RouteContext["readBody"],
  } as RouteContext;
  return { context, sent };
}

describe("goal gate routes", () => {
  it("stores a gate and freezes its inputs", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "kerr-gate-route-"));
    dirs.push(dataDir);
    const cwd = mkdtempSync(join(tmpdir(), "kerr-gate-cwd-"));
    dirs.push(cwd);
    writeFileSync(join(cwd, "check.test.ts"), "original");
    const store = createGoalGateStore(dataDir);
    const route = createKerrGoalGateRoutes({ store });
    const { context, sent } = request("/api/kerr/goal-gates", { threadId: "t1", command: "pnpm test", cwd, freezePaths: ["check.test.ts"] });
    await route(context);
    expect(sent).toEqual({ status: 200, body: { ok: true } });
    expect(store.get("t1")?.specs[0]).toMatchObject({ command: "pnpm test", freezePaths: ["check.test.ts"] });
    expect(store.manifests("t1")["gate-1"]).toBeTruthy();
  });

  it("rejects a missing freeze path without saving", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "kerr-gate-route-"));
    dirs.push(dataDir);
    const store = createGoalGateStore(dataDir);
    const route = createKerrGoalGateRoutes({ store });
    const { context, sent } = request("/api/kerr/goal-gates", { threadId: "t1", command: "pnpm test", cwd: dataDir, freezePaths: ["missing"] });
    await route(context);
    expect(sent.status).toBe(400);
    expect(store.get("t1")).toBeNull();
  });

  it("reads the latest gate state", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "kerr-gate-route-"));
    dirs.push(dataDir);
    const store = createGoalGateStore(dataDir);
    store.saveSpecs("t1", [{ id: "gate-1", command: "pnpm test", cwd: dataDir, timeoutMs: 1000, retries: 0, freezePaths: [], createdAt: 1 }]);
    store.recordRuns("t1", [{ id: "gate-1", status: "passed", attempts: 1, exitCode: 0, outputTail: "ok", freezeChanges: [], durationMs: 1 }]);
    const route = createKerrGoalGateRoutes({ store });
    const { context, sent } = request("/api/kerr/goal-gates?threadId=t1", undefined, "GET");
    await route(context);
    expect(sent.body.runs[0]).toMatchObject({ status: "passed", exitCode: 0 });
  });

  it("passes other paths", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "kerr-gate-route-"));
    dirs.push(dataDir);
    const route = createKerrGoalGateRoutes({ store: createGoalGateStore(dataDir) });
    const { context } = request("/api/other");
    expect(await route(context)).toBe(PASS);
  });
});