// The Brain over a day: Kerr samples who is working once a minute while it is open and keeps the last 24 hours in this
// window's storage. The scrubber under the Brain draws it as a heat strip and can replay any moment of it.
import type { Session } from "./client";

export type Sample = { t: number; run: Record<string, number>; need: string[] };
const KEY = "kerr.activity";
export const DAY = 24 * 60 * 60 * 1000;

export function sampleOf(sessions: readonly Session[], now = Date.now()): Sample {
  const run: Record<string, number> = {};
  const need = new Set<string>();
  for (const s of sessions) {
    if (s.state === "running") run[s.profileId] = (run[s.profileId] ?? 0) + 1;
    else if (s.state === "needs-you") need.add(s.profileId);
  }
  return { t: now, run, need: [...need] };
}

/** Adds a sample, at most one a minute, and drops anything older than a day. */
export function addSample(list: readonly Sample[], sample: Sample): Sample[] {
  const kept = list.filter((x) => sample.t - x.t < DAY);
  const last = kept.at(-1);
  if (last && sample.t - last.t < 55_000) return kept;
  return [...kept, sample];
}

let samplesCache: Sample[] | null = null;
let samplesBound = false;
function bindSamplesStorage(): void {
  if (samplesBound || typeof window === "undefined") return;
  samplesBound = true;
  window.addEventListener("storage", (e) => {
    if (e.key === null || e.key === KEY) samplesCache = null;
  });
}

export function loadSamples(): Sample[] {
  bindSamplesStorage();
  if (samplesCache) return samplesCache;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    samplesCache = Array.isArray(raw) ? (raw as Sample[]) : [];
  } catch { samplesCache = []; }
  return samplesCache;
}
export function saveSamples(list: readonly Sample[]): void {
  samplesCache = [...list];
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage full or unavailable */ }
}

/** The day as `count` bins ending now: how many sessions were working (on average) and whether anything needed you. */
export function heat(list: readonly Sample[], now = Date.now(), count = 96): { level: number; alert: boolean }[] {
  const span = DAY / count;
  const bins = Array.from({ length: count }, () => ({ sum: 0, n: 0, alert: false }));
  for (const x of list) {
    const i = Math.floor((x.t - (now - DAY)) / span);
    if (i < 0 || i >= count) continue;
    bins[i]!.sum += Object.values(x.run).reduce((a, b) => a + b, 0);
    bins[i]!.n++;
    if (x.need.length) bins[i]!.alert = true;
  }
  return bins.map((b) => ({ level: b.n ? b.sum / b.n : 0, alert: b.alert }));
}

/** The sample nearest a moment, within ten minutes; null when Kerr was closed then. */
export function sampleAt(list: readonly Sample[], at: number): Sample | null {
  let best: Sample | null = null;
  for (const x of list) if (!best || Math.abs(x.t - at) < Math.abs(best.t - at)) best = x;
  return best && Math.abs(best.t - at) <= 10 * 60_000 ? best : null;
}
