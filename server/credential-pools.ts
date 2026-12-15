import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "./atomic.ts";

export interface PoolableProvider {
  id: string;
  env: string;
}

/** API-key engines only. CLI-owned OAuth logins are never pooled. */
export const POOLABLE_PROVIDERS: readonly PoolableProvider[] = [
  { id: "openrouter", env: "OMB_OPENROUTER_API_KEY" },
  { id: "anthropic", env: "ANTHROPIC_API_KEY" },
  { id: "openai", env: "OMB_OPENAI_API_KEY" },
  { id: "deepseek", env: "DEEPSEEK_API_KEY" },
  { id: "groq", env: "GROQ_API_KEY" },
  { id: "mistral", env: "MISTRAL_API_KEY" },
  { id: "cerebras", env: "CEREBRAS_API_KEY" },
  { id: "xai", env: "XAI_API_KEY" },];

/** Built-in API-key instances only. CLI-owned logins and custom OpenAI-compatible endpoints are never pooled. */
const POOL_INSTANCE_PROVIDER: Readonly<Record<string, string>> = {
  openrouter: "openrouter",
  claudeApi: "anthropic",
  openai: "openai",
  deepseek: "deepseek",
  groq: "groq",
  mistral: "mistral",
  cerebras: "cerebras",
  xaiApi: "xai",
};

export function poolProviderForInstance(instanceId: string): string | null {
  return POOL_INSTANCE_PROVIDER[instanceId] ?? null;
}

export type PoolStrategy = "fill_first" | "round_robin" | "least_used" | "random";
export type PoolKeyStatus = "healthy" | "cooldown" | "disabled";

export interface PoolKey {
  id: string;
  label: string;
  vaultRef: string;
  priority: number;
  status: PoolKeyStatus;
  cooldownUntil?: number;
  requestCount: number;
  lastFailure?: string;
}

export interface CredentialPool {
  id: string;
  provider: string;
  strategy: PoolStrategy;
  keys: PoolKey[];
  roundRobinIndex: number;
}

export interface SecretVault {
  /** Stores the raw value and returns an opaque reference. */
  save(value: string, name: string): string;
  /** Reads the raw value for the engine launch only. */
  read(id: string): string | null;
  remove(id: string): boolean;
}

export interface PoolKeyView {
  id: string;
  label: string;
  vaultRef: string;
  priority: number;
  status: PoolKeyStatus;
  cooldownUntil?: number;
  requestCount: number;
  lastFailure?: string;
}

interface PoolFile {
  version: 1;
  pools: Record<string, CredentialPool>;
}

const DEFAULT_429_MS = 5 * 60_000;
const BILLING_MS = 60 * 60_000;

function cleanLabel(value: string): string {
  return value.trim().slice(0, 80) || "key";
}

export interface CredentialPools {
  addKey(providerId: string, input: { label: string; value: string; priority?: number }): PoolKey;
  removeKey(providerId: string, keyId: string): boolean;
  configure(providerId: string, patch: { strategy?: PoolStrategy }): CredentialPool;
  status(providerId: string): PoolKeyView[];
  select(providerId: string, now?: number): { id: string; vaultRef: string; env: string } | null;
  envFor(providerId: string, keyId: string): Record<string, string>;
  /** The key selected for the current launch, without rotating. */
  currentEnvFor(providerId: string): Record<string, string>;
  noteFailure(keyId: string, failure: { status: number; retryAfterMs?: number; message?: string }, now?: number): void;
  /** Marks the key the current launch used, so the next launch can use another. */
  noteProviderFailure(providerId: string, failure: { status: number; retryAfterMs?: number; message?: string }, now?: number): string | null;
  /** Re-enables a disabled key without changing its vault reference. */
  enableKey(providerId: string, keyId: string): boolean;
  list(): Array<{ id: string; provider: string; strategy: PoolStrategy; keys: PoolKeyView[] }>;
}

