import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import type { UpstreamUpgradeChecker, UpstreamUpgradesReport } from "../kerr/upstream-upgrades.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createKerrUpgradeRoutes } from "./kerr-upgrades.ts";
import { PASS } from "./pass.ts";

const SAMPLE: UpstreamUpgradesReport = {
  checkedAt: 1_700_000_000_000,
  checking: false,
  autoCheckHours: 12,
  mausbot: {
    repo: "milind-soni/OpenMausBot",
    syncedSha: "7621e9c134",
    syncedLabel: "0.1.198",
    latestSha: "7621e9c134",
    latestRelease: null,
    aheadBy: 0,
    hasUpdate: false,
    compareUrl: null,
    commits: [],
    error: null,
  },
  opencode: {
    repo: "anomalyco/opencode",
    pinnedVersion: "2.4.5",
    installedVersion: "2.4.5",
    installedBinary: "C:\\opencode.exe",
    latestVersion: "2.4.5",
    publishedAt: null,
    releaseUrl: null,
    notes: null,
    pinnedBehind: false,
    installedBehind: false,
    hasUpdate: false,
    error: null,
  },
};

function makeCtx(path: string, method: string, auth: RequestAuth, body: unknown = {}) {
  let statusCode = 0;
  let payload: unknown = null;
  return {
    ctx: {
      req: {} as IncomingMessage,
      res: {} as ServerResponse,
      url: new URL(`http://127.0.0.1:8799${path}`),
      path,
      method,
      auth,
      json: (_res: ServerResponse, status: number, out: unknown) => { statusCode = status; payload = out; },
      readBody: vi.fn(async () => body),
    },
    result: () => ({ statusCode, payload }),
  };
}

describe("createKerrUpgradeRoutes", () => {
  const checker: UpstreamUpgradeChecker = {
    status: vi.fn(() => SAMPLE),
    check: vi.fn(async () => SAMPLE),
    acknowledgeMausBot: vi.fn(() => SAMPLE),
    start: vi.fn(),
    stop: vi.fn(),
  };

  it("ignores unrelated routes and blocks non-admins", async () => {
    const handler = createKerrUpgradeRoutes({ checker });
    expect(await handler(makeCtx("/api/health", "GET", { kind: "loopback", scopes: ["admin", "client"] }).ctx)).toBe(PASS);
    const denied = makeCtx("/api/kerr/upstream-upgrades", "GET", { kind: "loopback", trust: "service", scopes: ["client"] });
    await handler(denied.ctx);
    expect(denied.result().statusCode).toBe(403);
  });

  it("returns cached status, forces check, and acknowledges sha for owner", async () => {
    const handler = createKerrUpgradeRoutes({ checker });
    const owner: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };

    const g = makeCtx("/api/kerr/upstream-upgrades", "GET", owner);
    await handler(g.ctx);
    expect(g.result().statusCode).toBe(200);

    const p = makeCtx("/api/kerr/upstream-upgrades/check", "POST", owner);
    await handler(p.ctx);
    expect(p.result().statusCode).toBe(200);
    expect(checker.check).toHaveBeenCalledWith({ force: true });

    const ack = makeCtx("/api/kerr/upstream-upgrades/ack", "POST", owner, { sha: "abcdef1234" });
    await handler(ack.ctx);
    expect(ack.result().statusCode).toBe(200);
    expect(checker.acknowledgeMausBot).toHaveBeenCalledWith("abcdef1234");
  });
});
