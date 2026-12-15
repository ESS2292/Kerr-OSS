// Kerr-wide settings. Billing defaults to subscriptions only: Kerr never runs work on an engine billed per token
// (API keys) unless the person switches that on. Local models and subscription engines are always allowed.
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const BILLING = ["subscriptions-only", "allow-metered"] as const;
export type Billing = (typeof BILLING)[number];
/** `hiddenModels`: `${instanceId}::${model}` keys left out of the Code model picker (OpenCode's Models settings). */
export type KerrSettings = { billing: Billing; hiddenModels: string[] };

export const defaultSettings = (): KerrSettings => ({ billing: "subscriptions-only", hiddenModels: [] });
const modelKeys = (v: unknown): string[] | null => (Array.isArray(v) && v.every((k) => typeof k === "string" && k.length <= 300) ? [...new Set(v as string[])].slice(0, 2000) : null);
const file = (dir: string) => join(dir, "kerr", "settings.json");
const settingsCache = new Map<string, { mtimeMs: number; size: number; value: KerrSettings }>();

export function readSettings(dir: string): KerrSettings {
  const path = file(dir);
  try {
    const st = statSync(path);
    const hit = settingsCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      return { billing: hit.value.billing, hiddenModels: [...hit.value.hiddenModels] };
    }
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<KerrSettings>;
    const value: KerrSettings = {
      billing: BILLING.includes(raw.billing as Billing) ? (raw.billing as Billing) : "subscriptions-only",
      hiddenModels: modelKeys(raw.hiddenModels) ?? [],
    };
    settingsCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, value });
    return { billing: value.billing, hiddenModels: [...value.hiddenModels] };
  } catch {
    settingsCache.delete(path);
    return defaultSettings();
  }
}

export function patchSettings(dir: string, patch: unknown): { ok: true; settings: KerrSettings } | { ok: false; error: string } {
  const next = readSettings(dir);
  const billing = (patch as { billing?: unknown } | null)?.billing;
  if (billing !== undefined) {
    if (!BILLING.includes(billing as Billing)) return { ok: false, error: "Unknown billing setting" };
    next.billing = billing as Billing;
  }
  const hidden = (patch as { hiddenModels?: unknown } | null)?.hiddenModels;
  if (hidden !== undefined) {
    const keys = modelKeys(hidden);
    if (!keys) return { ok: false, error: "hiddenModels must be a list of model keys" };
    next.hiddenModels = keys;
  }
  mkdirSync(join(dir, "kerr"), { recursive: true });
  const path = file(dir);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2));
  renameSync(tmp, path);
  try {
    const st = statSync(path);
    settingsCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, value: { billing: next.billing, hiddenModels: [...next.hiddenModels] } });
  } catch {
    settingsCache.delete(path);
  }
  return { ok: true, settings: next };
}
