// Bridge to a locally installed akitaonrails/ai-memory daemon (~/.ai-memory).
// Security: auth tokens are read from disk strictly inside server memory and NEVER returned, logged, or stored in config.json.
// Tier 1 mounts `ai-memory mcp-bridge --no-session-id --data-dir <dir>` so agents talk to the local wiki with zero embedded secrets.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { StoredStdioMcpServer } from "../mcp-registry.ts";
import { readStore, writeStore } from "./ops.ts";

export const AI_MEMORY_MCP_NAME = "ai-memory";
const DEFAULT_BASE_URL = "http://127.0.0.1:49374";
const HOOK_TIMEOUT_MS = 2_500;
const ACTION_TIMEOUT_MS = 20_000;

export interface AiMemorySettings {
  mcpEnabled: boolean;
  autoBriefing: boolean;
  autoHandoff: boolean;
}

export const DEFAULT_AI_MEMORY_SETTINGS: AiMemorySettings = {
  mcpEnabled: true,
  autoBriefing: true,
  autoHandoff: true,
};

export interface AiMemoryDetection {
  installed: boolean;
  dataDir: string | null;
  binaryPath: string | null;
  baseUrl: string;
  mcpUrl: string;
}

export interface AiMemoryToolResult<T = unknown> {
  ok: boolean;
  data?: T;
  text?: string;
  error?: string;
}

export interface AiMemoryStatusPayload {
  installed: boolean;
  running: boolean;
  dataDir: string | null;
  baseUrl: string;
  mcpMounted: boolean;
  mcpEnabledInConfig: boolean;
  settings: AiMemorySettings;
  counts: {
    pagesLatest: number;
    pagesAll: number;
    sessions: number;
    observations: number;
  } | null;
  scope: { workspace: string; project: string } | null;
  recentPages: Array<{ path: string; title: string; updatedAt: string; kind?: string }>;
  handoffs: Array<{ id: string; fromAgent: string; summary: string; createdAt: string; state: string; openQuestions: string[]; nextSteps: string[] }>;
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Parse non-secret `bind` / `server_url` / `base_path` fields from ai-memory's config.toml. */
export function parseAiMemoryConfigToml(toml: string): { baseUrl: string } {
  const stringField = (key: string): string | null => {
    const match = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, "m").exec(toml);
    return match?.[1]?.trim() || null;
  };
  const serverUrl = stringField("server_url");
  const bind = stringField("bind");
  const basePath = (stringField("base_path") ?? "").replace(/\/+$/, "");
  let origin = DEFAULT_BASE_URL;
  if (serverUrl && /^https?:\/\//i.test(serverUrl)) {
    origin = serverUrl.replace(/\/+$/, "");
  } else if (bind) {
    const normalized = /^https?:\/\//i.test(bind) ? bind : `http://${bind}`;
    try {
      const parsed = new URL(normalized);
      const host = parsed.hostname === "0.0.0.0" || parsed.hostname === "::" ? "127.0.0.1" : parsed.hostname;
      origin = `${parsed.protocol}//${host}${parsed.port ? `:${parsed.port}` : ""}`;
    } catch {
      origin = DEFAULT_BASE_URL;
    }
  }
  const full = basePath && !origin.endsWith(basePath) ? `${origin}${basePath.startsWith("/") ? basePath : `/${basePath}`}` : origin;
  return { baseUrl: full.replace(/\/+$/, "") };
}

function candidateDataDirs(env: Record<string, string | undefined>, home: string): string[] {
  const dirs: string[] = [];
  if (env.AI_MEMORY_DATA_DIR?.trim()) dirs.push(env.AI_MEMORY_DATA_DIR.trim());
  dirs.push(join(home, ".ai-memory"));
  if (process.platform === "win32") {
    const local = env.LOCALAPPDATA?.trim() || join(home, "AppData", "Local");
    dirs.push(join(local, "ai-memory"));
  } else if (process.platform === "darwin") {
    dirs.push(join(home, "Library", "Application Support", "ai-memory"));
  } else {
    const xdg = env.XDG_DATA_HOME?.trim() || join(home, ".local", "share");
    dirs.push(join(xdg, "ai-memory"));
  }
  return [...new Set(dirs)];
}

function hasAiMemoryStore(dir: string): boolean {
  return existsSync(join(dir, "config.toml"))
    || existsSync(join(dir, "db", "memory.sqlite"))
    || existsSync(join(dir, "wiki"));
}

