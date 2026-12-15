import type { CouncilPreset } from "./council-model";

const keyFor = (threadId: string) => `kerr.council.${threadId}`;

export function readCouncil(threadId: string): CouncilPreset | null {
  try {
    const raw = localStorage.getItem(keyFor(threadId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const preset = parsed as Partial<CouncilPreset>;
    if (typeof preset.id !== "string" || typeof preset.name !== "string") return null;
    if (!Array.isArray(preset.references) || !preset.aggregator) return null;
    return preset as CouncilPreset;
  } catch {
    return null;
  }
}

export function writeCouncil(threadId: string, preset: CouncilPreset | null): void {
  try {
    if (preset) localStorage.setItem(keyFor(threadId), JSON.stringify(preset));
    else localStorage.removeItem(keyFor(threadId));
  } catch {
    // This session only.
  }
}
