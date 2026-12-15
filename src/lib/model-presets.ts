import { favoriteKey } from "./favorite-models";

export const MODEL_PRESETS_KEY = "omb-model-presets";

export interface ModelPreset {
  /** Reasoning effort for this model, when the engine offers levels. */
  effort?: string;
  /** A model variant row, such as a priority tier id. */
  variant?: string;
}

export type ModelPresets = Record<string, ModelPreset>;

function cleanText(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.trim() && value.length <= max ? value.trim() : undefined;
}

function cleanPreset(value: unknown): ModelPreset | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const effort = cleanText(record.effort, 32);
  const variant = cleanText(record.variant, 80);
  if (!effort && !variant) return null;
  return { ...(effort ? { effort } : {}), ...(variant ? { variant } : {}) };
}

function validKey(key: string): boolean {
  const at = key.indexOf("\n");
  return at > 0 && at < key.length - 1;
}

/** Per-device model presets. Malformed values are ignored rather than reaching a session. */
export function loadModelPresets(): ModelPresets {
  try {
    const raw = JSON.parse(localStorage.getItem(MODEL_PRESETS_KEY) ?? "{}") as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const presets: ModelPresets = {};
    for (const [key, value] of Object.entries(raw)) {
      if (!validKey(key)) continue;
      const preset = cleanPreset(value);
      if (preset) presets[key] = preset;
    }
    return presets;
  } catch {
    return {};
  }
}

/** Saves a preset, or removes it when `preset` is null. Never changes the engine default. */
export function saveModelPreset(instanceId: string, model: string, preset: ModelPreset | null): ModelPresets {
  const key = favoriteKey(instanceId, model);
  if (!validKey(key)) return loadModelPresets();
  const next = loadModelPresets();
  const clean = preset ? cleanPreset(preset) : null;
  if (clean) next[key] = clean;
  else delete next[key];
  try { localStorage.setItem(MODEL_PRESETS_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
  return next;
}

export function modelPresetFor(presets: ModelPresets, instanceId: string, model: string): ModelPreset | null {
  const preset = presets[favoriteKey(instanceId, model)];
  return preset ? { ...preset } : null;
}

/** Favorites in the user's starring order, across every engine. */
export function favoriteModelsFor<T extends { instanceId: string; model: string }>(
  options: readonly T[],
  starred: ReadonlySet<string>,
): T[] {
  const byKey = new Map<string, T>();
  for (const option of options) {
    const key = favoriteKey(option.instanceId, option.model);
    if (!byKey.has(key)) byKey.set(key, option);
  }
  const favorites: T[] = [];
  for (const key of [...starred].reverse()) {
    const found = byKey.get(key);
    if (found) favorites.push(found);
  }
  return favorites;
}