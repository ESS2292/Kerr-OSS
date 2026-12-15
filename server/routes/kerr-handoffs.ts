// Handoff packets, versioned intent decisions, and tool-selection preview/overrides over HTTP. Admin scope only.
//   GET  /api/kerr/handoffs                   { packets }  newest first, each with diff (including source diff) and sourceRevisions
//   POST /api/kerr/handoffs                   { from, to, thread?, scope, constraints?, pinned?, cancellations?, affectedWork?, source? }
//   POST /api/kerr/handoffs/:id/ack
//   POST /api/kerr/handoffs/:id/return        { note }
//   GET  /api/kerr/decisions?threadId=...     { threadId, records, active, cancelledTargets }
//   POST /api/kerr/decisions                  { threadId, kind, text, target? } | { threadId, action: "sync", messages } | { threadId, action: "check-cancelled", actionText }
//   POST /api/kerr/decisions/:id/retire       { threadId, supersededBy? }
//   POST /api/kerr/tools/preview              { text, attachments?, selectedTask?, explicitTools?, userOverrides?, available?, route?, threadId? }
//   GET  /api/kerr/tools/overrides?threadId=  { threadId, overrides }
//   POST /api/kerr/tools/overrides            { threadId, overrides }
import { DATA_DIR } from "../config.ts";
import { deliverPacket, diffPackets, previousPacket, readPackets, settlePacket, sourceRevisions } from "../kerr/handoff-packets.ts";
import {
  buildWorkerIntentContext,
  checkCancelledAction,
  readThreadToolOverrides,
  recordExplicitDecision,
  retireThreadDecision,
  setThreadToolOverrides,
  syncThreadDecisions,
  type IntentMessageLike,
  type IntentRecordKind,
} from "../kerr/intent-ledger.ts";
import { selectTurnTools, type ToolCategory, type TurnAttachmentEvidence } from "../kerr/local-model-fit.ts";
import { TOOL_CATEGORIES } from "../../shared/tool-selection.ts";
import { readBotsFile } from "./kerr-org.ts";
import { PASS, type RouteHandler } from "./pass.ts";

function parseToolCategories(raw: unknown): ToolCategory[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const set = new Set<string>(TOOL_CATEGORIES);
  const out = raw.filter((item): item is ToolCategory => typeof item === "string" && set.has(item));
  return out.length ? out : undefined;
}

function parseAttachments(raw: unknown): TurnAttachmentEvidence[] {
  if (!Array.isArray(raw)) return [];
  const out: TurnAttachmentEvidence[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    out.push({
      ...(typeof o.name === "string" ? { name: o.name } : {}),
      ...(typeof o.path === "string" ? { path: o.path } : {}),
      ...(typeof o.mime === "string" ? { mime: o.mime } : {}),
      ...(typeof o.kind === "string" ? { kind: o.kind } : {}),
    });
  }
  return out;
}

function parseOverrides(raw: unknown): Partial<Record<ToolCategory, boolean>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: Partial<Record<ToolCategory, boolean>> = {};
  for (const cat of TOOL_CATEGORIES) {
    if (typeof obj[cat] === "boolean") out[cat] = obj[cat] as boolean;
  }
  return out;
}

