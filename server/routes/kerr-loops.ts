import { parseLoopCommand, type SessionLoops } from "../host/session-loops.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const KERR_LOOPS_PATH = "/api/kerr/loops";

export interface KerrLoopDeps {
  loops: SessionLoops;
  /** The bot/thread must belong to this caller's conversation. */
  owns(botId: string, threadId: string): boolean;
}

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() && value.length <= max ? value.trim() : null;
}

/** Session-scoped recurring loops. A loop belongs to one bot conversation and never to a schedule. */
export function createKerrLoopRoutes(deps: KerrLoopDeps): RouteHandler {
  return async ({ path, method, json, res, readBody, req, url }) => {
    if (path !== KERR_LOOPS_PATH) return PASS;
    if (method === "GET") {
      const threadId = url.searchParams.get("threadId")?.trim();
      if (!threadId) return json(res, 400, { error: "threadId is required" });
      return json(res, 200, { loop: deps.loops.get(threadId) });
    }
    if (method !== "POST") return json(res, 405, { error: "Use POST." });
    let raw: unknown;
    try { raw = await readBody(req, 8_192); } catch { return json(res, 400, { error: "Send a loop." }); }
    const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const action = typeof body.action === "string" ? body.action : "";
    if (action === "pause" || action === "resume" || action === "stop") {
      const threadId = text(body.threadId, 200);
      if (!threadId) return json(res, 400, { error: "threadId is required" });
      if (action === "stop") return json(res, 200, { stopped: deps.loops.stop(threadId) });
      const loop = action === "pause" ? deps.loops.pause(threadId) : deps.loops.resume(threadId);
      return json(res, loop ? 200 : 404, loop ? { loop } : { error: "no loop for this conversation" });
    }
    const botId = text(body.botId, 200);
    const threadId = text(body.threadId, 200);
    const commandText = text(body.command, 2_000);
    if (!botId || !threadId || !commandText) return json(res, 400, { error: "Send botId, threadId and command." });
    if (!deps.owns(botId, threadId)) return json(res, 404, { error: "no such conversation" });
    const command = parseLoopCommand(commandText);
    if (!command) return json(res, 400, { error: "Give a loop prompt, with an optional interval like 5m." });
    return json(res, 200, { loop: deps.loops.create({ botId, threadId, command }) });
  };
}