import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCredentialPools, injectCurrentCredentials, injectPooledCredentials, POOLABLE_PROVIDERS, poolProviderForInstance, type SecretVault } from "./credential-pools.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function temp(): string { const dir = mkdtempSync(join(tmpdir(), "kerr-pools-")); dirs.push(dir); return dir; }

function vault(): SecretVault & { values: Map<string, string> } {
  const values = new Map<string, string>();
  let n = 0;
  return {
    values,
    save: (value, _name) => { const id = `vault-${++n}`; values.set(id, value); return id; },
    read: (id) => values.get(id) ?? null,
    remove: (id) => values.delete(id),
  };
}

describe("credential pools", () => {
  it("stores keys only in the vault, not in the pool file", () => {
    const dir = temp();
    const store = vault();
    const pools = createCredentialPools({ dataDir: dir, secrets: store, now: () => 1_000 });
    const first = pools.addKey("openrouter", { label: "personal", value: "sk-secret-one" });
    pools.addKey("openrouter", { label: "backup", value: "sk-secret-two" });
    const raw = readFileSync(join(dir, "credential-pools.json"), "utf8");
    expect(raw).not.toContain("sk-secret-one");
    expect(raw).not.toContain("sk-secret-two");
    expect(first.vaultRef).toBe("vault-1");
    expect(pools.status("openrouter")[0]).toMatchObject({ label: "personal", vaultRef: "vault-1" });
    expect(pools.status("openrouter")[0]).not.toHaveProperty("value");
  });

  it("rotates on 429 and 402, with cooldowns, and skips disabled keys", () => {
    const dir = temp();
    const store = vault();
    const pools = createCredentialPools({ dataDir: dir, secrets: store, now: () => 1_000 });
    const a = pools.addKey("openrouter", { label: "a", value: "a" });
    const b = pools.addKey("openrouter", { label: "b", value: "b" });
    expect(pools.select("openrouter", 1_000)?.id).toBe(a.id);
    pools.noteFailure(a.id, { status: 429, retryAfterMs: 60_000 }, 1_000);
    expect(pools.select("openrouter", 2_000)?.id).toBe(b.id);
    expect(pools.select("openrouter", 62_000)?.id).toBe(a.id);
    pools.noteFailure(b.id, { status: 402 }, 1_000);
    expect(pools.status("openrouter").find((key) => key.id === b.id)?.cooldownUntil).toBe(1_000 + 3_600_000);
    expect(pools.select("openrouter", 2_000)?.id).toBeUndefined();
    expect(pools.select("openrouter", 62_000)?.id).toBe(a.id);
    pools.noteFailure(a.id, { status: 401 }, 2_000);
    expect(pools.status("openrouter").find((key) => key.id === a.id)?.status).toBe("disabled");
  });

  it("supports round_robin and least_used strategies", () => {
    const dir = temp();
    const store = vault();
    const pools = createCredentialPools({ dataDir: dir, secrets: store, now: () => 1_000 });
    const a = pools.addKey("openrouter", { label: "a", value: "a" });
    const b = pools.addKey("openrouter", { label: "b", value: "b" });
    pools.configure("openrouter", { strategy: "round_robin" });
    expect(pools.select("openrouter", 1_000)?.id).toBe(a.id);
    expect(pools.select("openrouter", 1_000)?.id).toBe(b.id);
    expect(pools.select("openrouter", 1_000)?.id).toBe(a.id);
    pools.configure("openrouter", { strategy: "least_used" });
    expect(pools.select("openrouter", 1_000)?.id).toBe(b.id);
  });

  it("refuses providers that are not on the API-key allowlist", () => {
    const dir = temp();
    const store = vault();
    const pools = createCredentialPools({ dataDir: dir, secrets: store, now: () => 1_000 });
    expect(() => pools.addKey("claude-cli", { label: "x", value: "y" })).toThrow(/not poolable/i);
    expect(POOLABLE_PROVIDERS.find((provider) => provider.id === "openrouter")?.env).toBe("OMB_OPENROUTER_API_KEY");
  });

  it("exposes only allowlisted environment variables for a selected key", () => {
    const dir = temp();
    const store = vault();
    const pools = createCredentialPools({ dataDir: dir, secrets: store, now: () => 1_000 });
    const key = pools.addKey("openrouter", { label: "a", value: "secret" });
    const env = pools.envFor("openrouter", key.id);
    expect(env).toEqual({ OMB_OPENROUTER_API_KEY: "secret" });
    expect(pools.envFor("openrouter", "missing")).toEqual({});
  });

  it("maps only API-key engine instances to their provider pools", () => {
    expect(poolProviderForInstance("openrouter")).toBe("openrouter");
    expect(poolProviderForInstance("claudeApi")).toBe("anthropic");
    expect(poolProviderForInstance("claude")).toBeNull();
    expect(poolProviderForInstance("openaiCompat")).toBeNull();
  });

  it("injects a selected key only into its matching engine instance", () => {
    const dir = temp();
    const store = vault();
    const pools = createCredentialPools({ dataDir: dir, secrets: store, now: () => 1_000 });
    pools.addKey("anthropic", { label: "a", value: "anthropic-secret" });
    const configs = {
      claudeApi: { driver: "claudeAgent", environment: { KEEP: "yes" } },
      claude: { driver: "claudeAgent", environment: { KEEP: "yes" } },
    };
    const next = injectPooledCredentials(configs, pools);
    expect(next.claudeApi!.environment).toEqual({ KEEP: "yes", ANTHROPIC_API_KEY: "anthropic-secret" });
    expect(next.claude!.environment).toEqual({ KEEP: "yes" });
    expect(configs.claudeApi!.environment).toEqual({ KEEP: "yes" });
    expect(next.claudeApi).not.toBe(configs.claudeApi);
  });

  it("marks the key used by the current launch and rotates the next one", () => {
    const dir = temp();
    const store = vault();
    const pools = createCredentialPools({ dataDir: dir, secrets: store, now: () => 1_000 });
    const a = pools.addKey("openrouter", { label: "a", value: "key-a" });
    const b = pools.addKey("openrouter", { label: "b", value: "key-b" });
    expect(pools.select("openrouter", 1_000)?.id).toBe(a.id);
    expect(pools.currentEnvFor("openrouter")).toEqual({ OMB_OPENROUTER_API_KEY: "key-a" });
    expect(pools.noteProviderFailure("openrouter", { status: 429, retryAfterMs: 60_000 }, 1_000)).toBe(a.id);
    expect(pools.currentEnvFor("openrouter")).toEqual({});
    expect(pools.select("openrouter", 2_000)?.id).toBe(b.id);
    expect(pools.currentEnvFor("openrouter")).toEqual({ OMB_OPENROUTER_API_KEY: "key-b" });
    const current = injectCurrentCredentials({ openrouter: { environment: { KEEP: "yes" } } }, pools);
    expect(current.openrouter!.environment).toEqual({ KEEP: "yes", OMB_OPENROUTER_API_KEY: "key-b" });
  });

  it("re-enables a disabled key with its vault value intact", () => {
    const dir = temp();
    const store = vault();
    const pools = createCredentialPools({ dataDir: dir, secrets: store, now: () => 1_000 });
    const key = pools.addKey("openrouter", { label: "a", value: "secret" });
    expect(pools.select("openrouter", 1_000)?.id).toBe(key.id);
    pools.noteProviderFailure("openrouter", { status: 401 }, 1_000);
    expect(pools.status("openrouter")[0]).toMatchObject({ status: "disabled" });
    expect(pools.enableKey("openrouter", key.id)).toBe(true);
    expect(pools.status("openrouter")[0]).toMatchObject({ status: "healthy" });
    expect(pools.select("openrouter", 2_000)?.id).toBe(key.id);
    expect(pools.enableKey("openrouter", "missing")).toBe(false);
  });
});