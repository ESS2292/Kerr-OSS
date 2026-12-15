// Zero-overhead runtime memory & speed telemetry + 1-click / background memory trim coordinator.
// Exposed as window.__kerrPerf() and rendered in Settings → App so performance stays measurable.

export type BrainGpuState = "active" | "hibernated" | "2d" | "unmounted";

export interface PerfSnapshot {
  jsHeapUsedMb: number | null;
  jsHeapLimitMb: number | null;
  sseStreams: number;
  mausStoreMounted: boolean;
  brainGpu: BrainGpuState;
  warmTabs: string[];
  warmThreads: number;
  lastTrimAt: number | null;
}

type TrimHandler = () => void;

let brainGpu: BrainGpuState = "unmounted";
let warmTabs: string[] = [];
let warmThreads = 0;
let sseStreams = 0;
let mausStoreGetter: () => boolean = () => false;
let lastTrimAt: number | null = null;
const trimHandlers = new Set<TrimHandler>();
const changeListeners = new Set<() => void>();

function notify(): void {
  for (const fn of changeListeners) fn();
}

export function reportBrainGpu(state: BrainGpuState): void {
  if (brainGpu === state) return;
  brainGpu = state;
  notify();
}

export function reportWarmTabs(tabs: string[]): void {
  warmTabs = tabs;
  notify();
}

export function reportWarmThreads(count: number): void {
  if (warmThreads === count) return;
  warmThreads = count;
  notify();
}

export function reportSseDelta(delta: 1 | -1): void {
  sseStreams = Math.max(0, sseStreams + delta);
  notify();
}

export function registerMausStoreCheck(fn: () => boolean): void {
  mausStoreGetter = fn;
}

export function onTrimMemory(handler: TrimHandler): () => void {
  trimHandlers.add(handler);
  return () => { trimHandlers.delete(handler); };
}

export function subscribePerf(fn: () => void): () => void {
  changeListeners.add(fn);
  return () => { changeListeners.delete(fn); };
}

/** Immediately trims inactive renderer caches, hibernates idle tabs, and releases off-tab 3D WebGL contexts. */
export function trimMemoryNow(): PerfSnapshot {
  for (const handler of trimHandlers) {
    try { handler(); } catch { /* never let one trimmer break others */ }
  }
  lastTrimAt = Date.now();
  notify();
  return getPerfSnapshot();
}

export function getPerfSnapshot(): PerfSnapshot {
  const mem = typeof performance !== "undefined"
    ? (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory
    : undefined;
  return {
    jsHeapUsedMb: mem ? Math.round((mem.usedJSHeapSize / (1024 * 1024)) * 10) / 10 : null,
    jsHeapLimitMb: mem ? Math.round((mem.jsHeapSizeLimit / (1024 * 1024)) * 10) / 10 : null,
    sseStreams: sseStreams + (mausStoreGetter() ? 1 : 0),
    mausStoreMounted: mausStoreGetter(),
    brainGpu,
    warmTabs: [...warmTabs],
    warmThreads,
    lastTrimAt,
  };
}

if (typeof window !== "undefined") {
  (window as unknown as { __kerrPerf?: () => PerfSnapshot; __kerrTrim?: () => PerfSnapshot }).__kerrPerf = getPerfSnapshot;
  (window as unknown as { __kerrTrim?: () => PerfSnapshot }).__kerrTrim = trimMemoryNow;
}
