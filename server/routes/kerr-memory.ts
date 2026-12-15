// Kerr's local akitaonrails/ai-memory HTTP routes (Tiers 1-3). Admin scope only.
// Fail-open: when ai-memory is absent or stopped, status reports running: false and hooks return empty/no-op cleanly.
import type { McpConfig } from "../host/mcp-config.ts";
import {
  ACTION_TIMEOUT_MS,
  AI_MEMORY_MCP_NAME,
  aiMemoryMcpSpec,
  callAiMemoryTool,
  detectAiMemory,
  formatBriefingNote,
  getAiMemoryStatus,
  HOOK_TIMEOUT_MS,
  invalidateAiMemoryCache,
  projectFromCwd,
  readAiMemorySettings,
  writeAiMemorySettings,
  type AiMemoryDetection,
  type AiMemorySettings,
} from "../kerr/ai-memory.ts";
import { PASS, type RouteHandler } from "./pass.ts";

export interface KerrMemoryRouteDeps {
  dataDir: () => string;
  mcpServers: () => Record<string, unknown> | undefined;
  mcpConfig: Pick<McpConfig, "add" | "setEnabled">;
  detect?: () => AiMemoryDetection;
  fetchFn?: typeof fetch;
}

/** Sync Kerr's global `ai-memory` MCP entry with the user's toggle (zero secrets; uses `ai-memory mcp-bridge`). */
export function syncAiMemoryMcpMount(
  deps: Pick<KerrMemoryRouteDeps, "mcpServers" | "mcpConfig" | "detect">,
  enabled: boolean,
): { mounted: boolean; error?: string } {
  const detection = (deps.detect ?? detectAiMemory)();
  const existing = deps.mcpServers()?.[AI_MEMORY_MCP_NAME];
  if (existing !== undefined) {
    const result = deps.mcpConfig.setEnabled(AI_MEMORY_MCP_NAME, enabled);
    return "body" in result ? { mounted: enabled } : { mounted: Boolean(existing), error: result.error };
  }
  if (!enabled) return { mounted: false };
  const spec = aiMemoryMcpSpec(detection, true);
  if (!spec) return { mounted: false, error: "ai-memory binary not found on this machine" };
  const result = deps.mcpConfig.add(AI_MEMORY_MCP_NAME, spec);
  return "body" in result ? { mounted: true } : { mounted: false, error: result.error };
}

/** Called once on desktop server boot: if ai-memory is installed locally and enabled (default), mount it automatically. */
export function ensureAiMemoryMcpOnBoot(deps: Pick<KerrMemoryRouteDeps, "dataDir" | "mcpServers" | "mcpConfig" | "detect">): void {
  try {
    const detection = (deps.detect ?? detectAiMemory)();
    if (!detection.installed || !detection.binaryPath) return;
    const settings = readAiMemorySettings(deps.dataDir());
    if (!settings.mcpEnabled) return;
    if (deps.mcpServers()?.[AI_MEMORY_MCP_NAME] !== undefined) return;
    syncAiMemoryMcpMount(deps, true);
  } catch { /* never fail server startup */ }
}

