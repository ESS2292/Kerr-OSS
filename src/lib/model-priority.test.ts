import { describe, expect, it } from "vitest";
import { isHiddenSignedOutPickerInstance, sortProviderModels } from "./model-priority";

describe("sortProviderModels", () => {
  it("lists all Free models first, then direct NVIDIA, then other NVIDIA, then remaining models for OpenCode", () => {
    const inst = { instanceId: "opencodeGo", driverKind: "opencodeGo", access: "subscription" };
    const raw = [
      { id: "hermes-local/qwen3-8b", label: "Hermes Local · Qwen3 8B" },
      { id: "anthropic/claude-sonnet-5", label: "Anthropic · Claude Sonnet 5" },
      { id: "openrouter/nvidia/nemotron-3-ultra", label: "OpenRouter · Nemotron 3 Ultra" },
      { id: "nvidia/z-ai/glm-5.3-flash", label: "Nvidia · GLM-5.3-Flash" },
      { id: "opencode/deepseek-v4.1-flash-free", label: "Zen · DeepSeek V4.1 Flash Free" },
      { id: "nvidia/moonshotai/kimi-k3.1-pro", label: "Nvidia · Kimi K3.1 Pro" },
      { id: "openrouter/google/gemma-4-31b-it:free", label: "OpenRouter · Gemma 4 31B (free)" },
      { id: "openrouter/nvidia/nemotron-3-ultra:free", label: "OpenRouter · Nemotron 3 Ultra (free)" },
    ];
    expect(sortProviderModels(inst, raw).map((o) => o.id)).toEqual([
      "opencode/deepseek-v4.1-flash-free",
      "openrouter/google/gemma-4-31b-it:free",
      "openrouter/nvidia/nemotron-3-ultra:free",
      "nvidia/z-ai/glm-5.3-flash",
      "nvidia/moonshotai/kimi-k3.1-pro",
      "openrouter/nvidia/nemotron-3-ultra",
      "hermes-local/qwen3-8b",
      "anthropic/claude-sonnet-5",
    ]);
  });

  it("lists all Free models first for Other (OpenAI-compatible) · API key", () => {
    const inst = { instanceId: "openaiCompat", driverKind: "openai-compat", access: "api" };
    const raw = [
      { id: "qwen/qwen4-35b-a3b", label: "Qwen: Qwen4 35B A3B" },
      { id: "stealth/tinsel-alpha", label: "Tinsel Alpha (free)" },
      { id: "minimax/minimax-m4", label: "MiniMax: MiniMax M4" },
      { id: "google/gemma-4-31b-it:free", label: "Google: Gemma 4 31B (free)" },
      { id: "openrouter/free", label: "Free Models Router (free)" },
    ];
    expect(sortProviderModels(inst, raw).map((o) => o.id)).toEqual([
      "stealth/tinsel-alpha",
      "google/gemma-4-31b-it:free",
      "openrouter/free",
      "qwen/qwen4-35b-a3b",
      "minimax/minimax-m4",
    ]);
  });

  it("leaves other providers in their original order", () => {
    const inst = { instanceId: "claude", driverKind: "claudeAgent", access: "subscription" };
    const raw = [{ id: "claude-opus-5-5", label: "Opus" }, { id: "claude-free-test", label: "Free" }];
    expect(sortProviderModels(inst, raw).map((o) => o.id)).toEqual(["claude-opus-5-5", "claude-free-test"]);
  });
});

describe("isHiddenSignedOutPickerInstance", () => {
  const mk = (instanceId: string, driverKind: string, authenticated: boolean, extra: { chatgptPlan?: boolean } = {}) => ({
    instanceId,
    driverKind,
    snapshot: { state: "available" as const, authenticated, ...extra },
  });

  it("hides DeepSeek Harness, OpenAI Codex, Kimi, and Qwen when signed out, and shows them when signed in", () => {
    expect(isHiddenSignedOutPickerInstance(mk("deepseek", "deepseekAgent", false))).toBe(true);
    expect(isHiddenSignedOutPickerInstance(mk("codex", "codex", false))).toBe(true);
    expect(isHiddenSignedOutPickerInstance(mk("kimi", "kimiAgent", false))).toBe(true);
    expect(isHiddenSignedOutPickerInstance(mk("qwen", "qwenAgent", false))).toBe(true);

    expect(isHiddenSignedOutPickerInstance(mk("deepseek", "deepseekAgent", true))).toBe(false);
    expect(isHiddenSignedOutPickerInstance(mk("codex", "codex", true))).toBe(false);
    expect(isHiddenSignedOutPickerInstance(mk("kimi", "kimiAgent", true))).toBe(false);
    expect(isHiddenSignedOutPickerInstance(mk("qwen", "qwenAgent", true))).toBe(false);
  });

  it("always keeps ChatGPT plan visible, and never hides the bot's currently selected engine", () => {
    expect(isHiddenSignedOutPickerInstance(mk("chatgpt", "codex", false, { chatgptPlan: true }))).toBe(false);
    expect(isHiddenSignedOutPickerInstance(mk("chatgpt", "codex", false))).toBe(false);
    expect(isHiddenSignedOutPickerInstance(mk("kimi", "kimiAgent", false), "kimi")).toBe(false);
    expect(isHiddenSignedOutPickerInstance(mk("claude", "claudeAgent", false))).toBe(false);
  });
});
