import { describe, expect, it } from "vitest";
import { kerrSignalRoutes } from "./kerr-signals.ts";
import { PASS, type RouteContext } from "./pass.ts";

function context(path: string, method: string, query = "") {
  const body: { status?: number; payload?: unknown } = {};
  const ctx = {
    req: {},
    res: {},
    url: new URL(`http://localhost${path}${query}`),
    path,
    method,
    auth: { scopes: ["admin"] },
    json: (_res: unknown, status: number, payload: unknown) => { body.status = status; body.payload = payload; },
    readBody: async () => null,
  } as unknown as RouteContext;
  return { ctx, body };
}

describe("signal routes", () => {
  it("passes unrelated paths", async () => {
    const { ctx } = context("/api/kerr/other", "GET");
    expect(await kerrSignalRoutes(ctx)).toBe(PASS);
  });

  it("returns an empty scan for an empty query", async () => {
    const { ctx, body } = context("/api/kerr/signals", "GET", "?q=");
    await kerrSignalRoutes(ctx);
    expect(body.status).toBe(200);
    expect(body.payload).toMatchObject({ signals: [] });
    expect(typeof (body.payload as { scannedAt: number }).scannedAt).toBe("number");
  });

  it("rejects non-admin callers", async () => {
    const { ctx, body } = context("/api/kerr/signals", "GET", "?q=ai");
    (ctx.auth as unknown as { scopes: string[] }).scopes = ["chat"];
    await kerrSignalRoutes(ctx);
    expect(body.status).toBe(403);
  });
});
