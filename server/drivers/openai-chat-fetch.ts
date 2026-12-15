import type { Agent } from "undici";

// Node's fetch (undici 7.29 in Electron 43, 8.9 in Node 26) fails a request after 300 s without response headers
// or body bytes, whatever its signal allows. A local model sends nothing until its first token.
export const FETCH_LIMIT_MS = 300_000;
let unlimitedAgent: Agent | undefined;

// Node's fetch closes an idle socket after 4 s, so each model call that starts later pays DNS + TCP + TLS again
// (100-400 ms to a cloud API). These sockets stay open for a minute between calls, and up to 10 minutes on a server
// that asks for it.
export const KEEP_ALIVE_MS = 60_000;
export const KEEP_ALIVE_MAX_MS = 600_000;
let keptAliveAgent: Agent | undefined;
const PROXY_ENV = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"];

/** A proxied network goes through Node's own env proxy, which a dispatcher of ours would bypass. */
export function usesEnvProxy(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_USE_ENV_PROXY === "1" || PROXY_ENV.some((name) => Boolean(env[name]));
}

const startupFetch = globalThis.fetch;

/** fetch on sockets kept warm between model calls; the global fetch behind a proxy or when something replaced it. */
export async function fetchKeptAlive(url: string, init: RequestInit): Promise<Response> {
  if (usesEnvProxy() || globalThis.fetch !== startupFetch) return globalThis.fetch(url, init);
  const { Agent: UndiciAgent, fetch: undiciFetch } = (await import("undici")).default;
  keptAliveAgent ??= new UndiciAgent({ keepAliveTimeout: KEEP_ALIVE_MS, keepAliveMaxTimeout: KEEP_ALIVE_MAX_MS, headersTimeout: FETCH_LIMIT_MS, bodyTimeout: FETCH_LIMIT_MS });
  return undiciFetch(url, { ...init, dispatcher: keptAliveAgent } as Parameters<typeof undiciFetch>[1]) as unknown as Promise<Response>;
}

export async function fetchPastLimit(url: string, init: RequestInit): Promise<Response> {
  const { Agent: UndiciAgent, fetch: fetchWithoutLimits } = (await import("undici")).default;
  unlimitedAgent ??= new UndiciAgent({ headersTimeout: 0, bodyTimeout: 0 });
  return fetchWithoutLimits(url, { ...init, dispatcher: unlimitedAgent } as Parameters<typeof fetchWithoutLimits>[1]) as unknown as Promise<Response>;
}

/** Stop this completion's wait without cancelling model preparation shared with other turns. */
export function prepareChatModel(prepare: () => Promise<string>, signal: AbortSignal): Promise<string> {
  let cleanup = () => {};
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    cleanup = () => signal.removeEventListener("abort", abort);
    prepare().then(resolve, reject);
  }).finally(() => cleanup());
}
