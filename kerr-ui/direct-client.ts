// Settings › AI › Ollama and Z.ai: Kerr's own HTTP connections to the local Ollama and to Z.ai's GLM Coding Plan.

export type LocalModel = { name: string; bytes?: number; parameters?: string; quantization?: string; tools?: boolean; vision?: boolean };
export type OllamaInfo = {
  status: { state: "ready" | "no-models" | "not-running" | "unreachable"; url: string; version?: string; models: LocalModel[] };
  loaded: string[];
  contexts: Record<string, { ctx: number; max: number | null }>;
  instanceId: string | null;
};
export type Direct = { ollama: OllamaInfo; zai: { instanceId: string | null; models?: string[] } };
export type TestResult = { ok: boolean; ms: number; text?: string; error?: string };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  const body = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
  return body as T;
}

export const loadDirect = () => api<Direct>("/api/kerr/direct");
/** Kerr's own engine for Ollama: plain HTTP to its OpenAI-compatible routes, no agent CLI in between. */
export const connectOllama = (origin: string) => api<{ instanceId: string }>("/api/instances/openai-compat", {
  method: "POST", body: JSON.stringify({ displayName: "Ollama (this PC)", url: `${origin.replace(/\/+$/, "")}/v1`, key: "ollama", catalog: "ollama" }),
});
export const testDirect = (instanceId: string, model: string) =>
  api<TestResult>("/api/kerr/direct/test", { method: "POST", body: JSON.stringify({ instanceId, model }) });
export const widenContext = (model: string) =>
  api<{ ok: true; model: string }>("/api/kerr/direct/ollama/context", { method: "POST", body: JSON.stringify({ model }) });
export { connectZai, ZAI } from "./chats-client";

/** "4.7 GB" from bytes; nothing when unknown. */
export function size(bytes?: number): string {
  if (!bytes) return "";
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
}
/** Below this, a coding agent's tool list and instructions alone overflow the window. */
export const SMALL_CONTEXT = 8192;
export const ctxLabel = (n: number) => (n >= 1024 ? `${Math.round(n / 1024)}k` : String(n));
