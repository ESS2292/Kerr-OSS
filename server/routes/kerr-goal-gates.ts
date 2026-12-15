import { DEFAULT_GATE_RETRIES, DEFAULT_GATE_TIMEOUT_MS, type GoalGateSpec } from "../../shared/goal-gates.ts";
import { snapshotFrozenPaths, type GoalGateStore } from "../host/goal-gates.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const KERR_GOAL_GATES_PATH = "/api/kerr/goal-gates";

export interface KerrGoalGateDeps {
  store: GoalGateStore;
  now?(): number;
}

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() && value.length <= max ? value.trim() : null;
}

function paths(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const result = value.filter((path): path is string => typeof path === "string" && path.trim().length > 0 && path.length <= 500)
    .map((path) => path.trim());
  return result.length === value.length ? result : null;
}

/** Registers gate commands and freezes their inputs now, before the goal starts. */
export function createKerrGoalGateRoutes(deps: KerrGoalGateDeps): RouteHandler {
  return async ({ path, method, json, res, readBody, req, url }) => {
    if (path !== KERR_GOAL_GATES_PATH) return PASS;
    if (method === "GET") {
      const threadId = url.searchParams.get("threadId")?.trim();
      if (!threadId) return json(res, 400, { error: "threadId is required" });
      const record = deps.store.get(threadId);
      return json(res, 200, { specs: record?.specs ?? [], runs: record?.runs ?? [] });
    }
    if (method !== "POST") return json(res, 405, { error: "Use POST." });
    let raw: unknown;
    try { raw = await readBody(req, 16_384); } catch { return json(res, 400, { error: "Send a gate command." }); }
    const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const threadId = text(body.threadId, 200);
    const command = text(body.command, 2_000);
    const cwd = text(body.cwd, 2_000);
    const freezePaths = paths(body.freezePaths ?? []);
    if (!threadId || !command || !cwd || !freezePaths) return json(res, 400, { error: "Send threadId, command, cwd and freezePaths." });
    const now = deps.now?.() ?? Date.now();
    const spec: GoalGateSpec = {
      id: "gate-1",
      command,
      cwd,
      timeoutMs: typeof body.timeoutMs === "number" && body.timeoutMs > 0 ? Math.min(body.timeoutMs, 30 * 60_000) : DEFAULT_GATE_TIMEOUT_MS,
      retries: typeof body.retries === "number" && body.retries >= 0 ? Math.min(Math.floor(body.retries), 10) : DEFAULT_GATE_RETRIES,
      freezePaths,
      createdAt: now,
    };
    let manifest;
    try {
      manifest = snapshotFrozenPaths(cwd, freezePaths, now);
    } catch (error) {
      return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    deps.store.saveSpecs(threadId, [spec]);
    deps.store.saveManifests(threadId, { [spec.id]: manifest });
    return json(res, 200, { ok: true });
  };
}