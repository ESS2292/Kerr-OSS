// A unified model picker combining Favorites, Effort, and Billing source (Subscriptions / API keys / Local).
// Only engines that are available and signed in (or local) appear here, matching the linked AIs in chat.
import { useEffect, useState } from "react";
import { loadModels } from "./client";
import { loadHiddenModels, modelKey } from "./CodeSettings";
import { loadSettings } from "./org-client";
import type { CatalogModel } from "./switch-preview";
import { orderSections, SECTION_BADGE_LABEL } from "./model-sections";
import { sortProviderModels } from "@/lib/model-priority";

export type ModelPick = { instanceId: string; model: string; effort?: string };

const FAVORITES_KEY = "kerr.modelFavorites.v1";

export function readFavoriteModels(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function toggleFavoriteModel(key: string): string[] {
  const prev = readFavoriteModels();
  const next = prev.includes(key) ? prev.filter((item) => item !== key) : [key, ...prev].slice(0, 20);
  try { localStorage.setItem(FAVORITES_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
  return next;
}

/** Keep only available, signed-in (or local) models that fit the current billing and hidden-model settings,
 * with Free models first for OpenCode and OpenAI-compatible (and NVIDIA right after Free in OpenCode). */
export function usableCatalogModels(models: readonly CatalogModel[], paid: boolean, hidden: readonly string[]): CatalogModel[] {
  const filtered = models.filter((m) => m.available && (m.signedIn || m.local) && (paid || m.access !== "api") && !hidden.includes(modelKey(m)));
  const byInstance = new Map<string, CatalogModel[]>();
  for (const m of filtered) byInstance.set(m.instanceId, [...(byInstance.get(m.instanceId) ?? []), m]);
  const sorted: CatalogModel[] = [];
  for (const [instanceId, group] of byInstance) {
    const sample = group[0]!;
    const ranked = sortProviderModels(
      { instanceId, access: sample.access, driverKind: sample.driverKind, serverKind: sample.serverKind },
      group.map((m) => ({ id: m.model, label: m.label, raw: m })),
    );
    for (const item of ranked) sorted.push(item.raw);
  }
  return sorted;
}

export function ModelSelect({
  value,
  onChange,
  label,
  effort,
  onEffortChange,
}: {
  value: ModelPick | undefined;
  onChange: (pick: ModelPick | null) => void;
  label: string;
  effort?: string;
  onEffortChange?: (effort: string) => void;
}) {
  const [models, setModels] = useState<CatalogModel[]>([]);
  const [paid, setPaid] = useState(false);
  const [hidden, setHidden] = useState<string[]>([]);
  const [favorites, setFavorites] = useState<string[]>(readFavoriteModels);
  useEffect(() => {
    let live = true;
    loadHiddenModels().then((list) => { if (live) setHidden(list); }, () => undefined);
    loadModels().then((list) => { if (live) setModels(list); }, () => undefined);
    loadSettings().then((s) => { if (live) setPaid(s.billing === "allow-metered"); }, () => undefined);
    return () => { live = false; };
  }, []);
  const usable = usableCatalogModels(models, paid, hidden);
  const byEngine = new Map<string, CatalogModel[]>();
  for (const m of usable) byEngine.set(m.engine, [...(byEngine.get(m.engine) ?? []), m]);
  const sections = orderSections([...byEngine.entries()]);
  const key = (m: ModelPick) => `${m.instanceId}\u0000${m.model}`;
  const selectedKey = value ? key(value) : "";
  const selectedCatalog = usable.find((m) => key(m) === selectedKey);
  const favoriteModels = usable.filter((m) => favorites.includes(modelKey(m)));
  const isFav = selectedCatalog ? favorites.includes(modelKey(selectedCatalog)) : false;
  const effortLevels = selectedCatalog?.effortLevels ?? [];

  return (
    <span className="model-select-group">
      <select aria-label={label} className="model-select" value={selectedKey} onChange={(e) => {
        const [instanceId, model] = e.target.value.split("\u0000");
        onChange(e.target.value && instanceId && model ? { instanceId, model, ...(effort ? { effort } : {}) } : null);
      }}>
        <option value="">Bot's own model</option>
        {value && !usable.some((m) => key(m) === selectedKey) && <option value={selectedKey}>{value.model}</option>}
        {favoriteModels.length > 0 && (
          <optgroup label="Favorites">
            {favoriteModels.map((m) => (
              <option key={`fav:${key(m)}`} value={key(m)}>★ {m.label} ({m.engine})</option>
            ))}
          </optgroup>
        )}
        {sections.map((section) => (
          <optgroup key={section.key} label={`${section.title} (${SECTION_BADGE_LABEL[section.kind]})`}>
            {section.models.map((m) => <option key={key(m)} value={key(m)}>{m.label}{m.local ? " · Local" : ""}</option>)}
          </optgroup>
        ))}
      </select>
      {selectedCatalog && (
        <button
          type="button"
          className={`ghost small model-fav-btn${isFav ? " on" : ""}`}
          aria-pressed={isFav}
          aria-label={isFav ? `Remove ${selectedCatalog.label} from favorites` : `Favorite ${selectedCatalog.label}`}
          title={isFav ? "Remove from favorites" : "Pin to favorites"}
          onClick={() => setFavorites(toggleFavoriteModel(modelKey(selectedCatalog)))}
        >
          {isFav ? "★" : "☆"}
        </button>
      )}
      {onEffortChange && effortLevels.length > 0 && (
        <select
          aria-label="Effort"
          className="model-effort-select"
          value={effort ?? ""}
          onChange={(e) => onEffortChange(e.target.value)}
        >
          <option value="">Default effort</option>
          {effortLevels.map((lvl) => <option key={lvl} value={lvl}>{lvl}</option>)}
        </select>
      )}
    </span>
  );
}
