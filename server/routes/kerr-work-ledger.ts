import type { WorkLedgerPatch } from "../../shared/work-ledger.ts";
import type { WorkLedger } from "../host/work-ledger.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const KERR_WORK_LEDGER_PATH = "/api/kerr/work-ledger";

export interface KerrWorkLedgerDeps {
  ledger: WorkLedger;
  /** The caller may read this conversation. */
  sees(botId: string, threadId: string): boolean;
}

function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" ? value.slice(0, max) : undefined;
}

/** GET and POST a session's durable work state. Identity comes from the path/query, never a child-supplied owner. */
export function createKerrWorkLedgerRoutes(deps: KerrWorkLedgerDeps): RouteHandler {
  return async ({ path, method, json, res, readBody, req, url }) => {
    if (path !== KERR_WORK_LEDGER_PATH) return PASS;
    if (method === "GET") {
      const botId = url.searchParams.get("botId")?.trim();
      const threadId = url.searchParams.get("threadId")?.trim();
      if (!botId || !threadId) return json(res, 400, { error: "botId and threadId are required" });
      if (!deps.sees(botId, threadId)) return json(res, 404, { error: "no such conversation" });
      return json(res, 200, { record: deps.ledger.get({ botId, threadId }) });
    }
    if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
    let raw: unknown;
    try { raw = await readBody(req, 32_768); } catch { return json(res, 400, { error: "Send work state." }); }
    const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const botId = typeof body.botId === "string" ? body.botId.trim() : "";
    const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
    if (!botId || !threadId) return json(res, 400, { error: "botId and threadId are required" });
    if (!deps.sees(botId, threadId)) return json(res, 404, { error: "no such conversation" });
    const patch: WorkLedgerPatch = {
      ...(text(body.goal, 2_000) !== undefined ? { goal: text(body.goal, 2_000) } : {}),
      ...(text(body.phase, 200) !== undefined ? { phase: text(body.phase, 200) } : {}),
      ...(text(body.next, 2_000) !== undefined ? { next: text(body.next, 2_000) } : {}),
      ...(typeof body.event === "string" ? { event: text(body.event, 1_000) } : {}),
      ...(Array.isArray(body.rejected) ? { rejected: body.rejected.filter((item): item is string => typeof item === "string") } : {}),
      ...(body.artifacts && typeof body.artifacts === "object" && !Array.isArray(body.artifacts)
        ? { artifacts: Object.fromEntries(Object.entries(body.artifacts).filter((entry): entry is [string, string] => typeof entry[1] === "string")) }
        : {}),
    };
    const expected = typeof body.expectedRevision === "number" ? body.expectedRevision : undefined;
    const result = deps.ledger.update({ botId, threadId }, patch, expected);
    if (!result.ok) {
      const status = result.error === "stale" ? 409 : result.error === "storage" ? 503 : 400;
      return json(res, status, { error: result.error, message: result.message });
    }
    return json(res, 200, { ok: true, revision: result.revision, record: result.record });
  };
}