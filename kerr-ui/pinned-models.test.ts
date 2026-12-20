import { beforeEach, describe, expect, it } from "vitest";
import {
  isModelPinned,
  loadPinnedModels,
  MAX_PINNED_MODELS,
  pinnedModelAtSlot,
  togglePinModel,
} from "./pinned-models";

function installMemoryStorage() {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, String(v)),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    },
  });
}

beforeEach(() => {
  installMemoryStorage();
});

describe("pinned favorite models (slots 1-5)", () => {
  it("pins, unpins, enforces the 5-slot cap, and resolves 1-based slots", () => {
    for (let i = 1; i <= 6; i++) {
      togglePinModel({ instanceId: `eng-${i}`, model: `model-${i}`, label: `Model ${i}` });
    }
    const list = loadPinnedModels();
    expect(list.length).toBe(MAX_PINNED_MODELS);
    // Oldest slot rolled off so latest 5 remain.
    expect(list[0]?.model).toBe("model-2");
    expect(pinnedModelAtSlot(1, list)?.model).toBe("model-2");
    expect(pinnedModelAtSlot(5, list)?.model).toBe("model-6");
    expect(pinnedModelAtSlot(6, list)).toBeNull();
    expect(isModelPinned({ instanceId: "eng-3", model: "model-3" }, list)).toBe(true);

    const removed = togglePinModel({ instanceId: "eng-3", model: "model-3", label: "Model 3" });
    expect(removed.pinned).toBe(false);
    expect(isModelPinned({ instanceId: "eng-3", model: "model-3" }, removed.list)).toBe(false);
  });
});
