//   POST /api/prompt-optimize {botId, threadId, draft, context?} -> {optimized, changed}
// The rewrite goes back to the composer for review. Nothing is sent, stored, or attached to the conversation.
import type { RequestAuth } from "../request-auth.ts";
import { buildOptimizerPrompt, normalizeOptimizerReply, optimizerRewriteIsSafe, OPTIMIZER_DRAFT_CHARS, OPTIMIZER_TIMEOUT_MS } from "../prompt-optimizer.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const PROMPT_OPTIMIZER_PATH = "/api/prompt-optimize";

export interface PromptOptimizerDeps {
  owns(botId: string, threadId: string): boolean;
  sees(auth: RequestAuth, threadId: string): boolean;
  mayChat(auth: RequestAuth, botId: string): boolean;
  writer(botId: string): { generateText(prompt: string, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<string> } | null;
}

function string(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length <= max ? value : null;
}

function text(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((part): part is string => typeof part === "string").slice(-6).map((part) => part.slice(0, 600));
}

export function createPromptOptimizerRoutes(deps: PromptOptimizerDeps): RouteHandler {
  const running = new Map<string, AbortController>();
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== PROMPT_OPTIMIZER_PATH) return PASS;
    if (method !== "POST") return json(res, 405, { error: "Use POST." });
    let raw: unknown;
    try { raw = await readBody(req, 32_768); } catch { return json(res, 400, { error: "Send a draft to optimize." }); }
    const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const botId = string(body.botId, 200);
    const threadId = string(body.threadId, 200);
    const draft = string(body.draft, OPTIMIZER_DRAFT_CHARS);
    if (!botId || !threadId || draft === null) return json(res, 400, { error: "Send botId, threadId and draft." });
    if (!deps.owns(botId, threadId) || !deps.sees(auth, threadId) || !deps.mayChat(auth, botId)) {
      return json(res, 404, { error: "No such conversation." });
    }
    const original = { optimized: draft, changed: false };
    if (!draft.trim()) return json(res, 200, original);
    const writer = deps.writer(botId);
    if (!writer) return json(res, 200, original);

    running.get(threadId)?.abort();
    const stop = new AbortController();
    running.set(threadId, stop);
    const gone = () => { if (!res.writableFinished) stop.abort(); };
    res.once("close", gone);
    const context = text(body.context);
    try {
      const built = buildOptimizerPrompt(draft, context);
      const reply = await writer.generateText(built.prompt, {
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(OPTIMIZER_TIMEOUT_MS)]),
        timeoutMs: OPTIMIZER_TIMEOUT_MS,
      });
      if (stop.signal.aborted) return;
      const optimized = normalizeOptimizerReply(reply, draft).slice(0, OPTIMIZER_DRAFT_CHARS);
      const safe = optimizerRewriteIsSafe(draft, optimized);
      const changed = safe && optimized.trim() !== draft.trim();
      return json(res, 200, { optimized: changed ? optimized : draft, changed });
    } catch {
      return json(res, 200, original);
    } finally {
      res.off("close", gone);
      if (running.get(threadId) === stop) running.delete(threadId);
    }
  };
}