// HTTP routes for the server-backed Agent Manager follow-up queue. Admin scope only.
import type { QueueTrigger } from "../../shared/manager-queue.ts";
import type { ManagerQueueStore } from "../kerr/manager-queue.ts";
import { PASS, type RouteHandler } from "./pass.ts";

export const KERR_MANAGER_QUEUE_PATH = "/api/kerr/manager-queue";

const TASK_ID = /^[A-Za-z0-9_.:-]{1,160}$/;

function cleanString(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max ? value.trim() : null;
}

export function createKerrManagerQueueRoutes(deps: {
  store: ManagerQueueStore;
  triggerDispatch?: () => Promise<unknown> | void;
}): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== KERR_MANAGER_QUEUE_PATH && !path.startsWith(`${KERR_MANAGER_QUEUE_PATH}/`)) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Manager queue requires the admin scope" });

    if (path === KERR_MANAGER_QUEUE_PATH) {
      if (method === "GET") {
        res.setHeader("cache-control", "no-store");
        return json(res, 200, deps.store.list());
      }
      if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
      let raw: unknown;
      try { raw = await readBody(req, 65_536); } catch { return json(res, 400, { error: "Send a queued task payload." }); }
      const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const threadId = cleanString(body.threadId, 160);
      const profileId = cleanString(body.profileId, 160);
      const afterThreadId = cleanString(body.afterThreadId, 160);
      const afterAttemptId = cleanString(body.afterAttemptId, 160) ?? undefined;
      const prompt = typeof body.prompt === "string" && body.prompt.trim() && body.prompt.length <= 24_000 ? body.prompt : null;
      if (!threadId || !profileId || !afterThreadId || !prompt) {
        return json(res, 400, { error: "threadId, profileId, afterThreadId, and prompt are required." });
      }
      if (body.trigger !== undefined && body.trigger !== "after-success" && body.trigger !== "after-any") {
        return json(res, 400, { error: "trigger must be after-success or after-any." });
      }
      const trigger: QueueTrigger = body.trigger === "after-any" ? "after-any" : "after-success";
      const id = cleanString(body.id, 160) ?? undefined;
      const sendId = cleanString(body.sendId, 80) ?? undefined;
      const operationId = cleanString(body.operationId, 160) ?? undefined;
      const at = typeof body.at === "number" && Number.isFinite(body.at) ? body.at : undefined;
      const afterBaselineAt = typeof body.afterBaselineAt === "number" && Number.isFinite(body.afterBaselineAt)
        ? body.afterBaselineAt
        : undefined;
      const task = deps.store.enqueue({ id, threadId, profileId, afterThreadId, afterAttemptId, prompt, trigger, operationId, sendId, at, afterBaselineAt });
      void deps.triggerDispatch?.();
      return json(res, 200, { ok: true, task });
    }

    if (path === `${KERR_MANAGER_QUEUE_PATH}/reconcile` && method === "POST") {
      const pass = await deps.triggerDispatch?.();
      return json(res, 200, { ok: true, pass: pass ?? null, ...deps.store.list() });
    }

    const rest = path.slice(KERR_MANAGER_QUEUE_PATH.length + 1);
    const parts = rest.split("/");
    let id: string;
    try {
      id = decodeURIComponent(parts[0] ?? "");
    } catch {
      return json(res, 400, { error: "Invalid queued task id." });
    }
    const action = parts[1] ?? "";
    if (!TASK_ID.test(id) || parts.length > 2) return json(res, 400, { error: "Invalid queued task id." });

    if (!action && method === "DELETE") {
      const result = deps.store.cancel(id);
      return result.ok ? json(res, 200, result) : json(res, 404, { error: result.error });
    }
    if (method !== "POST") return json(res, 405, { error: "Use POST or DELETE." });

    if (action === "claim") {
      const result = deps.store.claim(id);
      if (result.ok) return json(res, 200, result);
      const status = result.code === "not_found" ? 404 : 409;
      return json(res, status, result);
    }

    let raw: unknown = {};
    try { raw = await readBody(req, 16_384); } catch { raw = {}; }
    const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};

    if (action === "ack") {
      const receiptId = cleanString(body.receiptId, 200) ?? "";
      const claimToken = cleanString(body.claimToken, 120) ?? undefined;
      const result = deps.store.acknowledge(id, receiptId, undefined, claimToken);
      return result.ok ? json(res, 200, result) : json(res, result.code === "stale_claim" ? 409 : 404, { error: result.error, code: result.code });
    }
    if (action === "fail") {
      const errorMessage = typeof body.error === "string" ? body.error : "Dispatch failed.";
      const claimToken = cleanString(body.claimToken, 120) ?? undefined;
      const result = deps.store.recordFailure(id, errorMessage, { pause: body.pause === true, unresolved: body.unresolved === true, claimToken });
      return result.ok ? json(res, 200, result) : json(res, result.code === "stale_claim" ? 409 : 404, { error: result.error, code: result.code });
    }
    if (action === "pause") {
      const reason = typeof body.reason === "string" ? body.reason : "Prerequisite paused.";
      const result = deps.store.setPaused(id, reason);
      return result.ok ? json(res, 200, result) : json(res, 404, { error: result.error });
    }
    if (action === "recall") {
      const result = deps.store.recallIfUnclaimed(id);
      if (result.ok) return json(res, 200, result);
      return json(res, result.code === "not_found" ? 404 : 409, result);
    }

    return PASS;
  };
}
