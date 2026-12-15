import { describe, expect, it } from "vitest";
import { previewSwitch, switchKind, tokens, type CatalogModel } from "./switch-preview.ts";

const opencode = { instanceId: "opencodeGo", engine: "OpenCode", signedIn: false, available: true };
const qwen: CatalogModel = { ...opencode, model: "ollama::qwen2.5-coder:7b", label: "qwen2.5-coder:7b (Ollama)", local: true, loaded: false, tools: true, contextWindow: 32_768 };
const gpt: CatalogModel = { ...opencode, model: "openai/gpt-5.5", label: "GPT-5.5", local: false, signedIn: true, access: "subscription", contextWindow: 400_000 };
const claude: CatalogModel = { instanceId: "claude", engine: "Claude Code", model: "claude-sonnet-5", label: "Sonnet", local: false, signedIn: true, available: true, access: "subscription", contextWindow: 200_000 };

describe("preview before cut", () => {
  it("names the kind of switch", () => {
    expect(switchKind({ instanceId: "opencodeGo", model: "openai/gpt-5.5" }, gpt)).toBe("same");
    expect(switchKind({ instanceId: "opencodeGo", model: "openai/gpt-5.5" }, qwen)).toBe("model");
    expect(switchKind({ instanceId: "opencodeGo", model: "openai/gpt-5.5" }, claude)).toBe("engine");
    expect(switchKind(null, claude)).toBe("engine");
  });

  it("lets a local model run without the engine signed in, and says when it is cold", () => {
    const preview = previewSwitch({ instanceId: "opencodeGo", model: "openai/gpt-5.5" }, qwen, 12_000);
    expect(preview.blocked).toEqual([]);
    expect(preview.warm).toBe("cold");
    expect(preview.cost).toBe("local");
    expect(preview.fit).toEqual({ used: 12_000, limit: 32_768, ratio: 12_000 / 32_768 });
    expect(preview.notes.join(" ")).toMatch(/first reply waits/);
    expect(previewSwitch(null, { ...qwen, loaded: true }, null).warm).toBe("loaded");
  });

  it("blocks a switch the conversation does not fit, and warns near the limit", () => {
    expect(previewSwitch(null, qwen, 40_000).blocked.join(" ")).toMatch(/Compact it first/);
    const near = previewSwitch(null, qwen, 31_000);
    expect(near.blocked).toEqual([]);
    expect(near.notes.join(" ")).toMatch(/Close to the model's context limit/);
  });

  it("blocks a cloud model whose engine is signed out or missing", () => {
    expect(previewSwitch(null, { ...gpt, signedIn: false }, null).blocked.join(" ")).toMatch(/not signed in/);
    expect(previewSwitch(null, { ...claude, available: false }, null).blocked.join(" ")).toMatch(/not available/);
  });

  it("is honest about an engine switch and about cost", () => {
    const preview = previewSwitch({ instanceId: "opencodeGo", model: "openai/gpt-5.5" }, claude, 5_000);
    expect(preview.kind).toBe("engine");
    expect(preview.notes.join(" ")).toMatch(/does not see this conversation yet/);
    expect(preview.cost).toBe("subscription");
    expect(previewSwitch(null, { ...gpt, access: "api" }, null).cost).toBe("metered");
    expect(previewSwitch(null, { ...gpt, access: undefined }, null).cost).toBe("unknown");
  });

  it("warns when a local model cannot call tools, and leaves fit unknown without numbers", () => {
    expect(previewSwitch(null, { ...qwen, tools: false }, null).notes.join(" ")).toMatch(/does not call tools/);
    expect(previewSwitch(null, { ...qwen, contextWindow: undefined }, 9_000).fit).toBeNull();
  });

  it("blocks per-token engines on subscriptions only, allows them when switched on", () => {
    const metered = { ...gpt, access: "api" as const };
    expect(previewSwitch(null, metered, null).blocked.join(" ")).toMatch(/subscriptions only/);
    expect(previewSwitch(null, metered, null, "allow-metered").blocked).toEqual([]);
    expect(previewSwitch(null, gpt, null).blocked).toEqual([]);
    expect(previewSwitch(null, qwen, null).cost).toBe("local");
  });

  it("does not call an engine's own account metered", () => {
    const custom = { ...gpt, access: "custom" as const };
    expect(previewSwitch(null, custom, null).cost).toBe("unknown");
    expect(previewSwitch(null, custom, null).blocked).toEqual([]);
    expect(previewSwitch(null, custom, null).notes.join(" ")).toMatch(/own sign-in/);
  });

  it("formats token counts", () => {
    expect([tokens(950), tokens(12_400), tokens(200_000), tokens(1_000_000), tokens(1_048_576)]).toEqual(["950", "12.4k", "200k", "1M", "1M"]);
  });
});
