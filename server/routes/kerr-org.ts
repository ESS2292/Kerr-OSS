// Kerr's org chart and engine import over HTTP. Admin scope only.
// Bots are read from bots.json read-only (Kerr's org file holds only what MausBot's store does not model).
// Engine import copies files server side; CLI settings come back as `pendingCli` for the client to apply through the
// existing PATCH /api/instances/:id, so the registry refresh and busy guards that route already has are reused.
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DATA_DIR, loadConfig, persistableInstanceConfigs } from "../config.ts";
import { importEnginesFromOpenMausBot, lastImportReport } from "../kerr/engine-import.ts";
import { readMigrationCandidate, scanMigrationSources } from "../kerr/migration.ts";
import { applyOrgPatch, readOrg, writeOrg, type OrgBot, type OrgPatch } from "../kerr/org.ts";
import { patchSettings, readSettings } from "../kerr/settings.ts";
import { logApproval, readApprovals } from "../kerr/approval-log.ts";
import { readChain, recordChain } from "../kerr/chain-log.ts";
import { PASS, type RouteHandler } from "./pass.ts";

export type KerrOrgDeps = {
  dataDir: string;
  ombDir: string;
  bots: () => OrgBot[];
  instanceCli: (id: string) => string | undefined;
  knownInstance: (id: string) => boolean;
  homeDir?: string;
};

const botsFileCache = new Map<string, { mtimeMs: number; size: number; value: OrgBot[] }>();

export function readBotsFile(dataDir: string): OrgBot[] {
  const path = join(dataDir, "bots.json");
  try {
    const st = statSync(path);
    const hit = botsFileCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      return hit.value.map((b) => ({ ...b }));
    }
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    const value: OrgBot[] = raw.flatMap((b: { id?: unknown; section?: unknown; chiefOfStaff?: unknown; hidden?: unknown }) =>
      typeof b?.id === "string" && b.hidden !== true
        ? [{ id: b.id, section: typeof b.section === "string" ? b.section : "", chiefOfStaff: b.chiefOfStaff === true }]
        : []);
    botsFileCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, value });
    return value.map((b) => ({ ...b }));
  } catch {
    botsFileCache.delete(path);
    return [];
  }
}

export function createKerrOrgRoutes(deps: KerrOrgDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/kerr/org" && path !== "/api/kerr/import-engines" && path !== "/api/kerr/migration" && path !== "/api/kerr/settings" && path !== "/api/kerr/approvals" && path !== "/api/kerr/chain") return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "The org chart requires the admin scope" });

    if (path === "/api/kerr/chain") {
      if (method === "GET") return json(res, 200, { chain: readChain(deps.dataDir) });
      if (method !== "POST") return PASS;
      const out = recordChain(deps.dataDir, await readBody(req), deps.bots());
      return out.ok ? json(res, 200, { entry: out.entry, duplicate: out.duplicate }) : json(res, 400, { error: out.error });
    }
    if (path === "/api/kerr/approvals") {
      if (method === "GET") return json(res, 200, { approvals: readApprovals(deps.dataDir) });
      if (method !== "POST") return PASS;
      const out = logApproval(deps.dataDir, await readBody(req));
      return out.ok ? json(res, 200, { entry: out.entry }) : json(res, 400, { error: out.error });
    }

    if (path === "/api/kerr/migration") {
      const home = deps.homeDir ?? homedir();
      if (method === "GET") return json(res, 200, { candidates: scanMigrationSources(home).map(({ content: _content, ...c }) => c) });
      if (method !== "POST") return PASS;
      const body = (await readBody(req)) as { ids?: unknown } | null;
      const ids = Array.isArray(body?.ids) ? body.ids.filter((id): id is string => typeof id === "string") : [];
      const candidates = ids.map((id) => readMigrationCandidate(home, id)).filter((c): c is NonNullable<typeof c> => c !== null);
      return json(res, 200, { candidates });
    }

    if (path === "/api/kerr/settings") {
      if (method === "GET") return json(res, 200, { settings: readSettings(deps.dataDir) });
      if (method !== "PATCH") return PASS;
      const result = patchSettings(deps.dataDir, await readBody(req));
      return result.ok ? json(res, 200, { settings: result.settings }) : json(res, 400, { error: result.error });
    }

    if (path === "/api/kerr/org") {
      if (method === "GET") return json(res, 200, { org: readOrg(deps.dataDir) });
      if (method !== "PATCH") return PASS;
      const body = await readBody(req);
      if (!body || typeof body !== "object" || Array.isArray(body)) return json(res, 400, { error: "body must be a JSON object" });
      const result = applyOrgPatch(readOrg(deps.dataDir), body as OrgPatch, deps.bots());
      if (!result.ok) return json(res, 400, { error: result.error });
      writeOrg(deps.dataDir, result.state);
      return json(res, 200, { org: result.state });
    }

    if (method === "GET") return json(res, 200, { report: lastImportReport(deps.dataDir) });
    if (method !== "POST") return PASS;
    const pendingCli: Record<string, string> = {};
    const report = await importEnginesFromOpenMausBot({
      ombDir: deps.ombDir,
      kerrDir: deps.dataDir,
      currentCli: deps.instanceCli,
      setCli: (id, cli) => {
        if (!deps.knownInstance(id)) return false;
        pendingCli[id] = cli;
        return true;
      },
    });
    return json(res, 200, { report, pendingCli });
  };
}

function cliOf(id: string): string | undefined {
  const cli = (loadConfig().instances?.[id]?.config as { cli?: unknown } | undefined)?.cli;
  return typeof cli === "string" && cli.trim() ? cli : undefined;
}

export const kerrOrgRoutes: RouteHandler = (ctx) => createKerrOrgRoutes({
  dataDir: DATA_DIR,
  ombDir: process.env.KERR_OMB_DIR || join(homedir(), ".openmausbot"),
  bots: () => readBotsFile(DATA_DIR),
  instanceCli: cliOf,
  knownInstance: (id) => Object.hasOwn(persistableInstanceConfigs(loadConfig()), id),
})(ctx);
