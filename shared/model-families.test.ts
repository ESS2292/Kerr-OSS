import { describe, expect, it } from "vitest";
import { familyChoices, familyOf, frontierRoom, oneSeatPerFamily, type Candidate } from "./model-families.ts";

const c = (instanceId: string, model: string, access: Candidate["access"] = "subscription", label = model): Candidate => ({ instanceId, model, label, engine: instanceId, direct: false, access });

describe("LLM families", () => {
  it("knows each family from the model, whichever engine serves it", () => {
    expect(familyOf("claude-fable-5-2")).toBe("claude");
    expect(familyOf("claude-opus-5")).toBe("claude");
    expect(familyOf("gpt-6.2-astra")).toBe("gpt");
    expect(familyOf("openai/gpt-oss-120b")).toBe("gpt");
    expect(familyOf("grok-4.7")).toBe("grok");
    expect(familyOf("gemini-4-carbon")).toBe("gemini");
    expect(familyOf("kimi-code/k3.1-pro")).toBe("kimi");
    expect(familyOf("kimi-k3")).toBe("kimi");
    expect(familyOf("ollama::qwen2.5-coder:7b-16k")).toBe("qwen");
    expect(familyOf("zai-glm-5-3")).toBe("glm");
    expect(familyOf("glm-5p3")).toBe("glm");
    expect(familyOf("muse-wonder-1.0")).toBe("meta");
    expect(familyOf("meta-llama/llama-3.3-70b-instruct")).toBe("meta");
    expect(familyOf("mistral-medium-3.5")).toBe("mistral");
    expect(familyOf("deepseek-official/deepseek-v4-pro")).toBe("deepseek");
    expect(familyOf("auto")).toBeNull();
    expect(familyOf("agent-default")).toBeNull();
    expect(familyOf("composer-2.5")).toBeNull();
  });

  it("seats the most frontier model of each family, on subscriptions and local models only", () => {
    const room = frontierRoom([
      c("claude", "claude-sonnet-5"), c("claude", "claude-opus-5-5"), c("claude", "claude-fable-5-2"), c("claude", "claude-haiku-5-5"),
      c("claudeApi", "claude-fable-5-2", "api"),
      c("codex", "gpt-6.2-sol"), c("codex", "gpt-6.2-sol+priority"), c("codex", "gpt-6.2-astra"), c("codex", "gpt-6-luna"),
      c("grok", "grok-4.5"), c("grok", "grok-4.7"), c("xaiApi", "grok-4.7", "api"),
      c("antigravity", "gemini-3.8-flash"), c("cursor", "gemini-4-carbon"), c("cursor", "gemini-4-neon"), c("cursor", "auto"),
      c("kimi", "kimi-code/k3"), c("kimi", "kimi-code/k3.1-pro"), c("kimi", "kimi-code/k3.1-pro-highspeed"),
      c("qwen", "ollama::qwen2.5-coder:7b-16k", "custom"), c("cerebras", "qwen-3.8-27b", "api"),
      c("mistral", "mistral-large-latest", "api"),
    ]);
    expect(room.map((m) => `${m.instanceId} ${m.model}`)).toEqual([
      "claude claude-fable-5-2", "codex gpt-6.2-astra", "grok grok-4.7", "cursor gemini-4-carbon", "kimi kimi-code/k3.1-pro", "qwen ollama::qwen2.5-coder:7b-16k",
    ]);
  });

  it("prefers the full model over a Mini or Lite one even when the smaller one has a higher number", () => {
    const room = frontierRoom([c("claude", "claude-2", "subscription", "Claude Mini"), c("claude", "claude-1", "subscription", "Claude")]);
    expect(room.map((m) => m.label)).toEqual(["Claude"]);
  });

  it("keeps one seat per family: a later pick from the same family replaces the earlier one", () => {
    const seats = oneSeatPerFamily([c("claude", "claude-sonnet-5"), c("codex", "gpt-6.2-sol"), c("droid", "claude-opus-5"), c("cursor", "auto"), c("devin", "agent-default")]);
    expect(seats.map((m) => m.model)).toEqual(["gpt-6.2-sol", "claude-opus-5", "auto", "agent-default"]);
  });
});

describe("family choices for the room picker", () => {
  it("lists each family with its frontier default first, paid engines last and marked", () => {
    const out = familyChoices([c("claude", "claude-sonnet-5"), c("claudeApi", "claude-fable-5-2", "api"), c("claude", "claude-fable-5-2"), c("cursor", "auto"), c("codex", "gpt-6.2-sol")]);
    expect(out.map((f) => f.id)).toEqual(["claude", "gpt"]);
    expect(out[0]!.label).toBe("Claude");
    expect(out[0]!.options.map((o) => `${o.instanceId} ${o.model} ${o.paid}`)).toEqual(["claude claude-fable-5-2 false", "claude claude-sonnet-5 false", "claudeApi claude-fable-5-2 true"]);
  });
});
