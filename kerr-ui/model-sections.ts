// How the Code model picker lays out its sections: favorites, this computer, then subscriptions, then API-key engines
// (billed per token) in a group of their own. Each section shows its first few models and folds the rest behind
// Show more, except while searching or when the model in use sits further down.
import type { CatalogModel } from "./switch-preview";

export const SECTION_PREVIEW = 5;
export type SectionKind = "local" | "subscription" | "other" | "api";
export type Section = { key: string; title: string; kind: SectionKind; models: CatalogModel[] };

export const SECTION_CATEGORY_LABEL: Record<SectionKind, string> = {
  local: "Local · free on this PC",
  subscription: "Subscriptions · included in your plan",
  other: "Custom endpoints",
  api: "API keys · billed per token",
};

export const SECTION_BADGE_LABEL: Record<SectionKind, string> = {
  local: "Local",
  subscription: "Subscription",
  other: "Custom",
  api: "API key",
};

export const sectionKind = (m: Pick<CatalogModel, "local" | "access">): SectionKind =>
  m.local ? "local" : m.access === "subscription" ? "subscription" : m.access === "api" ? "api" : "other";

const ORDER: SectionKind[] = ["local", "subscription", "other", "api"];

/** Engine groups in picker order: this computer first, then subscriptions, your own endpoints, and API keys last. */
export function orderSections(groups: readonly (readonly [string, CatalogModel[]])[]): Section[] {
  return groups
    .map(([title, models], index) => ({ title, models, index, kind: sectionKind(models[0] ?? { local: false }) }))
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.index - b.index)
    .map(({ title, models, kind }) => ({ key: `${kind}:${title}`, title, kind, models }));
}

/** The rows a section shows: all of them while searching or expanded, else the first few plus the model in use. */
export function visibleRows(models: readonly CatalogModel[], opts: { expanded: boolean; searching: boolean; current?: CatalogModel; limit?: number }): CatalogModel[] {
  const limit = opts.limit ?? SECTION_PREVIEW;
  if (opts.expanded || opts.searching || models.length <= limit) return [...models];
  const head = models.slice(0, limit);
  return opts.current && models.includes(opts.current) && !head.includes(opts.current) ? [...head, opts.current] : head;
}

/** Signed-out engines stay out of the picker until they sign in; local models, the model in use and the ChatGPT plan stay. */
export function hiddenWhileSignedOut(m: Pick<CatalogModel, "local" | "signedIn" | "instanceId">, current?: Pick<CatalogModel, "instanceId" | "model">): boolean {
  if (m.local || m.signedIn !== false) return false;
  if (current && current.instanceId === m.instanceId) return false;
  return m.instanceId !== "chatgpt";
}