export function createKerrMemoryRoutes(deps: KerrMemoryRouteDeps): RouteHandler {
  const detect = deps.detect ?? detectAiMemory;
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    if (!path.startsWith("/api/kerr/memory/")) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Kerr's shared memory controls require the admin scope" });

    if (method === "GET" && path === "/api/kerr/memory/status") {
      const status = await getAiMemoryStatus({
        dataDir: deps.dataDir(),
        mcpServers: deps.mcpServers(),
        detection: detect(),
        fetchFn: deps.fetchFn,
      });
      return json(res, 200, status);
    }

    if (method === "POST" && path === "/api/kerr/memory/settings") {
      const body = (await readBody(req)) as Partial<AiMemorySettings> | null;
      const next = writeAiMemorySettings(deps.dataDir(), {
        ...(typeof body?.mcpEnabled === "boolean" ? { mcpEnabled: body.mcpEnabled } : {}),
        ...(typeof body?.autoBriefing === "boolean" ? { autoBriefing: body.autoBriefing } : {}),
        ...(typeof body?.autoHandoff === "boolean" ? { autoHandoff: body.autoHandoff } : {}),
      });
      let mountWarning: string | undefined;
      if (typeof body?.mcpEnabled === "boolean") {
        const synced = syncAiMemoryMcpMount(deps, next.mcpEnabled);
        mountWarning = synced.error;
      }
      const status = await getAiMemoryStatus({
        dataDir: deps.dataDir(),
        mcpServers: deps.mcpServers(),
        detection: detect(),
        fetchFn: deps.fetchFn,
      });
      return json(res, 200, { ...status, ...(mountWarning ? { mountWarning } : {}) });
    }

    const detection = detect();
    if (!detection.installed) return json(res, 200, { ok: false, installed: false, error: "ai-memory is not installed on this machine" });

    if (method === "GET" && path === "/api/kerr/memory/query") {
      const q = (url.searchParams.get("q") ?? "").trim();
      if (!q) return json(res, 200, { ok: true, results: [] });
      const limit = Math.min(20, Math.max(1, Number(url.searchParams.get("limit") ?? 10) || 10));
      const project = url.searchParams.get("project")?.trim() || undefined;
      const result = await callAiMemoryTool(detection, "memory_query", {
        query: q,
        limit,
        global: !project,
        ...(project ? { project } : {}),
      }, { timeoutMs: HOOK_TIMEOUT_MS + 2_500, fetchFn: deps.fetchFn });
      return json(res, 200, result);
    }

    if (method === "GET" && path === "/api/kerr/memory/page") {
      const pagePath = (url.searchParams.get("path") ?? "").trim();
      if (!pagePath) return json(res, 400, { error: "path is required" });
      const result = await callAiMemoryTool(detection, "memory_read_page", { path: pagePath, max_chars: 12_000 }, { timeoutMs: HOOK_TIMEOUT_MS + 2_500, fetchFn: deps.fetchFn });
      return json(res, 200, result);
    }

    if (method === "POST" && path === "/api/kerr/memory/briefing") {
      const settings = readAiMemorySettings(deps.dataDir());
      if (!settings.autoBriefing) return json(res, 200, { ok: true, skipped: true, note: null });
      const body = (await readBody(req)) as { cwd?: string; project?: string } | null;
      const project = body?.project?.trim() || projectFromCwd(body?.cwd);
      const result = await callAiMemoryTool(detection, "memory_briefing", {
        recent_pages_limit: 5,
        recent_sessions_limit: 3,
        ...(project ? { project } : {}),
      }, { timeoutMs: HOOK_TIMEOUT_MS, fetchFn: deps.fetchFn });
      if (!result.ok) return json(res, 200, { ok: false, note: null, error: result.error });
      return json(res, 200, { ok: true, note: formatBriefingNote(result.data, result.text), raw: result.data });
    }

    if (method === "POST" && path === "/api/kerr/memory/handoff") {
      const settings = readAiMemorySettings(deps.dataDir());
      const body = (await readBody(req)) as {
        action?: "begin" | "accept";
        summary?: string;
        openQuestions?: string[];
        nextSteps?: string[];
        filesTouched?: string[];
        cwd?: string;
        handoffId?: string;
      } | null;
      const action = body?.action ?? "begin";
      if (action === "begin") {
        if (!settings.autoHandoff) return json(res, 200, { ok: true, skipped: true });
        const summary = (body?.summary ?? "").trim();
        if (!summary) return json(res, 400, { error: "summary is required" });
        const project = projectFromCwd(body?.cwd);
        const result = await callAiMemoryTool(detection, "memory_handoff_begin", {
          summary: summary.slice(0, 2_000),
          ...(Array.isArray(body?.openQuestions) && body.openQuestions.length ? { open_questions: body.openQuestions.slice(0, 10) } : {}),
          ...(Array.isArray(body?.nextSteps) && body.nextSteps.length ? { next_steps: body.nextSteps.slice(0, 10) } : {}),
          ...(Array.isArray(body?.filesTouched) && body.filesTouched.length ? { files_touched: body.filesTouched.slice(0, 25) } : {}),
          ...(body?.cwd ? { cwd: body.cwd } : {}),
          ...(project ? { project } : {}),
          shared: true,
        }, { timeoutMs: HOOK_TIMEOUT_MS, fetchFn: deps.fetchFn });
        return json(res, 200, result);
      }
      if (action === "accept") {
        const result = await callAiMemoryTool(detection, "memory_handoff_accept", {
          any_owner: true,
          ...(body?.handoffId ? { handoff_id: body.handoffId } : {}),
          ...(body?.cwd ? { cwd: body.cwd } : {}),
        }, { timeoutMs: HOOK_TIMEOUT_MS, fetchFn: deps.fetchFn });
        return json(res, 200, result);
      }
      return json(res, 400, { error: "Unknown handoff action" });
    }

    if (method === "POST" && path === "/api/kerr/memory/consolidate") {
      const body = (await readBody(req)) as { dryRun?: boolean } | null;
      const result = await callAiMemoryTool(
        detection,
        "memory_consolidate",
        body?.dryRun ? { dry_run: true } : {},
        { timeoutMs: ACTION_TIMEOUT_MS, fetchFn: deps.fetchFn },
      );
      return json(res, 200, result);
    }

    if (method === "POST" && path === "/api/kerr/memory/save") {
      const body = (await readBody(req)) as { title?: unknown; body?: unknown; mode?: unknown; tags?: unknown } | null;
      const title = typeof body?.title === "string" ? body.title.trim().slice(0, 120) : "";
      const content = typeof body?.body === "string" ? body.body.trim() : "";
      if (!content) return json(res, 400, { error: "body is required" });
      const mode = typeof body?.mode === "string" ? body.mode.trim().toLowerCase().replace(/[^a-z0-9-]/g, "") : "";
      const slug = (title || "chats-note").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "chats-note";
      const stamp = new Date().toISOString().slice(0, 10);
      const dirPrefix = ["boardroom", "premortem", "consensus", "debate", "evidence", "forecast"].includes(mode) ? "decisions" : "notes";
      const pagePath = `${dirPrefix}/kerr-${slug}-${stamp}.md`;
      const heading = title ? `# ${title}\n\n` : "";
      const fullBody = content.startsWith("# ") ? content.slice(0, 24_000) : `${heading}${content}`.slice(0, 24_000);
      const extraTags = Array.isArray(body?.tags) ? body!.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0).map((t) => t.trim().slice(0, 32)) : [];
      const tags = [...new Set(["kerr-chats", ...(mode ? [mode] : []), ...extraTags])].slice(0, 8);
      const result = await callAiMemoryTool(detection, "memory_write_page", {
        path: pagePath,
        body: fullBody,
        scope: "global",
        kind: dirPrefix === "decisions" ? "decision" : "note",
        tags,
      }, { timeoutMs: HOOK_TIMEOUT_MS + 3_000, fetchFn: deps.fetchFn });
      if (result.ok) invalidateAiMemoryCache();
      return json(res, 200, { ...result, path: pagePath });
    }

    if (method === "POST" && path === "/api/kerr/memory/lint") {
      const body = (await readBody(req)) as { dryRun?: boolean } | null;
      const result = await callAiMemoryTool(detection, "memory_lint", {
        no_llm: true,
        ...(body?.dryRun ? { dry_run: true } : {}),
      }, { timeoutMs: ACTION_TIMEOUT_MS, fetchFn: deps.fetchFn });
      return json(res, 200, result);
    }

    return PASS;
  };
}
