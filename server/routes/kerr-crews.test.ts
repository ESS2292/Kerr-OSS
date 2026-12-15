import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createKerrCrewRoutes, crewBillingRefusals } from "./kerr-crews.ts";
import type { KerrEngineInstance, KerrEngines } from "../kerr/engines.ts";
import type { RouteContext } from "./table.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

describe("crew routes", () => {
  it("saves crews and jobs, enforces the lease", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-crew-route-"));
    roots.push(dir);
    const routes = createKerrCrewRoutes(dir, () => ["a", "b"]);
    const call = async (method: string, path: string, body?: unknown, admin = true) => {
      let status = 0; let out: Record<string, unknown> = {};
      await routes({ req: {}, res: {}, url: new URL(`http://x${path}`), path, method, auth: { kind: "loopback", scopes: admin ? ["admin"] : [] },
        json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; }, readBody: async () => body } as unknown as RouteContext);
      return { status, body: out };
    };
    expect((await call("GET", "/api/kerr/crews", undefined, false)).status).toBe(403);
    expect((await call("PUT", "/api/kerr/crews", { repo: "/r", crew: { coders: ["a", "b"], lead: "a" } })).body).toEqual({ crew: { coders: ["a", "b"], lead: "a" } });
    expect((await call("GET", "/api/kerr/crews")).body).toEqual({ crews: { [normalize("/r")]: { coders: ["a", "b"], lead: "a" } } });
    expect((await call("PUT", "/api/kerr/jobs/job123", { owner: "win-a", job: { id: "job123", repo: "/r" } })).status).toBe(200);
    expect((await call("PUT", "/api/kerr/jobs/job123", { owner: "win-b", job: { id: "job123", repo: "/r" } })).status).toBe(409);
    expect((await call("PUT", "/api/kerr/jobs/job123", { owner: "win-a", job: { id: "other1", repo: "/r" } })).status).toBe(400);
    expect((await call("GET", "/api/kerr/jobs")).body.jobs).toHaveLength(1);
    expect((await call("GET", "/api/kerr/jobs/job123")).body.job).toMatchObject({ id: "job123", lease: { owner: "win-a" } });
    expect((await call("POST", "/api/kerr/jobs/job123/lease", { owner: "win-b" })).status).toBe(409);
  });
});

describe("crew billing", () => {
  const inst = (id: string): KerrEngineInstance => ({ instanceId: id, driverKind: id, displayName: id, enabled: true, models: { options: [{ id: `${id}-m` }] } });
  const engines: KerrEngines = { instances: () => [inst("claude"), inst("anthropicApi")], access: (id) => (id === "anthropicApi" ? "api" : "subscription"), signedIn: () => true, book: () => undefined };
  const seat = (id: string) => ({ instanceId: id, model: `${id}-m`, engine: id });

  it("refuses a pay-per-token seat under subscriptions-only and names it, and allows it when metered use is on", () => {
    expect(crewBillingRefusals(engines, "subscriptions-only", [seat("claude")])).toEqual([]);
    const refused = crewBillingRefusals(engines, "subscriptions-only", [seat("claude"), seat("anthropicApi")]);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatch(/anthropicApi.*pay-per-token/);
    expect(crewBillingRefusals(engines, "allow-metered", [seat("anthropicApi")])).toEqual([]);
    expect(crewBillingRefusals(engines, "subscriptions-only", [{ instanceId: "unknownEngine", model: "m", engine: "unknownEngine" }])).toEqual([]);
  });

  it("does not start a crew that would bill per token", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-crew-bill-"));
    roots.push(dir);
    let started = 0;
    const runner = { start: async () => { started++; return "j1"; } } as unknown as Parameters<typeof createKerrCrewRoutes>[2] extends (() => infer R) | undefined ? R : never;
    const routes = createKerrCrewRoutes(dir, () => ["a"], () => runner, () => engines);
    let status = 0; let out: Record<string, unknown> = {};
    const job = { repo: "/r", title: "T", request: "Do it", lead: "a", reviewLevel: "split-and-final", crew: [{ id: "a", name: "A", model: "anthropicApi-m", engine: "anthropicApi" }] };
    await routes({ req: {}, res: {}, url: new URL("http://x/api/kerr/jobs"), path: "/api/kerr/jobs", method: "POST", auth: { kind: "loopback", scopes: ["admin"] },
      json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; }, readBody: async () => job } as unknown as RouteContext);
    expect(status).toBe(409);
    expect(out.error).toMatch(/pay-per-token/);
    expect(started).toBe(0);
  });
});
