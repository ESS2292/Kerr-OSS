// Project health over time: every time Kerr runs a project's checks, the result is kept here (the last 12 per project,
// in the server's "health" store), so the Code sidebar can show a pass/fail trend next to each project.
import { useSyncExternalStore } from "react";
import { projectKey } from "./ux-more";

export type HealthMark = { at: number; ok: boolean };
type Health = Record<string, HealthMark[]>;

let health: Health = {};
let loaded = false;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

async function load(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const res = await fetch("/api/kerr/ops/store?name=health");
    const body = (await res.json()) as { value?: Health | null };
    if (body.value && typeof body.value === "object") { health = body.value; emit(); }
  } catch { loaded = false; }
}

/** Adds one check result for the project that owns this folder (worktrees count for their project). */
export function recordHealth(cwd: string, ok: boolean, at = Date.now()): void {
  const key = projectKey(cwd);
  health = { ...health, [key]: [...(health[key] ?? []), { at, ok }].slice(-12) };
  emit();
  void fetch("/api/kerr/ops/store?name=health", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value: health }) }).catch(() => undefined);
}

export function healthOf(cwd: string): HealthMark[] {
  return health[projectKey(cwd)] ?? [];
}

export function useHealth(): Health {
  return useSyncExternalStore((l) => { listeners.add(l); void load(); return () => listeners.delete(l); }, () => health);
}