function findAiMemoryBinary(env: Record<string, string | undefined>, home: string): string | null {
  const exe = process.platform === "win32" ? "ai-memory.exe" : "ai-memory";
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const local = env.LOCALAPPDATA?.trim() || join(home, "AppData", "Local");
    candidates.push(join(local, "Programs", "ai-memory", exe));
  } else {
    candidates.push(join(home, ".local", "bin", exe), `/usr/local/bin/${exe}`, `/opt/homebrew/bin/${exe}`);
  }
  const pathDirs = (env.PATH ?? env.Path ?? "").split(process.platform === "win32" ? ";" : ":").filter(Boolean);
  for (const dir of pathDirs) candidates.push(join(dir, exe));
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) return candidate;
    } catch { /* ignore */ }
  }
  return null;
}

const DETECT_TTL_MS = 60_000;
const STATUS_TTL_MS = 15_000;
let cachedDefaultDetect: { at: number; value: AiMemoryDetection } | null = null;
const cachedAuth = new Map<string, { at: number; value: string | null }>();
const statusCache = new Map<string, { at: number; value: AiMemoryStatusPayload }>();
const statusInflight = new Map<string, Promise<AiMemoryStatusPayload>>();

export function invalidateAiMemoryCache(): void {
  cachedDefaultDetect = null;
  cachedAuth.clear();
  statusCache.clear();
}

export function detectAiMemory(
  env?: Record<string, string | undefined>,
  home?: string,
): AiMemoryDetection {
  const isDefault = env === undefined && home === undefined;
  if (isDefault && cachedDefaultDetect && Date.now() - cachedDefaultDetect.at < DETECT_TTL_MS) {
    return cachedDefaultDetect.value;
  }
  const actualEnv = env ?? process.env;
  const actualHome = home ?? homedir();
  const dataDir = candidateDataDirs(actualEnv, actualHome).find(hasAiMemoryStore) ?? null;
  const binaryPath = findAiMemoryBinary(actualEnv, actualHome);
  let baseUrl = DEFAULT_BASE_URL;
  if (actualEnv.AI_MEMORY_SERVER_URL?.trim()) {
    baseUrl = actualEnv.AI_MEMORY_SERVER_URL.trim().replace(/\/+$/, "");
  } else if (dataDir) {
    try {
      const toml = readFileSync(join(dataDir, "config.toml"), "utf8");
      baseUrl = parseAiMemoryConfigToml(toml).baseUrl;
    } catch { /* keep default */ }
  }
  const result: AiMemoryDetection = {
    installed: Boolean(dataDir || binaryPath),
    dataDir,
    binaryPath,
    baseUrl,
    mcpUrl: `${baseUrl}/mcp`,
  };
  if (isDefault) cachedDefaultDetect = { at: Date.now(), value: result };
  return result;
}

/** Read the local bearer token strictly in server memory; never expose in responses or logs. */
function readAuthHeader(detection: AiMemoryDetection, env?: Record<string, string | undefined>): string | null {
  const actualEnv = env ?? process.env;
  const fromEnv = actualEnv.AI_MEMORY_AUTH_TOKEN?.trim();
  if (fromEnv) return `Bearer ${fromEnv}`;
  if (!detection.dataDir) return null;
  const useCache = env === undefined;
  if (useCache) {
    const hit = cachedAuth.get(detection.dataDir);
    if (hit && Date.now() - hit.at < DETECT_TTL_MS) return hit.value;
  }
  let resolved: string | null = null;
  try {
    const token = readFileSync(join(detection.dataDir, "auth-token"), "utf8").trim();
    if (token) resolved = `Bearer ${token}`;
  } catch { /* try auth-header */ }
  if (!resolved) {
    try {
      const header = readFileSync(join(detection.dataDir, "auth-header"), "utf8").trim();
      const match = /^authorization\s*:\s*(.+)$/i.exec(header);
      if (match?.[1]?.trim()) resolved = match[1].trim();
    } catch { /* no auth file */ }
  }
  if (useCache) cachedAuth.set(detection.dataDir, { at: Date.now(), value: resolved });
  return resolved;
}

export function readAiMemorySettings(dataDir: string): AiMemorySettings {
  const raw = readStore(dataDir, "memory");
  const saved = isRecord(raw) && isRecord(raw.aiMemory) ? raw.aiMemory : {};
  return {
    mcpEnabled: typeof saved.mcpEnabled === "boolean" ? saved.mcpEnabled : DEFAULT_AI_MEMORY_SETTINGS.mcpEnabled,
    autoBriefing: typeof saved.autoBriefing === "boolean" ? saved.autoBriefing : DEFAULT_AI_MEMORY_SETTINGS.autoBriefing,
    autoHandoff: typeof saved.autoHandoff === "boolean" ? saved.autoHandoff : DEFAULT_AI_MEMORY_SETTINGS.autoHandoff,
  };
}

