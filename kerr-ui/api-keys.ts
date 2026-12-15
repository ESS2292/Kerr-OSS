// Add an API key in one step: pick the provider, paste the key, and Kerr wires it to the right engine and reads its
// models. Providers with their own engine (OpenAI, Anthropic, xAI…) take the key in their built-in slot; the rest are
// added as an OpenAI-compatible connection to the provider's documented address.

export type KeyTarget =
  | { kind: "builtin"; configKey: string; instanceId: string }
  | { kind: "endpoint"; url: string };

export type ApiProvider = {
  id: string;
  name: string;
  /** What you get with the key, in a few words. */
  models: string;
  target: KeyTarget;
  /** Where the provider hands out keys. */
  keyPage?: string;
};

export const API_PROVIDERS: readonly ApiProvider[] = [
  { id: "openai", name: "OpenAI", models: "GPT models", target: { kind: "builtin", configKey: "openai", instanceId: "openai" }, keyPage: "https://platform.openai.com/api-keys" },
  { id: "anthropic", name: "Anthropic", models: "Claude models", target: { kind: "builtin", configKey: "anthropic", instanceId: "claudeApi" }, keyPage: "https://console.anthropic.com/settings/keys" },
  { id: "google", name: "Google Gemini", models: "Gemini models", target: { kind: "endpoint", url: "https://generativelanguage.googleapis.com/v1beta/openai" }, keyPage: "https://aistudio.google.com/apikey" },
  { id: "xai", name: "xAI", models: "Grok models", target: { kind: "builtin", configKey: "xai", instanceId: "xaiApi" }, keyPage: "https://console.x.ai" },
  { id: "openrouter", name: "OpenRouter", models: "Hundreds of models, one key", target: { kind: "builtin", configKey: "openrouter", instanceId: "openrouter" }, keyPage: "https://openrouter.ai/keys" },
  { id: "deepseek", name: "DeepSeek", models: "DeepSeek models", target: { kind: "builtin", configKey: "deepseek", instanceId: "deepseek" }, keyPage: "https://platform.deepseek.com/api_keys" },
  { id: "mistral", name: "Mistral", models: "Mistral and Codestral", target: { kind: "builtin", configKey: "mistral", instanceId: "mistral" }, keyPage: "https://console.mistral.ai/api-keys" },
  { id: "groq", name: "Groq", models: "Fast open models", target: { kind: "builtin", configKey: "groq", instanceId: "groq" }, keyPage: "https://console.groq.com/keys" },
  { id: "cerebras", name: "Cerebras", models: "Fast open models", target: { kind: "builtin", configKey: "cerebras", instanceId: "cerebras" } },
  { id: "moonshot", name: "Moonshot (Kimi)", models: "Kimi models", target: { kind: "endpoint", url: "https://api.moonshot.ai/v1" } },
  { id: "zai", name: "Z.ai", models: "GLM models", target: { kind: "endpoint", url: "https://api.z.ai/api/paas/v4" } },
  { id: "minimax", name: "MiniMax", models: "MiniMax models", target: { kind: "builtin", configKey: "minimax", instanceId: "minimax" } },
  { id: "together", name: "Together AI", models: "Open models", target: { kind: "endpoint", url: "https://api.together.xyz/v1" } },
  { id: "fireworks", name: "Fireworks AI", models: "Open models", target: { kind: "endpoint", url: "https://api.fireworks.ai/inference/v1" } },
  { id: "opencode", name: "OpenCode Zen", models: "Curated coding models", target: { kind: "endpoint", url: "https://opencode.ai/zen/v1" } },
  { id: "oathbreaker", name: "Oathbreaker", models: "Claude, GPT and open models", target: { kind: "endpoint", url: "https://oathbreaker.ai/v1" } },
  { id: "meta", name: "Meta Muse Code", models: "Muse Spark models", target: { kind: "endpoint", url: "https://api.meta.ai/v1" }, keyPage: "https://dev.meta.ai" },
  { id: "nvidia", name: "NVIDIA", models: "Nemotron and open models", target: { kind: "endpoint", url: "https://integrate.api.nvidia.com/v1" }, keyPage: "https://build.nvidia.com" },
  { id: "github", name: "GitHub Models", models: "GPT, Llama, DeepSeek and more", target: { kind: "endpoint", url: "https://models.github.ai/inference" }, keyPage: "https://github.com/settings/personal-access-tokens" },
  { id: "bedrock", name: "Amazon Bedrock", models: "Bedrock models (us-east-1)", target: { kind: "endpoint", url: "https://bedrock-mantle.us-east-1.api.aws/v1" }, keyPage: "https://console.aws.amazon.com/bedrock" },
  { id: "stepfun", name: "StepFun", models: "Step models", target: { kind: "endpoint", url: "https://api.stepfun.ai/v1" }, keyPage: "https://platform.stepfun.ai" },
];

