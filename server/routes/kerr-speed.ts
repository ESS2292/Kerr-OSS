import { isAbsolute } from "node:path";
import { agentSpeeds } from "../kerr/agent-speed.ts";
import { runBatchScript } from "../kerr/batch-script.ts";
import { runPostEditVerify } from "../kerr/post-edit-verify.ts";
import { buildDiagnosticsSnapshot } from "../kerr/prod-diagnostics.ts";
import type { TurnTiming } from "../perf/turn-record.ts";
import { PASS, type RouteHandler } from "./pass.ts";

export function createKerrSpeedRoutes(
  recent: () => TurnTiming[],
  now: () => number = Date.now,
  dataDir = "",
): RouteHandler {
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    if (method === "POST" && (path === "/api/kerr/verify" || path === "/api/kerr/batch-script")) {
      if (!auth.scopes.includes("admin")) return json(res, 403, { error: "This route requires the admin scope" });
      const raw = await readBody(req, 65_536).catch(() => null);
      const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const cwd = typeof body.cwd === "string" ? body.cwd.trim() : "";
      if (!cwd || !isAbsolute(cwd)) return json(res, 400, { error: "An absolute cwd is required" });
      if (path === "/api/kerr/verify") {
        const planSpec = typeof body.planSpec === "string" ? body.planSpec : undefined;
        const result = await runPostEditVerify(cwd, { planSpec });
        const jobId = typeof body.jobId === "string" ? body.jobId.trim() : undefined;
        const taskId = typeof body.taskId === "string" ? body.taskId.trim() : undefined;
        const attemptId = typeof body.attemptId === "string" ? body.attemptId.trim() : undefined;
        const turnId = typeof body.turnId === "string" ? body.turnId.trim() : null;
        const planDigest = typeof body.planDigest === "string" ? body.planDigest.trim() : null;
        const outputVersion = typeof body.outputVersion === "string" ? body.outputVersion.trim() : null;
        const checkId = typeof body.checkId === "string" && body.checkId.trim() ? body.checkId.trim() : (result.command || "post-edit-verify");
        const boundOutputDigest = outputVersion || result.outputDigest || null;
        const hostCheck = {
          checkId,
          label: result.command || checkId,
          jobId: jobId ?? "",
          taskId: taskId ?? "verify",
          attemptId: attemptId ?? "",
          turnId,
          planDigest,
          outputDigest: boundOutputDigest,
          environment: result.environment,
          checkedAt: result.checkedAt ?? now(),
          status: result.status,
          exitCode: result.exitCode ?? null,
          logRef: result.logRef ?? null,
          issuedBy: "host" as const,
        };
        return json(res, 200, {
          ...result,
          checkId,
          ...(jobId ? { jobId } : {}),
          ...(taskId ? { taskId } : {}),
          ...(attemptId ? { attemptId } : {}),
          turnId,
          planDigest,
          outputDigest: boundOutputDigest,
          issuedBy: "host",
          checks: [hostCheck],
        });
      }
      const code = typeof body.code === "string" ? body.code : "";
      if (!code.trim()) return json(res, 400, { error: "code is required" });
      const result = runBatchScript(cwd, code);
      return json(res, result.ok ? 200 : 400, result);
    }

    if (method === "GET" && path === "/api/kerr/diagnostics") {
      if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Diagnostics require the admin scope" });
      res.setHeader("cache-control", "no-store");
      return json(res, 200, buildDiagnosticsSnapshot({ dataDir, recentTimings: recent(), now: now() }) as unknown as Record<string, unknown>);
    }

    if (method !== "GET" || (path !== "/api/kerr/speed" && path !== "/api/kerr/speed/thread")) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Agent speeds require the admin scope" });
    if (path === "/api/kerr/speed/thread") {
      const threadId = url.searchParams.get("thread") ?? "";
      if (!threadId) return json(res, 400, { error: "thread is required" });
      const turns = recent()
        .filter((t) => t.threadId === threadId)
        .slice(-20)
        .map((t) => ({
          turnId: t.turnId,
          startedAt: t.startedAt,
          endedAt: t.endedAt,
          engine: t.engine,
          ok: t.ok,
          ttftMs: t.ms.ttft ?? null,
          totalMs: t.ms.total,
          queueMs: t.ms.queue ?? null,
          setupMs: t.setup?.total ?? null,
        }));
      return json(res, 200, { threadId, turns });
    }
    return json(res, 200, { speeds: agentSpeeds(recent(), now()) });
  };
}
