import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createKerrUsageRoutes } from "./kerr-usage.ts";
import type { RouteContext } from "./table.ts";

const routes = createKerrUsageRoutes(mkdtempSync(join(tmpdir(), "kerr-usage-")));
async function call(path: string, admin = true) {
  let status = 0, out: Record<string, unknown> = {};
  const url = new URL(`http://x${path}`);
  await routes({ req: {}, res: {}, url, path: url.pathname, method: "GET", auth: { kind: "loopback", scopes: admin ? ["admin"] : [] },
    json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; } } as unknown as RouteContext);
  return { status, body: out };
}

describe("session usage route", () => {
  it("needs admin and a thread id", async () => {
    expect((await call("/api/kerr/usage/thread?threadId=t1", false)).status).toBe(403);
    expect((await call("/api/kerr/usage/thread?threadId=../x")).status).toBe(400);
  });
  it("answers zeros for a session with no usage yet", async () => {
    const out = await call("/api/kerr/usage/thread?threadId=t1");
    expect(out.status).toBe(200);
    expect(out.body.usage).toMatchObject({ input: 0, output: 0, cost: 0, turns: [] });
  });
});