/** Per-launch env injection. The server's base env and each instance's own config stay intact. */
export function injectPooledCredentials<T extends { environment?: Record<string, string> }>(
  configs: Record<string, T>,
  pools: Pick<CredentialPools, "list" | "select" | "envFor">,
): Record<string, T> {
  const configured = new Set(pools.list().filter((pool) => pool.keys.length > 0).map((pool) => pool.provider));
  const chosen = new Map<string, Record<string, string>>();
  const next: Record<string, T> = { ...configs };
  for (const [instanceId, entry] of Object.entries(configs)) {
    const providerId = poolProviderForInstance(instanceId);
    if (!providerId || !configured.has(providerId)) continue;
    let env = chosen.get(providerId);
    if (!env) {
      const selected = pools.select(providerId);
      if (!selected) continue;
      env = pools.envFor(providerId, selected.id);
      chosen.set(providerId, env);
    }
    if (!Object.keys(env).length) continue;
    next[instanceId] = { ...entry, environment: { ...entry.environment, ...env } };
  }
  return next;
}

/** Env for the keys already selected, without rotating a strategy or incrementing use counts. */
export function injectCurrentCredentials<T extends { environment?: Record<string, string> }>(
  configs: Record<string, T>,
  pools: Pick<CredentialPools, "currentEnvFor">,
): Record<string, T> {
  const next: Record<string, T> = { ...configs };
  for (const [instanceId, entry] of Object.entries(configs)) {
    const providerId = poolProviderForInstance(instanceId);
    if (!providerId) continue;
    const env = pools.currentEnvFor(providerId);
    if (!Object.keys(env).length) continue;
    next[instanceId] = { ...entry, environment: { ...entry.environment, ...env } };
  }
  return next;
}

function provider(id: string): PoolableProvider | null {
  return POOLABLE_PROVIDERS.find((entry) => entry.id === id) ?? null;
}

function view(key: PoolKey): PoolKeyView {
  return {
    id: key.id,
    label: key.label,
    vaultRef: key.vaultRef,
    priority: key.priority,
    status: key.status,
    ...(key.cooldownUntil !== undefined ? { cooldownUntil: key.cooldownUntil } : {}),
    requestCount: key.requestCount,
    ...(key.lastFailure ? { lastFailure: key.lastFailure } : {}),
  };
}