const PREFIXES: [RegExp, string][] = [
  [/^sk-ant-/, "anthropic"], [/^sk-or-/, "openrouter"], [/^sk-/, "openai"], [/^xai-/, "xai"], [/^nvapi[-:]/, "nvidia"],
  [/^ob_sk_/, "oathbreaker"], [/^(github_pat_|ghp_)/, "github"], [/^ABSK/, "bedrock"], [/^LLM[_|]/, "meta"], [/^AIza/, "google"],
  [/^gsk_/, "groq"], [/^csk-/, "cerebras"],
];
const LABELS: [RegExp, string][] = [
  [/muse|meta/i, "meta"], [/grok|xai|x\.ai/i, "xai"], [/bedrock|amazon|aws/i, "bedrock"], [/nvidia|nvdia|nemotron/i, "nvidia"],
  [/oathbreaker/i, "oathbreaker"], [/github|copilot/i, "github"], [/step/i, "stepfun"], [/openai|gpt/i, "openai"],
  [/anthropic|claude/i, "anthropic"], [/gemini|google/i, "google"], [/openrouter/i, "openrouter"], [/deepseek/i, "deepseek"],
  [/mistral/i, "mistral"], [/groq/i, "groq"], [/kimi|moonshot/i, "moonshot"], [/z\.ai|glm|zhipu/i, "zai"],
];

export type ParsedKey = { label: string; key: string; provider: ApiProvider | null };

/** Reads a pasted list of keys, one per line as "Label: key" or a bare key, and guesses each provider from the key's
 *  prefix first and its label second. Lines without a plausible key are skipped. */
export function parseKeyList(text: string): ParsedKey[] {
  const out: ParsedKey[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const split = line.match(/^([^:]{1,60}?):\s+(\S+)\s*$/);
    const label = split ? split[1]!.trim() : "";
    const key = split ? split[2]! : line;
    if (!looksLikeKey(key) || /\s/.test(key)) continue;
    const byPrefix = PREFIXES.find(([re]) => re.test(key))?.[1];
    const byLabel = label ? LABELS.find(([re]) => re.test(label))?.[1] : undefined;
    const id = byPrefix ?? byLabel;
    out.push({ label: label || "Key", key, provider: API_PROVIDERS.find((p) => p.id === id) ?? null });
  }
  return out;
}

export type SavedConnection = { instanceId: string; provider: string; added: boolean };
export type ConnectionStatus = {
  verification: "confirmed" | "rejected" | "unknown";
  models: number | null;
  checkedAt: number;
  access: "api" | "subscription" | "custom" | undefined;
};

type DescribedInstance = { instanceId: string; models?: { options?: { id: string }[] }; access?: ConnectionStatus["access"] };
type KeyCheck = { ok: true } | { ok: false; reason: string };

