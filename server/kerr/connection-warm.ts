// Best-effort DNS + TCP + TLS keep-alive preconnect for enabled cloud AI API origins.
// Sends only a bare HEAD request to the origin root (zero auth headers, zero prompts, zero tokens)
// so the pool the model calls use (fetchKeptAlive) already holds a warm TLS socket before the prompt.
import { fetchKeptAlive } from "../drivers/openai-chat-fetch.ts";

const DRIVER_ORIGINS: Record<string, string> = {
  claude: "https://api.anthropic.com",
  claudeagent: "https://api.anthropic.com",
  "claude-api": "https://api.anthropic.com",
  anthropic: "https://api.anthropic.com",
  codex: "https://api.openai.com",
  openai: "https://api.openai.com",
  gemini: "https://generativelanguage.googleapis.com",
  geminiagent: "https://generativelanguage.googleapis.com",
  antigravityagent: "https://generativelanguage.googleapis.com",
  "gemini-api": "https://generativelanguage.googleapis.com",
  openrouter: "https://openrouter.ai",
  xai: "https://api.x.ai",
  grok: "https://api.x.ai",
  grokbuild: "https://api.x.ai",
  meta: "https://api.meta.ai",
  mistral: "https://api.mistral.ai",
  groq: "https://api.groq.com",
  cerebras: "https://api.cerebras.ai",
  minimax: "https://api.minimax.io",
  opencodego: "https://opencode.ai",
};

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);
const PRECONNECT_TIMEOUT_MS = 2_000;
const MAX_ORIGINS = 10;

function normalizeHttpsOrigin(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:") return null;
    if (LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) return null;
    return u.origin;
  } catch {
    return null;
  }
}

export interface WarmableInstanceEntry {
  driver?: string;
  enabled?: boolean;
  config?: Record<string, unknown>;
}

/** Collects unique HTTPS origins for enabled cloud AI engines without touching loopback or disabled providers. */
export function collectCloudApiOrigins(instances: Record<string, WarmableInstanceEntry> | undefined): string[] {
  if (!instances || typeof instances !== "object") return [];
  const origins = new Set<string>();
  for (const entry of Object.values(instances)) {
    if (!entry || entry.enabled === false) continue;
    const cfg = entry.config;
    const customUrl = cfg && typeof cfg === "object"
      ? (cfg.url ?? cfg.baseUrl ?? cfg.baseURL ?? cfg.endpoint ?? cfg.apiUrl)
      : undefined;
    const customOrigin = normalizeHttpsOrigin(customUrl);
    if (customOrigin) {
      origins.add(customOrigin);
    } else if (typeof entry.driver === "string") {
      const known = DRIVER_ORIGINS[entry.driver.toLowerCase()];
      if (known) origins.add(known);
    }
    if (origins.size >= MAX_ORIGINS) break;
  }
  return [...origins];
}

/** Warms DNS + TCP + TLS sockets for each origin concurrently. Never throws and never sends credentials or tokens. */
export async function warmApiOrigins(
  origins: readonly string[],
  fetchImpl: (url: string, init: RequestInit) => Promise<Response> = fetchKeptAlive,
): Promise<number> {
  if (!origins.length) return 0;
  let warmed = 0;
  await Promise.all(
    origins.slice(0, MAX_ORIGINS).map(async (origin) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), PRECONNECT_TIMEOUT_MS);
      timer.unref?.();
      try {
        const res = await fetchImpl(origin, { method: "HEAD", redirect: "manual", signal: ctrl.signal });
        // Drain body if any so the socket returns cleanly to the undici keep-alive pool.
        await res.body?.cancel().catch(() => undefined);
        warmed += 1;
      } catch {
        // Offline, blocked, or timed out: completely silent best-effort optimization.
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return warmed;
}

const REWARM_GAP_MS = 20_000;
let knownOrigins: string[] = [];
let lastWarm = 0;

export function warmConfiguredCloudApis(instances: Record<string, WarmableInstanceEntry> | undefined): Promise<number> {
  knownOrigins = collectCloudApiOrigins(instances);
  lastWarm = Date.now();
  return warmApiOrigins(knownOrigins);
}

/** Warms the origins found at startup again, at most every 20 s: for when a question is about to be asked. */
export function rewarmCloudApis(now = Date.now()): Promise<number> {
  if (!knownOrigins.length || now - lastWarm < REWARM_GAP_MS) return Promise.resolve(0);
  lastWarm = now;
  return warmApiOrigins(knownOrigins);
}