export function createCredentialPools(options: {
  dataDir: string;
  secrets: SecretVault;
  now?: () => number;
}): CredentialPools {
  const file = join(options.dataDir, "credential-pools.json");
  const now = options.now ?? Date.now;
  let state: PoolFile = { version: 1, pools: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<PoolFile>;
    if (parsed?.version === 1 && parsed.pools && typeof parsed.pools === "object") state = { version: 1, pools: parsed.pools };
  } catch { /* first run */ }

  const save = () => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileAtomic(file, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  };

  const ensure = (providerId: string): CredentialPool => {
    const known = provider(providerId);
    if (!known) throw new Error(`Provider ${providerId} is not poolable: only API-key engines can use credential pools`);
    const existing = state.pools[providerId];
    if (existing) return existing;
    const created: CredentialPool = { id: providerId, provider: providerId, strategy: "fill_first", keys: [], roundRobinIndex: 0 };
    state.pools[providerId] = created;
    save();
    return created;
  };

  const keyById = (keyId: string): { pool: CredentialPool; key: PoolKey } | null => {
    for (const pool of Object.values(state.pools)) {
      const key = pool.keys.find((entry) => entry.id === keyId);
      if (key) return { pool, key };
    }
    return null;
  };

  const selectedByProvider = new Map<string, string>();

  const markFailure = (keyId: string, failure: { status: number; retryAfterMs?: number; message?: string }, at: number) => {
    const found = keyById(keyId);
    if (!found) return;
    const key = found.key;
    const status = Number(failure.status);
    if (status === 401) {
      key.status = "disabled";
      delete key.cooldownUntil;
    } else {
      const cooldown = status === 402 ? BILLING_MS : Math.max(1_000, failure.retryAfterMs ?? DEFAULT_429_MS);
      key.cooldownUntil = at + cooldown;
      key.status = "cooldown";
    }
    key.lastFailure = failure.message?.slice(0, 200) ?? `HTTP ${status}`;
    save();
  };

  const available = (key: PoolKey, at: number): boolean => {
    if (key.status === "disabled") return false;
    if (key.cooldownUntil !== undefined && key.cooldownUntil > at) return false;
    return true;
  };

  return {
    addKey(providerId, input) {
      const pool = ensure(providerId);
      const value = input.value.trim();
      if (!value) throw new Error("An API key is required");
      const vaultRef = options.secrets.save(value, `pool:${providerId}:${cleanLabel(input.label)}`);
      const key: PoolKey = {
        id: `key-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        label: cleanLabel(input.label),
        vaultRef,
        priority: typeof input.priority === "number" && Number.isFinite(input.priority) ? Math.max(0, Math.floor(input.priority)) : pool.keys.length,
        status: "healthy",
        requestCount: 0,
      };
      pool.keys = [...pool.keys, key].sort((a, b) => a.priority - b.priority);
      save();
      return { ...key };
    },
    removeKey(providerId, keyId) {
      const pool = ensure(providerId);
      const key = pool.keys.find((entry) => entry.id === keyId);
      if (!key) return false;
      options.secrets.remove(key.vaultRef);
      pool.keys = pool.keys.filter((entry) => entry.id !== keyId);
      if (selectedByProvider.get(providerId) === keyId) selectedByProvider.delete(providerId);
      save();
      return true;
    },
    configure(providerId, patch) {
      const pool = ensure(providerId);
      if (patch.strategy) pool.strategy = patch.strategy;
      save();
      return { ...pool, keys: pool.keys.map((key) => ({ ...key })) };
    },
    status(providerId) {
      const pool = ensure(providerId);
      const at = now();
      return pool.keys.map((key) => {
        const active = available(key, at);
        return view({
          ...key,
          status: key.status === "disabled" ? "disabled" : active ? "healthy" : "cooldown",
        });
      });
    },
    select(providerId, at = now()) {
      const pool = ensure(providerId);
      const known = provider(providerId);
      if (!known) return null;
      const healthy = pool.keys.filter((key) => available(key, at));
      if (!healthy.length) return null;
      let chosen: PoolKey;
      if (pool.strategy === "round_robin") {
        chosen = healthy[pool.roundRobinIndex % healthy.length]!;
        pool.roundRobinIndex = (pool.roundRobinIndex + 1) % healthy.length;
      } else if (pool.strategy === "least_used") {
        chosen = [...healthy].sort((a, b) => a.requestCount - b.requestCount || a.priority - b.priority)[0]!;
      } else if (pool.strategy === "random") {
        chosen = healthy[Math.floor(Math.random() * healthy.length)]!;
      } else {
        chosen = [...healthy].sort((a, b) => a.priority - b.priority)[0]!;
      }
      chosen.requestCount += 1;
      selectedByProvider.set(providerId, chosen.id);
      save();
      return { id: chosen.id, vaultRef: chosen.vaultRef, env: known.env };
    },
    envFor(providerId, keyId) {
      const known = provider(providerId);
      if (!known) return {};
      const found = keyById(keyId);
      if (!found || found.pool.provider !== providerId) return {};
      const value = options.secrets.read(found.key.vaultRef);
      return value === null ? {} : { [known.env]: value };
    },
    currentEnvFor(providerId) {
      const keyId = selectedByProvider.get(providerId);
      const known = provider(providerId);
      if (!keyId || !known) return {};
      const found = keyById(keyId);
      if (!found || found.pool.provider !== providerId) return {};
      const value = options.secrets.read(found.key.vaultRef);
      return value === null ? {} : { [known.env]: value };
    },
    noteFailure(keyId, failure, at = now()) {
      markFailure(keyId, failure, at);
    },
    noteProviderFailure(providerId, failure, at = now()) {
      const keyId = selectedByProvider.get(providerId);
      if (!keyId) return null;
      markFailure(keyId, failure, at);
      selectedByProvider.delete(providerId);
      return keyId;
    },
    enableKey(providerId, keyId) {
      const pool = ensure(providerId);
      const key = pool.keys.find((entry) => entry.id === keyId);
      if (!key) return false;
      key.status = "healthy";
      delete key.cooldownUntil;
      delete key.lastFailure;
      save();
      return true;
    },
    list() {
      return Object.values(state.pools).map((pool) => ({
        id: pool.id,
        provider: pool.provider,
        strategy: pool.strategy,
        keys: pool.keys.map((key) => view({ ...key, status: available(key, now()) ? key.status : "cooldown" })),
      }));
    },
  };
}