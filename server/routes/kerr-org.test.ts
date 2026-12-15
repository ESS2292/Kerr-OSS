import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createKerrOrgRoutes, readBotsFile } from "./kerr-org.ts";
import { PASS, type RouteContext } from "./table.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function setup() {
  const root = mkdtempSync(join(tmpdir(), "kerr-org-route-"));
  roots.push(root);
  const dataDir = join(root, "kerr");
  const ombDir = join(root, "omb");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "bots.json"), JSON.stringify([
    { id: "a", section: "Engineering" }, { id: "b", section: "Engineering" }, { id: "cos", chiefOfStaff: true }, { id: "h", hidden: true },
  ]));
  const routes = createKerrOrgRoutes({ dataDir, ombDir, bots: () => readBotsFile(dataDir), instanceCli: () => undefined, knownInstance: (id) => id === "qwen", homeDir: root });
  return { root, dataDir, ombDir, routes };
}

async function call(routes: ReturnType<typeof setup>["routes"], method: string, path: string, body?: unknown, admin = true) {
  let status = 0;
  let out: unknown;
  const ctx = {
    req: {}, res: {}, url: new URL(`http://x${path}`), path, method,
    auth: { kind: "loopback", scopes: admin ? ["admin"] : [] },
    json: (_res: unknown, s: number, b: unknown) => { status = s; out = b; },
    readBody: async () => body,
  } as unknown as RouteContext;
  const r = await routes(ctx);
  return { status, body: out as Record<string, unknown>, passed: r === PASS };
}

describe("kerr org routes", () => {
  it("needs admin", async () => {
    const { routes } = setup();
    expect((await call(routes, "GET", "/api/kerr/org", undefined, false)).status).toBe(403);
  });
  it("passes other paths", async () => {
    const { routes } = setup();
    expect((await call(routes, "GET", "/api/kerr/orgx")).passed).toBe(true);
  });
  it("reads bots.json without hidden bots", () => {
    const { dataDir } = setup();
    expect(readBotsFile(dataDir).map((b) => b.id)).toEqual(["a", "b", "cos"]);
  });
  it("starts empty, refuses loops, persists valid patches", async () => {
    const { routes, dataDir } = setup();
    expect((await call(routes, "GET", "/api/kerr/org")).body.org).toMatchObject({ heads: {}, reportsTo: {} });
    expect((await call(routes, "PATCH", "/api/kerr/org", { reportsTo: { a: "b" } })).status).toBe(200);
    const loop = await call(routes, "PATCH", "/api/kerr/org", { reportsTo: { b: "a" } });
    expect(loop).toMatchObject({ status: 400, body: { error: "That would make a reporting loop" } });
    expect(JSON.parse(readFileSync(join(dataDir, "kerr", "org.json"), "utf8")).reportsTo).toEqual({ a: "b" });
  });
  it("imports engines and returns CLI settings to apply", async () => {
    const { routes, ombDir } = setup();
    mkdirSync(ombDir, { recursive: true });
    writeFileSync(join(ombDir, "config.json"), JSON.stringify({ instances: { qwen: { config: { cli: "q" } }, mystery: { config: { cli: "m" } } } }));
    const out = await call(routes, "POST", "/api/kerr/import-engines");
    expect(out.body.pendingCli).toEqual({ qwen: "q" });
    expect((await call(routes, "GET", "/api/kerr/import-engines")).body.report).toMatchObject({ settings: ["qwen"] });
  });
  it("lists and reads migration sources without exposing config", async () => {
    const { routes, root } = setup();
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(join(root, ".claude", "CLAUDE.md"), "Use pnpm.");
    writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ apiKey: "secret" }));
    const list = await call(routes, "GET", "/api/kerr/migration");
    const candidates = list.body.candidates as { id: string; title: string; kind: string }[];
    expect(candidates.map((c) => c.title).sort()).toEqual(["CLAUDE", "settings"]);
    expect(candidates.find((c) => c.title === "settings")?.kind).toBe("config");
    const read = await call(routes, "POST", "/api/kerr/migration", { ids: candidates.map((c) => c.id) });
    expect(JSON.stringify(read.body)).not.toContain("secret");
    expect((read.body.candidates as { title: string; content?: string }[]).find((c) => c.title === "CLAUDE")?.content).toBe("Use pnpm.");
    expect((read.body.candidates as { title: string; content?: string }[]).find((c) => c.title === "settings")?.content).toBeUndefined();
  });
  it("billing defaults to subscriptions only and only takes known values", async () => {
    const { routes } = setup();
    expect((await call(routes, "GET", "/api/kerr/settings")).body.settings).toEqual({ billing: "subscriptions-only", hiddenModels: [] });
    expect((await call(routes, "PATCH", "/api/kerr/settings", { billing: "spend-freely" })).status).toBe(400);
    expect((await call(routes, "PATCH", "/api/kerr/settings", { billing: "allow-metered" })).body.settings).toEqual({ billing: "allow-metered", hiddenModels: [] });
    expect((await call(routes, "GET", "/api/kerr/settings")).body.settings).toEqual({ billing: "allow-metered", hiddenModels: [] });
  });
  it("keeps the models hidden from the Code picker", async () => {
    const { routes } = setup();
    expect((await call(routes, "PATCH", "/api/kerr/settings", { hiddenModels: ["opencode::big-pickle", "opencode::big-pickle", "claude::haiku"] })).body.settings).toEqual({ billing: "subscriptions-only", hiddenModels: ["opencode::big-pickle", "claude::haiku"] });
    expect((await call(routes, "PATCH", "/api/kerr/settings", { hiddenModels: "all" })).status).toBe(400);
    expect((await call(routes, "PATCH", "/api/kerr/settings", { hiddenModels: [] })).body.settings).toEqual({ billing: "subscriptions-only", hiddenModels: [] });
  });
  it("logs manager approvals and lists them newest first", async () => {
    const { routes } = setup();
    expect((await call(routes, "POST", "/api/kerr/approvals", { bot: "a", by: "b", class: "bogus" })).status).toBe(400);
    await call(routes, "POST", "/api/kerr/approvals", { bot: "a", thread: "t", tool: "Bash", summary: "pnpm test", class: "routine", by: "b", level: "routine" });
    await call(routes, "POST", "/api/kerr/approvals", { bot: "a", thread: "t", tool: "Bash", summary: "pnpm add zod", class: "most", by: "cos", level: "most" });
    const list = (await call(routes, "GET", "/api/kerr/approvals")).body.approvals as { summary: string }[];
    expect(list.map((e) => e.summary)).toEqual(["pnpm add zod", "pnpm test"]);
  });
});