export function createKerrHandoffRoutes(dataDir: string, agents: () => string[]): RouteHandler {
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    const isHandoffs = path === "/api/kerr/handoffs" || path.startsWith("/api/kerr/handoffs/");
    const isDecisions = path === "/api/kerr/decisions" || path.startsWith("/api/kerr/decisions/");
    const isTools = path === "/api/kerr/tools/preview" || path === "/api/kerr/tools/overrides";
    if (!isHandoffs && !isDecisions && !isTools) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Handoff, decision, and tool routes require the admin scope" });

    // 1. Versioned owner decisions outside rolling summaries (Proposal 09)
    if (isDecisions) {
      if (path === "/api/kerr/decisions") {
        if (method === "GET") {
          const threadId = (url.searchParams.get("threadId") ?? "").trim();
          if (!threadId) return json(res, 400, { error: "threadId is required" });
          const ctx = buildWorkerIntentContext(dataDir, threadId);
          return json(res, 200, { threadId, ...ctx });
        }
        if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
        const raw = await readBody(req, 65_536);
        const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
        const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
        if (!threadId) return json(res, 400, { error: "threadId is required" });
        const action = typeof body.action === "string" ? body.action : "record";
        if (action === "sync") {
          const messages: IntentMessageLike[] = Array.isArray(body.messages)
            ? body.messages.flatMap((item) => {
              if (!item || typeof item !== "object" || Array.isArray(item)) return [];
              const m = item as Record<string, unknown>;
              if (typeof m.text !== "string") return [];
              const role = m.role === "user" ? "user" as const : m.role === "agent" ? "agent" as const : "assistant" as const;
              return [{
                ...(typeof m.id === "string" ? { id: m.id } : {}),
                role,
                text: m.text,
                ...(typeof m.at === "number" ? { at: m.at } : {}),
              }];
            })
            : [];
          const records = syncThreadDecisions(dataDir, threadId, messages);
          const ctx = buildWorkerIntentContext(dataDir, threadId);
          return json(res, 200, { threadId, records, active: ctx.active, cancelledTargets: ctx.cancelledTargets, promptBlock: ctx.promptBlock });
        }
        if (action === "check-cancelled") {
          const actionText = typeof body.actionText === "string" ? body.actionText.trim() : "";
          if (!actionText) return json(res, 400, { error: "actionText is required" });
          return json(res, 200, checkCancelledAction(dataDir, threadId, actionText));
        }
        const kind = body.kind as IntentRecordKind;
        const text = typeof body.text === "string" ? body.text : "";
        const target = typeof body.target === "string" ? body.target : undefined;
        const sourceMessageId = typeof body.sourceMessageId === "string" ? body.sourceMessageId : undefined;
        const out = recordExplicitDecision(dataDir, threadId, { kind, text, target, sourceMessageId });
        if (!out.ok) return json(res, 400, { error: out.error });
        return json(res, 201, { record: out.record, records: out.records });
      }
      const match = path.match(/^\/api\/kerr\/decisions\/([^/]+)\/retire$/);
      if (match && method === "POST") {
        let decisionId: string;
        try { decisionId = decodeURIComponent(match[1]!); } catch { return json(res, 400, { error: "Invalid decision id." }); }
        const raw = await readBody(req, 16_384);
        const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
        const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
        if (!threadId) return json(res, 400, { error: "threadId is required" });
        const retired = retireThreadDecision(dataDir, threadId, decisionId, typeof body.supersededBy === "string" ? body.supersededBy : undefined);
        return retired ? json(res, 200, { record: retired }) : json(res, 404, { error: "Decision not found or already retired" });
      }
      return PASS;
    }

    // 2. Evidence-based tool selection preview & per-thread user overrides (Proposal 13)
    if (isTools) {
      if (path === "/api/kerr/tools/overrides") {
        if (method === "GET") {
          const threadId = (url.searchParams.get("threadId") ?? "").trim();
          if (!threadId) return json(res, 400, { error: "threadId is required" });
          return json(res, 200, { threadId, overrides: readThreadToolOverrides(dataDir, threadId) });
        }
        if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
        const raw = await readBody(req, 16_384);
        const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
        const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
        if (!threadId) return json(res, 400, { error: "threadId is required" });
        const overrides = setThreadToolOverrides(dataDir, threadId, (body.overrides && typeof body.overrides === "object" && !Array.isArray(body.overrides)) ? body.overrides as Record<string, unknown> : {});
        return json(res, 200, { threadId, overrides });
      }
      if (method !== "POST") return json(res, 405, { error: "Use POST." });
      const raw = await readBody(req, 32_768);
      const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const route = body.route === "subscription" ? "subscription" : "local";
      const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
      const savedOverrides = threadId ? readThreadToolOverrides(dataDir, threadId) : {};
      const mergedOverrides = { ...savedOverrides, ...parseOverrides(body.userOverrides) };
      const plan = selectTurnTools({
        text: typeof body.text === "string" ? body.text : "",
        attachments: parseAttachments(body.attachments),
        selectedTask: typeof body.selectedTask === "string" ? body.selectedTask : undefined,
        explicitTools: parseToolCategories(body.explicitTools),
        userOverrides: mergedOverrides,
        available: parseToolCategories(body.available),
      });
      return json(res, 200, { route, ...plan });
    }

    // 3. Handoff packets with source-message diff & preserved revisions (Proposal 10)
    if (path === "/api/kerr/handoffs") {
      if (method === "GET") {
        const packets = readPackets(dataDir);
        return json(res, 200, {
          packets: [...packets].reverse().map((p) => ({
            ...p,
            diff: diffPackets(previousPacket(packets, p), p),
            sourceRevisions: sourceRevisions(packets, p),
          })),
        });
      }
      if (method !== "POST") return PASS;
      const out = deliverPacket(dataDir, await readBody(req), agents());
      if (!out.ok) return json(res, 400, { error: out.error });
      const all = readPackets(dataDir);
      const diff = diffPackets(previousPacket(all, out.packet), out.packet);
      return json(res, out.duplicate ? 200 : 201, {
        packet: out.packet,
        diff,
        sourceRevisions: sourceRevisions(all, out.packet),
        duplicate: out.duplicate,
      });
    }
    const [, , , , id, action] = path.split("/");
    if (method !== "POST" || !id || (action !== "ack" && action !== "return")) return PASS;
    const body = action === "return" ? (await readBody(req)) as { note?: unknown } | null : null;
    const packet = settlePacket(dataDir, id, action === "ack" ? "acknowledged" : "returned", typeof body?.note === "string" ? body.note : "");
    return packet ? json(res, 200, { packet }) : json(res, 409, { error: "That handoff is not waiting on a reply" });
  };
}

export const kerrHandoffRoutes: RouteHandler = (ctx) => createKerrHandoffRoutes(DATA_DIR, () => readBotsFile(DATA_DIR).map((b) => b.id))(ctx);
