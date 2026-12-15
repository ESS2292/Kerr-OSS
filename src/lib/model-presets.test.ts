import { beforeEach, describe, expect, it, vi } from "vitest";
import { favoriteModelsFor, loadModelPresets, modelPresetFor, MODEL_PRESETS_KEY, saveModelPreset } from "./model-presets";

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
});

describe("model presets", () => {
  it("saves and reads effort per exact engine and model", () => {
    saveModelPreset("claude", "sonnet", { effort: "high" });
    saveModelPreset("claude", "opus", { effort: "max" });
    expect(modelPresetFor(loadModelPresets(), "claude", "sonnet")).toEqual({ effort: "high" });
    expect(modelPresetFor(loadModelPresets(), "claude", "opus")).toEqual({ effort: "max" });
    expect(modelPresetFor(loadModelPresets(), "codex", "sonnet")).toBeNull();
  });

  it("ignores malformed storage and invalid fields", () => {
    localStorage.setItem(MODEL_PRESETS_KEY, JSON.stringify({
      "claude\nsonnet": { effort: "high", extra: "drop me" },
      "claude\nopus": { effort: "" },
      "bad-key": { effort: "low" },
    }));
    expect(loadModelPresets()).toEqual({ "claude\nsonnet": { effort: "high" } });
    localStorage.setItem(MODEL_PRESETS_KEY, "not json");
    expect(loadModelPresets()).toEqual({});
  });

  it("removes a preset with null", () => {
    saveModelPreset("claude", "sonnet", { effort: "high" });
    saveModelPreset("claude", "sonnet", null);
    expect(loadModelPresets()).toEqual({});
  });

  it("lists favorites across engines without duplicates", () => {
    const rows = [
      { instanceId: "claude", model: "sonnet", label: "Sonnet" },
      { instanceId: "codex", model: "gpt-5", label: "GPT-5" },
      { instanceId: "claude", model: "opus", label: "Opus" },
    ];
    const starred = new Set(["claude\nopus", "codex\ngpt-5"]);
    expect(favoriteModelsFor(rows, starred).map((row) => row.label)).toEqual(["GPT-5", "Opus"]);
  });
});