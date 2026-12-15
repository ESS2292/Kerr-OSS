import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteContext } from "./table.ts";
import { createKerrImprovementRoutes, type KerrImprovementDeps } from "./kerr-improvement.ts";

const auth = { kind: "loopback", scopes: ["admin", "client"] } as RequestAuth;
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); });

function request(method: string, body?: unknown) {
  const sent: { status?: number; body?: any } = {};
  const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false });
  const context = {
    req: {} as RouteContext["req"], res: res as unknown as RouteContext["res"],
    url: new URL("http://x/api/kerr/improvement"), path: "/api/kerr/improvement", method, auth,
    json: ((_res: unknown, status: number, value: unknown) => { sent.status = status; sent.body = value; res.writableEnded = true; res.writableFinished = true; }) as unknown as RouteContext["json"],
    readBody: (async () => body) as unknown as RouteContext["readBody"],
  } as RouteContext;
  return { context, sent };
}

function measurement(overrides: Record<string, unknown> = {}) {
  return {
    value: 80,
    testsPassed: true,
    changedTests: false,
    files: ["src/a.ts"],
    worktree: "C:\\worktrees\\candidate",
    branch: "kerr/candidate",
    metricOutput: "80",
    testOutput: "ok",
    ...overrides,
  };
}

function createBody(extra: Record<string, unknown> = {}) {
  return {
    action: "create",
    repo: "C:\\repo",
    metric: "p95 latency (ms)",
    direction: "lower",
    samples: [100, 102, 98, 101, 99],
    allowlist: ["src"],
    metricCommand: "node bench.js",
    testCommand: "pnpm test",
    knownWinRef: "known-win",
    ...extra,
  };
}

function deps(overrides: Partial<KerrImprovementDeps> = {}): KerrImprovementDeps {
  return {
    resolve: async () => "a".repeat(40),
    measure: vi.fn(async () => measurement()),
    measureWorktree: vi.fn(async () => measurement()),
    ...overrides,
  };
}

async function createRun(route: ReturnType<typeof createKerrImprovementRoutes>, body: Record<string, unknown>) {
  const created = request("POST", body);
  await route(created.context);
  return created.sent;
}

describe("improvement routes", () => {
  it("measures the known-win ref instead of trusting browser values", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-improvement-route-"));
    dirs.push(dir);
    const injected = deps({
      measure: vi.fn(async () => measurement({ value: 80, testsPassed: false })),
    });
    const route = createKerrImprovementRoutes(dir, injected);
    const sent = await createRun(route, createBody({ knownWin: { value: 1, testsPassed: true } }));

    expect(sent.status).toBe(201);
    expect(injected.measure).toHaveBeenCalledWith(expect.objectContaining({
      repo: "C:\\repo",
      candidateRef: "known-win",
      label: "known-win",
      metricCommand: "node bench.js",
      testCommand: "pnpm test",
    }));
    expect(sent.body.run.knownWinRef).toBe("known-win");
    expect(sent.body.run.calibration.knownWin).toEqual({ value: 80, passed: false });
    expect(sent.body.run.calibration.trusted).toBe(false);
  });

  it("requires a known-win ref and measurement commands", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-improvement-route-"));
    dirs.push(dir);
    const route = createKerrImprovementRoutes(dir, deps());
    const missingRef = await createRun(route, createBody({ knownWinRef: undefined }));
    expect(missingRef.status).toBe(400);
    expect(missingRef.body.error).toMatch(/knownWinRef/);

    const missingCommands = await createRun(route, createBody({ metricCommand: "" }));
    expect(missingCommands.status).toBe(400);
    expect(missingCommands.body.error).toMatch(/metricCommand/);
  });

  it("records generated candidates from worktree measurements", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-improvement-route-"));
    dirs.push(dir);
    const generate = vi.fn(async () => ({ worktree: "C:\\worktrees\\generated", branch: "kerr/generated", text: "done" }));
    const measureWorktree = vi.fn(async () => measurement({ value: 91, testsPassed: true }));
    const route = createKerrImprovementRoutes(dir, deps({ generate, measureWorktree }));
    const created = await createRun(route, createBody());
    const id = created.body.run.id as string;

    const sent = request("POST", {
      action: "generate",
      id,
      label: "generated-index",
      botId: "bot-1",
      prompt: "Add a cache without changing tests",
      testsPassed: false,
    });
    await route(sent.context);

    expect(sent.sent.status).toBe(200);
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({
      repo: "C:\\repo",
      baseCommit: "a".repeat(40),
      label: "generated-index",
      botId: "bot-1",
      prompt: "Add a cache without changing tests",
    }));
    expect(measureWorktree).toHaveBeenCalledWith(expect.objectContaining({
      worktree: "C:\\worktrees\\generated",
      branch: "kerr/generated",
      metricCommand: "node bench.js",
      testCommand: "pnpm test",
    }));
    expect(sent.sent.body.run.candidates[0]).toMatchObject({
      label: "generated-index",
      value: 91,
      testsPassed: true,
      worktree: "C:\\worktrees\\generated",
      branch: "kerr/generated",
    });
  });

  it("passes other paths", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-improvement-route-"));
    dirs.push(dir);
    const route = createKerrImprovementRoutes(dir, deps());
    const sent: { status?: number; body?: any } = {};
    const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false });
    const context = {
      req: {} as RouteContext["req"], res: res as unknown as RouteContext["res"],
      url: new URL("http://x/api/other"), path: "/api/other", method: "GET", auth,
      json: (() => undefined) as unknown as RouteContext["json"],
      readBody: (async () => ({})) as unknown as RouteContext["readBody"],
    } as RouteContext;
    expect(await route(context)).toBe(PASS);
    expect(sent.status).toBeUndefined();
  });
});