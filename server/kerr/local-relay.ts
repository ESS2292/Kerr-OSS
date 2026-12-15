// Kerr local relay manager: one tool-call shim per local OpenAI-compatible runtime (Ollama today), started with the
// server, so local models reach OpenCode through Kerr. The shim turns text-form tool calls into real ones. Context
// size is not its job: local-inject already serves Ollama models under a bigger-window name (ollama-context.ts).
// The relay gets its own OpenCode provider entry (kerr_<host>),
// so the person's own OpenCode setup never points at Kerr. KERR_LOCAL_RELAY=0 turns it off; tests opt in.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { opencodeConfigDir } from "../drivers/acp/opencode-go.ts";
import { LOCAL_HOSTS, type LocalHost } from "../drivers/local-inject.ts";
import { startToolCallShim, type ToolCallShim } from "./tool-call-shim.ts";

const RELAYED = new Set(["ollama", "local_ollama"]);

type Relay = { shim?: ToolCallShim; starting?: Promise<ToolCallShim | null>; failed?: boolean };
const relays = new Map<string, Relay>();

let enabled = process.env.KERR_LOCAL_RELAY !== undefined ? process.env.KERR_LOCAL_RELAY !== "0" : !process.env.VITEST;

export function setLocalRelayEnabled(value: boolean): void {
  enabled = value;
}

const originOf = (host: LocalHost) => host.baseUrl.replace(/\/v1\/?$/, "");

type Env = Record<string, string | undefined>;
const providerKey = (host: LocalHost) => `kerr_${host.id}`;
const configPath = (env: Env) => join(opencodeConfigDir(env), "opencode.json");

function readConfig(env: Env): Record<string, any> | null {
  const path = configPath(env);
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, "utf8")) as Record<string, any>; } catch { return null; }
}

/** OpenCode reads its config once when a process starts, so the relay keeps the port the config already names. */
function namedPort(host: LocalHost, env: Env): number {
  const url = readConfig(env)?.provider?.[providerKey(host)]?.options?.baseURL;
  const port = typeof url === "string" ? Number(/^http:\/\/127\.0\.0\.1:(\d+)\//.exec(url)?.[1]) : NaN;
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : 0;
}

function pointConfigAt(host: LocalHost, url: string, env: Env): void {
  const config = readConfig(env);
  const entry = config?.provider?.[providerKey(host)];
  if (!entry?.options || entry.options.baseURL === `${url}/v1`) return;
  entry.options.baseURL = `${url}/v1`;
  try { writeFileSync(configPath(env), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 }); } catch { /* the next turn's model write fixes it */ }
}

function warmConfiguredOllamaModel(origin: string, host: LocalHost, env: Env): void {
  if (process.env.VITEST || process.env.KERR_OLLAMA_KEEP_WARM === "0") return;
  const models = readConfig(env)?.provider?.[providerKey(host)]?.models;
  const firstModel = models && typeof models === "object" ? Object.keys(models)[0] : undefined;
  if (!firstModel) return;
  // Pre-load the primary local model into GPU VRAM with a 30m keep_alive so Turn 1 skips the ~8-10s disk load.
  void fetch(`${origin}/api/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: firstModel, prompt: "", keep_alive: "30m", stream: false }),
    signal: AbortSignal.timeout(30_000),
  }).catch(() => {});
}

/** Starts (once) the relay for this host. Resolves to null when relaying is off, not offered for the host, or failed. */
export function startLocalRelay(host: LocalHost, env: Env = process.env): Promise<ToolCallShim | null> {
  if (!enabled || !RELAYED.has(host.id)) return Promise.resolve(null);
  const origin = originOf(host);
  const relay = relays.get(origin) ?? {};
  relays.set(origin, relay);
  if (relay.shim) return Promise.resolve(relay.shim);
  if (relay.failed) return Promise.resolve(null);
  const port = namedPort(host, env);
  relay.starting ??= (port ? startToolCallShim(origin, port).catch(() => startToolCallShim(origin, 0)) : startToolCallShim(origin, 0))
    .then((shim) => {
      shim.server.unref();
      relay.shim = shim;
      pointConfigAt(host, shim.url, env);
      warmConfiguredOllamaModel(origin, host, env);
      return shim;
    })
    .catch(() => {
      relay.failed = true;
      return null;
    });
  return relay.starting;
}

/**
 * The OpenAI-compatible base URL OpenCode should use for this host: the relay's when it is running, otherwise null
 * (use the host directly). Kicks off the relay if it has not started yet.
 */
export function localRelayBaseUrl(host: LocalHost): string | null {
  if (!enabled || !RELAYED.has(host.id)) return null;
  const relay = relays.get(originOf(host));
  if (relay?.shim) return `${relay.shim.url}/v1`;
  void startLocalRelay(host);
  return null;
}

/** Evicts any loaded Ollama models from GPU VRAM so another local server (e.g. llama-server) on the same GPU does not OOM. */
export async function evictOllamaVram(origin = "http://127.0.0.1:11434"): Promise<void> {
  if (!enabled) return;
  try {
    const ps = await fetch(`${origin.replace(/\/+$/, "")}/api/ps`, { signal: AbortSignal.timeout(1_500) });
    if (!ps.ok) return;
    const data = await ps.json() as { models?: Array<{ name?: string; model?: string }> };
    const names = (data.models ?? []).map((m) => m.name || m.model).filter((n): n is string => Boolean(n));
    if (names.length === 0) return;
    await Promise.all(names.map((model) =>
      fetch(`${origin.replace(/\/+$/, "")}/api/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, keep_alive: 0 }),
        signal: AbortSignal.timeout(3_000),
      }).catch(() => {})
    ));
  } catch { /* Ollama not running or unreachable */ }
}

/** Starts relays for every relayed host so the first turn already goes through one. */
export async function warmLocalRelays(env: Env = process.env): Promise<void> {
  await Promise.all(LOCAL_HOSTS.filter((host) => RELAYED.has(host.id)).map((host) => startLocalRelay(host, env)));
}

export async function stopLocalRelays(): Promise<void> {
  const shims = [...relays.values()].map((relay) => relay.shim).filter((shim): shim is ToolCallShim => Boolean(shim));
  relays.clear();
  await Promise.all(shims.map((shim) => shim.close()));
}

if (enabled) void warmLocalRelays();
