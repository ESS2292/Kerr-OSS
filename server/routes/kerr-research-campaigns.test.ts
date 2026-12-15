import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteContext } from "./table.ts";
import { createKerrResearchCampaignRoutes } from "./kerr-research-campaigns.ts";

const auth = { kind: "loopback", scopes: ["admin", "client"] } as RequestAuth;
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function request(body: unknown, method = "POST") {
  const sent: { status?: number; body?: any } = {};
  const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false });
  const context = {
    req: {} as RouteContext["req"], res: res as unknown as RouteContext["res"],
    url: new URL("http://x/api/kerr/research-campaigns"), path: "/api/kerr/research-campaigns", method, auth,
    json: ((_res: unknown, status: number, value: unknown) => { sent.status = status; sent.body = value; res.writableEnded = true; res.writableFinished = true; }) as unknown as RouteContext["json"],
    readBody: (async () => body) as unknown as RouteContext["readBody"],
  } as RouteContext;
  return { context, sent };
}

describe("research campaign run action", () => {
  it("runs the real runner for the open question and records its sources", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-campaign-route-"));
    dirs.push(dir);
    const route = createKerrResearchCampaignRoutes(dir, {
      runCycle: async ({ question }) => ({
        addQuestions: [],
        sources: [{ url: "https://example.com/a", title: "A" }],
        findings: [`Answer to ${question}`],
      }),
    });
    const created = request({ action: "create", question: "Compare sync engines" });
    await route(created.context);
    const id = created.sent.body.campaign.id;
    const run = request({ action: "run", id });
    await route(run.context);
    expect(run.sent.status).toBe(200);
    expect(run.sent.body.campaign.tree).toEqual([{ id: "q1", question: "Compare sync engines", status: "resolved" }]);
    expect(run.sent.body.campaign.findings).toEqual([{ text: "Answer to Compare sync engines", sourceIds: ["W1"] }]);
    expect(run.sent.body.campaign.cycles).toBe(1);
    expect(run.sent.body.campaign.status).toBe("done");
  });

  it("runs user-enabled auto cycles and pauses them on request", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-campaign-route-"));
    dirs.push(dir);
    let now = 1_000_000;
    let calls = 0;
    const route = createKerrResearchCampaignRoutes(dir, {
      autoStart: false,
      now: () => now,
      runCycle: async () => {
        calls += 1;
        return { addQuestions: [`Follow-up ${calls}?`], sources: [], findings: [`finding ${calls}`] };
      },
    });
    const created = request({ action: "create", question: "Compare sync engines" });
    await route(created.context);
    const id = created.sent.body.campaign.id;

    const enabled = request({ action: "auto", id, auto: true, intervalMs: 60_000 });
    await route(enabled.context);
    expect(enabled.sent.status).toBe(200);
    expect(enabled.sent.body.campaign.auto).toBe(true);
    expect(enabled.sent.body.campaign.nextRunAt).toBe(now + 60_000);

    now += 60_000;
    await route.runDue();
    expect(calls).toBe(1);
    let current = request(undefined, "GET");
    await route(current.context);
    expect(current.sent.body.campaigns[0].cycles).toBe(1);
    expect(current.sent.body.campaigns[0].nextRunAt).toBe(now + 60_000);

    const paused = request({ action: "auto", id, auto: false });
    await route(paused.context);
    expect(paused.sent.body.campaign.auto).toBe(false);
    expect(paused.sent.body.campaign.nextRunAt).toBeNull();
    now += 10 * 60_000;
    await route.runDue();
    expect(calls).toBe(1);
  });

  it("stops unattended cycles at maxCycles", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-campaign-route-"));
    dirs.push(dir);
    let now = 2_000_000;
    let calls = 0;
    const route = createKerrResearchCampaignRoutes(dir, {
      autoStart: false,
      now: () => now,
      runCycle: async () => {
        calls += 1;
        return { addQuestions: [`Follow-up ${calls}?`], sources: [], findings: [`finding ${calls}`] };
      },
    });
    const created = request({ action: "create", question: "Bounded research", maxCycles: 2 });
    await route(created.context);
    const id = created.sent.body.campaign.id;
    const enabled = request({ action: "auto", id, auto: true, intervalMs: 1_000 });
    await route(enabled.context);

    now += 1_000;
    await route.runDue();
    now += 1_000;
    await route.runDue();
    expect(calls).toBe(2);
    const current = request(undefined, "GET");
    await route(current.context);
    expect(current.sent.body.campaigns[0].cycles).toBe(2);
    expect(current.sent.body.campaigns[0].status).toBe("stalled");

    now += 60_000;
    await route.runDue();
    expect(calls).toBe(2);
  });

  it("passes other paths", async () => {
    const sent: { status?: number; body?: any } = {};
    const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false });
    const context = {
      req: {} as RouteContext["req"], res: res as unknown as RouteContext["res"],
      url: new URL("http://x/api/other"), path: "/api/other", method: "GET", auth,
      json: (() => undefined) as unknown as RouteContext["json"],
      readBody: (async () => ({})) as unknown as RouteContext["readBody"],
    } as RouteContext;
    expect(await createKerrResearchCampaignRoutes(mkdtempSync(join(tmpdir(), "kerr-campaign-route-")))(context)).toBe(PASS);
    expect(sent.status).toBeUndefined();
  });
});
