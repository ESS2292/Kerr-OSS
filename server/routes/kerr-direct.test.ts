import { describe, expect, it } from "vitest";
import { createKerrDirectRoutes } from "./kerr-direct.ts";
import type { KerrEngineInstance, KerrEngines } from "../kerr/engines.ts";
import type { RouteContext } from "./table.ts";
import type { OllamaStatus } from "../../shared/local-model.ts";

const status: OllamaStatus = { state: "ready", url: "http://127.0.0.1:11434", version: "0.40.17", models: [
  { name: "qwen2.5-coder:7b-16k", parameters: "7.6B", tools: true }, { name: "qwen2.5-coder:7b", parameters: "7.6B", tools: true },
] };
const ollamaApi = (calls: string[]): typeof fetch => (async (url: string | URL, init?: RequestInit) => {
  const path = new URL(String(url)).pathname;
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
  calls.push(`${path} ${JSON.stringify(body)}`);
  if (path === "/api/ps") return new Response(JSON.stringify({ models: [{ name: "qwen2.5-coder:7b" }] }));
  if (path === "/api/show") return new Response(JSON.stringify(body.model === "qwen2.5-coder:7b-16k"
    ? { parameters: "num_ctx                        16384\nstop \"<|im_end|>\"", model_info: { "qwen2.context_length": 32768 } }
    : { parameters: "", model_info: { "qwen2.context_length": 32768 } }));
  if (path === "/api/create") return new Response(JSON.stringify({ status: "success" }));
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const inst = (id: string, extra: Partial<KerrEngineInstance> = {}): KerrEngineInstance => ({ instanceId: id, driverKind: "openai-compat", displayName: id, enabled: true, models: { default: "m", options: [{ id: "m", label: "m" }] }, ...extra });
function setup(configs: Record<string, { driver: string; config: Record<string, unknown> }>, list: KerrEngineInstance[]) {
  const calls: string[] = [];
  const engines: KerrEngines = { instances: () => list, access: () => "custom", signedIn: () => true, book: () => undefined, configOf: (id) => configs[id] };
  const routes = createKerrDirectRoutes(() => engines, { find: async () => status, fetcher: ollamaApi(calls) });
  const call = async (method: string, path: string, body?: unknown, admin = true) => {
    let out: { status: number; body: Record<string, unknown> } = { status: 0, body: {} };
    await routes({ req: {}, res: {}, url: new URL(`http://x${path}`), path, method, auth: { kind: "loopback", scopes: admin ? ["admin"] : [] },
      json: (_r: unknown, s: number, b: Record<string, unknown>) => { out = { status: s, body: b }; }, readBody: async () => body } as unknown as RouteContext);
    return out;
  };
  return { call, calls };
}

describe("direct connections (Settings › AI › Ollama and Z.ai)", () => {
  it("reports Ollama on this computer: models, which is loaded, each one's working context, and Kerr's direct engine for it", async () => {
    const { call } = setup({ ollama1: { driver: "openai-compat", config: { url: "http://127.0.0.1:11434/v1", catalog: "ollama" } } }, [inst("ollama1")]);
    expect((await call("GET", "/api/kerr/direct", undefined, false)).status).toBe(403);
    const r = (await call("GET", "/api/kerr/direct")).body;
    expect(r.ollama).toMatchObject({ instanceId: "ollama1", loaded: ["qwen2.5-coder:7b"], status: { state: "ready", version: "0.40.17" } });
    expect((r.ollama as { contexts: unknown }).contexts).toEqual({ "qwen2.5-coder:7b-16k": { ctx: 16384, max: 32768 }, "qwen2.5-coder:7b": { ctx: 4096, max: 32768 } });
    expect(r.zai).toEqual({ instanceId: null });
  });

  it("finds a Z.ai Coding Plan connection by its coding endpoint", async () => {
    const { call } = setup({ z: { driver: "openai-compat", config: { url: "https://api.z.ai/api/coding/paas/v4" } } }, [inst("z", { models: { default: "glm-5.3", options: [{ id: "glm-5.3", label: "GLM-5.3" }] } })]);
    expect((await call("GET", "/api/kerr/direct")).body.zai).toEqual({ instanceId: "z", models: ["glm-5.3"] });
  });

  it("tests a connection with one tiny real answer and times it", async () => {
    const { call } = setup({}, [inst("ollama1", { generateText: async (prompt) => (prompt.includes("OK") ? "OK" : "?") })]);
    const r = (await call("POST", "/api/kerr/direct/test", { instanceId: "ollama1", model: "m" })).body;
    expect(r).toMatchObject({ ok: true, text: "OK" });
    expect(typeof r.ms).toBe("number");
    const failing = setup({}, [inst("z", { generateText: async () => { throw new Error("401 Unauthorized"); } })]);
    expect((await failing.call("POST", "/api/kerr/direct/test", { instanceId: "z", model: "m" })).body).toMatchObject({ ok: false, error: "401 Unauthorized" });
    expect((await call("POST", "/api/kerr/direct/test", { instanceId: "nope", model: "m" })).status).toBe(404);
  });

  it("gives a 4k model a 16k context as a new copy, leaving the original alone", async () => {
    const { call, calls } = setup({}, []);
    const r = await call("POST", "/api/kerr/direct/ollama/context", { model: "qwen2.5-coder:7b" });
    expect(r.body).toEqual({ ok: true, model: "qwen2.5-coder:7b-16k" });
    expect(calls.at(-1)).toBe('/api/create {"model":"qwen2.5-coder:7b-16k","from":"qwen2.5-coder:7b","parameters":{"num_ctx":16384}}');
    expect((await call("POST", "/api/kerr/direct/ollama/context", { model: "bad name;rm" })).status).toBe(400);
  });
});
