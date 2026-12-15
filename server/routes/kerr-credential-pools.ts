import { POOLABLE_PROVIDERS, type CredentialPools, type PoolStrategy } from "../credential-pools.ts";
import type { SecretVault } from "../credential-pools.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const KERR_POOLS_PATH = "/api/kerr/credential-pools";

export interface KerrCredentialPoolDeps {
  pools: CredentialPools;
  vault: SecretVault;
}

const STRATEGIES = new Set<PoolStrategy>(["fill_first", "round_robin", "least_used", "random"]);

/** Credential pool management. Raw keys go straight to the vault; responses never include them. */
export function createKerrCredentialPoolRoutes(deps: KerrCredentialPoolDeps): RouteHandler {
  return async ({ path, method, json, res, readBody, req }) => {
    if (path !== KERR_POOLS_PATH) return PASS;
    if (method === "GET") {
      return json(res, 200, {
        providers: POOLABLE_PROVIDERS,
        pools: deps.pools.list(),
        warning: "A 429 or 402 pauses a key; a 401 disables it. The next engine launch uses another key. Rotating keys can reset the provider's prompt cache. CLI OAuth logins are never pooled.",
      });
    }
    if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
    let raw: unknown;
    try { raw = await readBody(req, 16_384); } catch { return json(res, 400, { error: "Send a pool action." }); }
    const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const action = typeof body.action === "string" ? body.action : "";
    const providerId = typeof body.providerId === "string" ? body.providerId : "";
    if (action === "add") {
      const label = typeof body.label === "string" ? body.label.trim().slice(0, 80) : "";
      const value = typeof body.value === "string" ? body.value.trim() : "";
      if (!providerId || !label || !value) return json(res, 400, { error: "Send providerId, label and value." });
      try {
        const key = deps.pools.addKey(providerId, { label, value, priority: typeof body.priority === "number" ? body.priority : undefined });
        return json(res, 201, { key: { id: key.id, label: key.label, priority: key.priority, status: key.status, vaultRef: key.vaultRef } });
      } catch (error) {
        return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (action === "remove") {
      const keyId = typeof body.keyId === "string" ? body.keyId : "";
      if (!providerId || !keyId) return json(res, 400, { error: "Send providerId and keyId." });
      const removed = deps.pools.removeKey(providerId, keyId);
      return json(res, removed ? 200 : 404, { ok: removed });
    }
    if (action === "enable") {
      const keyId = typeof body.keyId === "string" ? body.keyId : "";
      if (!providerId || !keyId) return json(res, 400, { error: "Send providerId and keyId." });
      const enabled = deps.pools.enableKey(providerId, keyId);
      return json(res, enabled ? 200 : 404, { ok: enabled });
    }
    if (action === "configure") {
      const strategy = body.strategy as PoolStrategy | undefined;
      if (!providerId || (strategy !== undefined && !STRATEGIES.has(strategy))) return json(res, 400, { error: "Send a valid providerId and strategy." });
      try {
        const pool = deps.pools.configure(providerId, strategy ? { strategy } : {});
        return json(res, 200, { pool: { id: pool.id, strategy: pool.strategy } });
      } catch (error) {
        return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    return json(res, 400, { error: "unknown pool action" });
  };
}