export function writeAiMemorySettings(dataDir: string, patch: Partial<AiMemorySettings>): AiMemorySettings {
  const raw = readStore(dataDir, "memory");
  const current = readAiMemorySettings(dataDir);
  const next: AiMemorySettings = {
    mcpEnabled: typeof patch.mcpEnabled === "boolean" ? patch.mcpEnabled : current.mcpEnabled,
    autoBriefing: typeof patch.autoBriefing === "boolean" ? patch.autoBriefing : current.autoBriefing,
    autoHandoff: typeof patch.autoHandoff === "boolean" ? patch.autoHandoff : current.autoHandoff,
  };
  const base = isRecord(raw) ? raw : {};
  writeStore(dataDir, "memory", { ...base, aiMemory: next });
  statusCache.clear();
  return next;
}

/** Zero-secret stdio bridge spec for Kerr's global `config.mcpServers["ai-memory"]`. */
export function aiMemoryMcpSpec(detection: AiMemoryDetection, enabled = true): StoredStdioMcpServer | null {
  if (!detection.binaryPath) return null;
  const args = ["mcp-bridge", "--no-session-id"];
  if (detection.dataDir) args.push("--data-dir", detection.dataDir);
  return {
    command: detection.binaryPath,
    args,
    env: {},
    enabled,
  };
}

export function projectFromCwd(cwd: string | null | undefined): string | undefined {
  const cleaned = cwd?.trim().replace(/[\\/]+$/, "");
  if (!cleaned) return undefined;
  const name = basename(cleaned).trim();
  return name && name !== "." && name !== ".." ? name : undefined;
}

