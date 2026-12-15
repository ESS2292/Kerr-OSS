import { describe, expect, it } from "vitest";
import { warmLocalModels } from "./local-warm.ts";

const m = (instanceId: string, model: string) => ({ instanceId, model, label: model, engine: instanceId, direct: true });

describe("warming local models before a question", () => {
  it("asks Ollama to load each local model once, and nothing else", async () => {
    const calls: { url: string; body: unknown }[] = [];
    const fetcher = async (url: string, init?: RequestInit) => { calls.push({ url, body: JSON.parse(String(init?.body)) }); return new Response("{}"); };
    const warmed = await warmLocalModels([m("qwen", "ollama::qwen2.5-coder:7b-16k"), m("opencodeGo", "ollama::qwen2.5-coder:7b-16k"), m("codex", "gpt-6.2-sol")], { fetcher, host: "http://127.0.0.1:11434" });
    expect(warmed).toEqual(["qwen2.5-coder:7b-16k"]);
    expect(calls).toEqual([{ url: "http://127.0.0.1:11434/api/generate", body: { model: "qwen2.5-coder:7b-16k", keep_alive: "15m" } }]);
  });
  it("never fails when Ollama is not there", async () => {
    const fetcher = async () => { throw new Error("ECONNREFUSED"); };
    await expect(warmLocalModels([m("qwen", "ollama::x")], { fetcher, host: "http://127.0.0.1:11434" })).resolves.toEqual([]);
  });
});
