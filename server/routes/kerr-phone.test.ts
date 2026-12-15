import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { createKerrPhoneRoutes } from "./kerr-phone.ts";
import { PASS } from "./pass.ts";
import type { PhoneBridgeStatus } from "../kerr/phone-bridge.ts";
import type { RequestAuth } from "../request-auth.ts";

const LIVE_STATUS: PhoneBridgeStatus = {
  state: "live",
  mode: "quick",
  url: "https://kerr-demo.trycloudflare.com",
  startedAt: 1700000000000,
  error: null,
  hasCloudflared: true,
  autoStart: false,
  hasNamedToken: false,
  namedUrl: null,
  localUrls: [],
};

const STOPPED_STATUS: PhoneBridgeStatus = {
  state: "stopped",
  mode: "quick",
  url: null,
  startedAt: null,
  error: null,
  hasCloudflared: true,
  autoStart: false,
  hasNamedToken: false,
  namedUrl: null,
  localUrls: [],
};

function makeCtx(path: string, method: string, auth: RequestAuth) {
  let statusCode = 0;
  let body: unknown = null;
  const ctx = {
    req: {} as IncomingMessage,
    res: {} as ServerResponse,
    url: new URL(`http://127.0.0.1:8799${path}`),
    path,
    method,
    auth,
    json: (_res: ServerResponse, status: number, payload: unknown) => {
      statusCode = status;
      body = payload;
    },
    readBody: vi.fn(async () => ({})),
  };
  return { ctx, result: () => ({ statusCode, body }) };
}

describe("createKerrPhoneRoutes", () => {
  it("passes through unrelated paths", async () => {
    const handler = createKerrPhoneRoutes({
      bridge: { status: () => STOPPED_STATUS, start: async () => LIVE_STATUS, stop: () => STOPPED_STATUS },
    });
    const { ctx } = makeCtx("/api/health", "GET", { kind: "loopback", scopes: ["admin", "client"] });
    expect(await handler(ctx)).toBe(PASS);
  });

  it("refuses non-admin and service-trust callers", async () => {
    const handler = createKerrPhoneRoutes({
      bridge: { status: () => STOPPED_STATUS, start: async () => LIVE_STATUS, stop: () => STOPPED_STATUS },
    });
    const service = makeCtx("/api/kerr/phone/start", "POST", { kind: "loopback", trust: "service", scopes: ["client"] });
    await handler(service.ctx);
    expect(service.result().statusCode).toBe(403);

    const clientSession = makeCtx("/api/kerr/phone/status", "GET", {
      kind: "session",
      via: "cookie",
      scopes: ["client"],
      session: { id: "s1", tokenHash: "hash", label: "Guest", scopes: ["client"], createdAt: 0, lastSeenAt: 0, expiresAt: 0 },
    });
    await handler(clientSession.ctx);
    expect(clientSession.result().statusCode).toBe(403);
  });

  it("starts, reads status, and stops for owner loopback", async () => {
    let current = STOPPED_STATUS;
    const handler = createKerrPhoneRoutes({
      bridge: {
        status: () => current,
        start: async () => { current = LIVE_STATUS; return current; },
        stop: () => { current = STOPPED_STATUS; return current; },
      },
    });
    const owner: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };

    const s1 = makeCtx("/api/kerr/phone/status", "GET", owner);
    await handler(s1.ctx);
    expect(s1.result()).toEqual({ statusCode: 200, body: STOPPED_STATUS });

    const started = makeCtx("/api/kerr/phone/start", "POST", owner);
    await handler(started.ctx);
    expect(started.result()).toEqual({ statusCode: 200, body: LIVE_STATUS });

    const stopped = makeCtx("/api/kerr/phone/stop", "POST", owner);
    await handler(stopped.ctx);
    expect(stopped.result()).toEqual({ statusCode: 200, body: STOPPED_STATUS });
  });

  it("updates persistent tunnel config for owner loopback and blocks guests", async () => {
    const updated: PhoneBridgeStatus = {
      ...STOPPED_STATUS,
      mode: "named",
      autoStart: true,
      hasNamedToken: true,
      namedUrl: "https://kerr.example.com",
    };
    const updateConfig = vi.fn(() => updated);
    const handler = createKerrPhoneRoutes({
      bridge: {
        status: () => STOPPED_STATUS,
        start: async () => LIVE_STATUS,
        stop: () => STOPPED_STATUS,
        updateConfig,
      },
    });
    const guest = makeCtx("/api/kerr/phone/config", "PATCH", {
      kind: "session",
      via: "cookie",
      scopes: ["client"],
      session: { id: "s1", tokenHash: "hash", label: "Guest", scopes: ["client"], createdAt: 0, lastSeenAt: 0, expiresAt: 0 },
    });
    await handler(guest.ctx);
    expect(guest.result().statusCode).toBe(403);
    expect(updateConfig).not.toHaveBeenCalled();

    const owner = makeCtx("/api/kerr/phone/config", "PATCH", { kind: "loopback", scopes: ["admin", "client"] });
    owner.ctx.readBody = vi.fn(async () => ({ autoStart: true, namedToken: "tok", namedUrl: "https://kerr.example.com" }));
    await handler(owner.ctx);
    expect(owner.result()).toEqual({ statusCode: 200, body: updated });
    expect(updateConfig).toHaveBeenCalledWith({ autoStart: true, namedToken: "tok", namedUrl: "https://kerr.example.com" });
  });
});
