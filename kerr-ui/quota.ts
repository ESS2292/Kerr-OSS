// Engines out of quota: their models stay listed but greyed, with when they come back. The server's limit clock knows
// (a refusal from the engine, or its usage meter at 100%); this reads its report without pulling MausBot's store/i18n.
import { useEffect, useState } from "react";

export type QuotaLimit = { engine: string; blocked: boolean; resetsAt: number | null };
export type Out = { until: number | null };

const POLL_MS = 60_000;
let cached: { checkedAt: number; engines: QuotaLimit[] } | null = null;
let inflight: Promise<void> | null = null;
const listeners = new Set<(engines: QuotaLimit[]) => void>();
let pollTimer: ReturnType<typeof setInterval> | null = null;

function fetchLimits(): Promise<void> {
  inflight ??= fetch("/api/limit-resets", { credentials: "same-origin" })
    .then((r) => (r.ok ? (r.json() as Promise<{ checkedAt?: number; engines?: QuotaLimit[] }>) : null))
    .then((data) => {
      if (!data) return;
      cached = { checkedAt: data.checkedAt ?? Date.now(), engines: Array.isArray(data.engines) ? data.engines : [] };
      for (const fn of listeners) fn(cached.engines);
    })
    .catch(() => undefined)
    .finally(() => { inflight = null; });
  return inflight;
}

/** Lightweight engine-limit hook: only polls while `active` is true (e.g. while ModelSwitcher is open). */
export function useEngineLimits(active = true): QuotaLimit[] {
  const [engines, setEngines] = useState<QuotaLimit[]>(() => cached?.engines ?? []);
  useEffect(() => {
    if (!active) return;
    listeners.add(setEngines);
    if (cached) setEngines(cached.engines);
    if (!cached || Date.now() - cached.checkedAt >= POLL_MS) void fetchLimits();
    if (!pollTimer) {
      pollTimer = setInterval(() => {
        if (typeof document !== "undefined" && document.hidden) return;
        void fetchLimits();
      }, POLL_MS);
    }
    return () => {
      listeners.delete(setEngines);
      if (!listeners.size && pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };
  }, [active]);
  return engines;
}

/** A clock time today, or a weekday and time further out. */
export function resetTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  const sameDay = date.toDateString() === new Date(now).toDateString();
  return date.toLocaleString(
    undefined,
    sameDay ? { hour: "numeric", minute: "2-digit" } : { weekday: "short", hour: "numeric", minute: "2-digit" },
  );
}

export function outOfQuota(limits: readonly QuotaLimit[], instanceId: string | undefined, now = Date.now()): Out | null {
  const limit = limits.find((l) => l.engine === instanceId);
  if (!limit?.blocked) return null;
  if (limit.resetsAt !== null && limit.resetsAt <= now) return null;
  return { until: limit.resetsAt };
}

export function quotaNote(out: Out, now = Date.now()): string {
  return out.until === null ? "Out of quota" : `Out of quota until ${resetTime(out.until, now)}`;
}
