// Top-5 pinned favorite models bound to Alt+1..5 inside the composer.

export type PinnedModel = {
  instanceId: string;
  model: string;
  label: string;
  effort?: string;
};

export const MAX_PINNED_MODELS = 5;
const PINNED_MODELS_KEY = "kerr.pinnedModels.v1";

function samePin(a: Pick<PinnedModel, "instanceId" | "model">, b: Pick<PinnedModel, "instanceId" | "model">): boolean {
  return a.instanceId === b.instanceId && a.model === b.model;
}

export function loadPinnedModels(): PinnedModel[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = JSON.parse(localStorage.getItem(PINNED_MODELS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (x): x is PinnedModel =>
          Boolean(x) &&
          typeof (x as PinnedModel).instanceId === "string" &&
          typeof (x as PinnedModel).model === "string" &&
          typeof (x as PinnedModel).label === "string",
      )
      .slice(0, MAX_PINNED_MODELS);
  } catch {
    return [];
  }
}

function savePinnedModels(items: PinnedModel[]): PinnedModel[] {
  const capped = items.slice(0, MAX_PINNED_MODELS);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(PINNED_MODELS_KEY, JSON.stringify(capped));
    }
  } catch {
    // Ignore storage failures.
  }
  return capped;
}

export function isModelPinned(pin: Pick<PinnedModel, "instanceId" | "model">, list = loadPinnedModels()): boolean {
  return list.some((p) => samePin(p, pin));
}

export function togglePinModel(pin: PinnedModel): { pinned: boolean; list: PinnedModel[] } {
  const current = loadPinnedModels();
  if (isModelPinned(pin, current)) {
    const next = savePinnedModels(current.filter((p) => !samePin(p, pin)));
    return { pinned: false, list: next };
  }
  const next = savePinnedModels([...current, pin].slice(-MAX_PINNED_MODELS));
  return { pinned: true, list: next };
}

export function pinnedModelAtSlot(slotOneBased: number, list = loadPinnedModels()): PinnedModel | null {
  if (!Number.isInteger(slotOneBased) || slotOneBased < 1 || slotOneBased > MAX_PINNED_MODELS) return null;
  return list[slotOneBased - 1] ?? null;
}