export async function callAiMemoryTool<T = unknown>(
  detection: AiMemoryDetection,
  name: string,
  args: Record<string, unknown>,
  options: { timeoutMs?: number; fetchFn?: typeof fetch; env?: Record<string, string | undefined> } = {},
): Promise<AiMemoryToolResult<T>> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? HOOK_TIMEOUT_MS;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  const auth = readAuthHeader(detection, options.env);
  if (auth) headers.authorization = auth;

  try {
    const res = await fetchFn(detection.mcpUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, error: `ai-memory HTTP ${res.status}` };
    const body = (await res.json()) as {
      error?: { message?: string };
      result?: { isError?: boolean; content?: Array<{ type?: string; text?: string }> };
    };
    if (body.error) return { ok: false, error: body.error.message || "MCP error" };
    const text = (body.result?.content ?? [])
      .filter((item) => item?.type === "text" && typeof item.text === "string")
      .map((item) => item.text!)
      .join("\n")
      .trim();
    if (body.result?.isError) return { ok: false, error: text || "Tool returned error" };
    if (!text) return { ok: true, data: {} as T, text: "" };
    try {
      return { ok: true, data: JSON.parse(text) as T, text };
    } catch {
      return { ok: true, text };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function parseRecentPages(data: unknown): AiMemoryStatusPayload["recentPages"] {
  const list = isRecord(data) ? asArray(data.pages ?? data.items ?? data.results) : asArray(data);
  return list.slice(0, 12).map((row) => ({
    path: String(row.path ?? ""),
    title: String(row.title ?? row.path ?? "Untitled"),
    updatedAt: String(row.updated_at ?? row.updatedAt ?? row.created_at ?? ""),
    ...(typeof row.kind === "string" ? { kind: row.kind } : {}),
  })).filter((row) => row.path);
}

function parseHandoffs(data: unknown): AiMemoryStatusPayload["handoffs"] {
  const list = isRecord(data) ? asArray(data.handoffs) : asArray(data);
  return list.slice(0, 10).map((row) => ({
    id: String(row.id ?? ""),
    fromAgent: String(row.from_agent ?? row.fromAgent ?? "agent"),
    summary: String(row.summary ?? ""),
    createdAt: String(row.created_at ?? row.createdAt ?? ""),
    state: String(row.state ?? "open"),
    openQuestions: Array.isArray(row.open_questions) ? row.open_questions.map(String) : [],
    nextSteps: Array.isArray(row.next_steps) ? row.next_steps.map(String) : [],
  })).filter((row) => row.id);
}

export async function getAiMemoryStatus(deps: {
  dataDir: string;
  mcpServers: Record<string, unknown> | undefined;
  detection?: AiMemoryDetection;
  fetchFn?: typeof fetch;
  fresh?: boolean;
}): Promise<AiMemoryStatusPayload> {
  const detection = deps.detection ?? detectAiMemory();
  const settings = readAiMemorySettings(deps.dataDir);
  const rawEntry = deps.mcpServers?.[AI_MEMORY_MCP_NAME];
  const mcpMounted = isRecord(rawEntry);
  const mcpEnabledInConfig = mcpMounted && rawEntry.enabled !== false;

  if (!detection.installed) {
    return {
      installed: false,
      running: false,
      dataDir: null,
      baseUrl: detection.baseUrl,
      mcpMounted,
      mcpEnabledInConfig,
      settings,
      counts: null,
      scope: null,
      recentPages: [],
      handoffs: [],
    };
  }

  const useCache = !deps.fetchFn && !deps.fresh;
  const cacheKey = `${deps.dataDir}|${detection.mcpUrl}|${mcpMounted ? 1 : 0}|${mcpEnabledInConfig ? 1 : 0}`;
  if (useCache) {
    const hit = statusCache.get(cacheKey);
    if (hit && Date.now() - hit.at < STATUS_TTL_MS) return hit.value;
    const inflight = statusInflight.get(cacheKey);
    if (inflight) return inflight;
  }

  const fetchStatus = async (): Promise<AiMemoryStatusPayload> => {
    const [statusRes, recentRes, handoffsRes] = await Promise.all([
      callAiMemoryTool<Record<string, unknown>>(detection, "memory_status", {}, { timeoutMs: HOOK_TIMEOUT_MS, fetchFn: deps.fetchFn }),
      callAiMemoryTool<unknown>(detection, "memory_recent", { limit: 10 }, { timeoutMs: HOOK_TIMEOUT_MS, fetchFn: deps.fetchFn }),
      callAiMemoryTool<unknown>(detection, "memory_handoff_list", { any_owner: true, limit: 8 }, { timeoutMs: HOOK_TIMEOUT_MS, fetchFn: deps.fetchFn }),
    ]);

    if (!statusRes.ok) {
      return {
        installed: true,
        running: false,
        dataDir: detection.dataDir,
        baseUrl: detection.baseUrl,
        mcpMounted,
        mcpEnabledInConfig,
        settings,
        counts: null,
        scope: null,
        recentPages: [],
        handoffs: [],
        error: statusRes.error,
      };
    }

    const countsRaw = isRecord(statusRes.data?.counts) ? statusRes.data.counts : null;
    const scopeRaw = isRecord(statusRes.data?.scope) ? statusRes.data.scope : null;

    return {
      installed: true,
      running: true,
      dataDir: detection.dataDir,
      baseUrl: detection.baseUrl,
      mcpMounted,
      mcpEnabledInConfig,
      settings,
      counts: countsRaw ? {
        pagesLatest: Number(countsRaw.pages_latest ?? 0),
        pagesAll: Number(countsRaw.pages_all ?? 0),
        sessions: Number(countsRaw.sessions ?? 0),
        observations: Number(countsRaw.observations ?? 0),
      } : null,
      scope: scopeRaw ? {
        workspace: String(scopeRaw.workspace ?? "default"),
        project: String(scopeRaw.project ?? "scratch"),
      } : null,
      recentPages: recentRes.ok ? parseRecentPages(recentRes.data) : [],
      handoffs: handoffsRes.ok ? parseHandoffs(handoffsRes.data) : [],
    };
  };

  if (!useCache) return fetchStatus();
  const req = fetchStatus().then((value) => {
    statusCache.set(cacheKey, { at: Date.now(), value });
    return value;
  }).finally(() => {
    if (statusInflight.get(cacheKey) === req) statusInflight.delete(cacheKey);
  });
  statusInflight.set(cacheKey, req);
  return req;
}

/** Format a compact, token-light briefing note from `memory_briefing` for a new Code session. */
export function formatBriefingNote(data: unknown, text?: string): string | null {
  if (isRecord(data)) {
    const lines: string[] = [];
    const pages = asArray(data.recent_pages ?? data.pages);
    const handoffs = asArray(data.open_handoffs ?? data.handoffs);
    if (handoffs.length > 0) {
      lines.push("Open ai-memory handoffs:");
      for (const h of handoffs.slice(0, 3)) {
        const summary = String(h.summary ?? "").trim();
        if (summary) lines.push(`- ${summary}`);
      }
    }
    if (pages.length > 0) {
      lines.push("Relevant ai-memory wiki pages:");
      for (const p of pages.slice(0, 5)) {
        const path = String(p.path ?? "").trim();
        const title = String(p.title ?? "").trim();
        const snippet = String(p.summary ?? p.excerpt ?? "").trim();
        if (path || title) lines.push(`- ${title || path}${path && title && path !== title ? ` (${path})` : ""}${snippet ? `: ${snippet.slice(0, 160)}` : ""}`);
      }
    }
    if (typeof data.briefing === "string" && data.briefing.trim()) lines.push(data.briefing.trim().slice(0, 1200));
    if (lines.length > 0) {
      return `[Shared ai-memory briefing — call memory_read_page/memory_query for details]\n${lines.join("\n")}`;
    }
  }
  const trimmed = text?.trim();
  if (!trimmed || trimmed === "{}" || trimmed === "[]") return null;
  return `[Shared ai-memory briefing]\n${trimmed.slice(0, 1200)}`;
}

export { HOOK_TIMEOUT_MS, ACTION_TIMEOUT_MS };
