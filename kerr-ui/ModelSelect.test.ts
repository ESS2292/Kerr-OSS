import { describe, expect, it } from "vitest";
import { modelKey } from "./CodeSettings";
import { usableCatalogModels } from "./ModelSelect";
import type { CatalogModel } from "./switch-preview";

const model = (overrides: Partial<CatalogModel>): CatalogModel => ({
  instanceId: "claude",
  engine: "Claude",
  model: "claude-sonnet-5",
  label: "Sonnet 5",
  local: false,
  access: "subscription",
  signedIn: true,
  available: true,
  ...overrides,
});

describe("usableCatalogModels", () => {
  it("excludes unavailable and signed-out cloud engines while keeping signed-in and local models", () => {
    const all: CatalogModel[] = [
      model({ instanceId: "claude", model: "claude-sonnet-5", available: true, signedIn: true }),
      model({ instanceId: "githubCopilot", engine: "GitHub Copilot", model: "gpt-6.1-terra", available: true, signedIn: true }),
      model({ instanceId: "kiro", engine: "Kiro", model: "claude-opus-5.5", available: true, signedIn: true }),
      model({ instanceId: "kimi", engine: "Kimi Code", model: "kimi-k3", available: true, signedIn: false }),
      model({ instanceId: "droid", engine: "Factory Droid", model: "default", available: false, signedIn: true }),
      model({ instanceId: "ollama", engine: "Ollama", model: "ollama::qwen3", local: true, available: true, signedIn: false }),
      model({ instanceId: "openaiApi", engine: "OpenAI API", model: "gpt-5", access: "api", available: true, signedIn: true }),
    ];

    expect(usableCatalogModels(all, false, []).map((m) => `${m.instanceId}:${m.model}`)).toEqual([
      "claude:claude-sonnet-5",
      "githubCopilot:gpt-6.1-terra",
      "kiro:claude-opus-5.5",
      "ollama:ollama::qwen3",
    ]);

    expect(usableCatalogModels(all, true, [modelKey({ instanceId: "kiro", model: "claude-opus-5.5" })]).map((m) => `${m.instanceId}:${m.model}`)).toEqual([
      "claude:claude-sonnet-5",
      "githubCopilot:gpt-6.1-terra",
      "ollama:ollama::qwen3",
      "openaiApi:gpt-5",
    ]);
  });
});