export type ConnectionReceiptData = ConnectionStatus & { instanceId: string; name: string };
const receiptKey = "kerr.apiConnectionChecks.v1";
let receipts = (() => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(receiptKey) ?? "[]");
    if (Array.isArray(raw)) return raw.filter((r): r is ConnectionReceiptData => r
      && typeof r.instanceId === "string" && typeof r.name === "string" && Number.isFinite(r.checkedAt)
      && ["confirmed", "rejected", "unknown"].includes(r.verification) && (r.models === null || Number.isInteger(r.models)));
  } catch { /* unavailable storage */ }
  return [] as ConnectionReceiptData[];
})();
const receiptListeners = new Set<() => void>();
export function watchConnectionReceipts(listener: () => void) {
  receiptListeners.add(listener);
  return () => { receiptListeners.delete(listener); };
}
export const connectionReceipts = () => receipts;

export function rememberConnectionReceipt(instanceId: string, receipt: ConnectionReceiptData | null) {
  receipts = [...(receipt ? [receipt] : []), ...receipts.filter(r => r.instanceId !== instanceId)].slice(0, 30);
  try { localStorage.setItem(receiptKey, JSON.stringify(receipts)); } catch { /* session-only storage */ }
  for (const listener of receiptListeners) listener();
}

async function call<T>(path: string, init: RequestInit, secret?: string): Promise<T> {
  const r = await fetch(path, { ...init, credentials: "same-origin", headers: { "content-type": "application/json" } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const message = (body as { error?: string }).error ?? `Kerr refused that (${r.status})`;
    throw new Error(secret ? message.replaceAll(secret, "[hidden]") : message);
  }
  return body as T;
}

export const looksLikeKey = (key: string) => /^\S{16,}$/.test(key.trim());

export async function saveApiConnection(provider: ApiProvider, key: string, custom?: { name: string; url: string }, existing?: SavedConnection): Promise<SavedConnection> {
  const secret = key.trim();
  if (provider.target.kind === "builtin") {
    await call("/api/config", { method: "PUT", body: JSON.stringify({ [provider.target.configKey]: { key: secret } }) }, secret);
    return { instanceId: provider.target.instanceId, provider: provider.target.configKey, added: false };
  }
  if (existing?.added) {
    await call(`/api/instances/${encodeURIComponent(existing.instanceId)}`, { method: "PATCH", body: JSON.stringify({ apiKey: secret, ...(custom ? { url: custom.url.trim() } : {}) }) }, secret);
    return existing;
  }
  const displayName = custom ? custom.name.trim().slice(0, 80) : `${provider.name} (API key)`;
  const url = custom ? custom.url.trim() : provider.target.url;
  const { instanceId } = await call<{ instanceId: string }>("/api/instances/openai-compat?details=0", { method: "POST", body: JSON.stringify({ displayName, url, key: secret }) }, secret);
  return { instanceId, provider: provider.id, added: true };
}

export async function checkApiConnection(connection: SavedConnection): Promise<ConnectionStatus> {
  const route = `/api/instances/${encodeURIComponent(connection.instanceId)}`;
  const request = { method: "POST" };
  const check = await (
    connection.added
      ? call<KeyCheck>(`${route}/key-status`, { ...request, body: "{}" })
      : call<KeyCheck>("/api/keys/test", { ...request, body: JSON.stringify({ provider: connection.provider }) })
  ).catch(() => null);
  const catalog = check?.ok === false && check.reason === "rejected" ? null
    : await call<{ instances: DescribedInstance[] }>(`${route}/refresh-models`, { ...request, body: "{}" }).catch(() => null);
  const mine = catalog?.instances?.find((i) => i.instanceId === connection.instanceId);
  return {
    verification: check?.ok ? "confirmed" : check?.reason === "rejected" ? "rejected" : "unknown",
    models: mine?.models?.options?.length ?? null,
    checkedAt: Date.now(),
    access: mine?.access,
  };
}

/** Opens the Add an API key dialog from anywhere in Kerr. */
export const ADD_API_KEY_EVENT = "kerr:add-api-key";
export const API_KEY_SETTINGS_TRIGGER = "kerr-add-api-key-settings";

export function openApiKeyDialog(opener: HTMLElement | null): void {
  window.dispatchEvent(new CustomEvent(ADD_API_KEY_EVENT, { detail: opener }));
}
