export interface Signal {
  id: string;
  title: string;
  url: string;
  source: string;
  publishedAt: string;
  score?: number;
}

export interface SignalScan {
  signals: Signal[];
  scannedAt: number;
  lastSuccessfulAt?: number;
  sources?: { name: string; available: boolean }[];
  showingPrevious?: boolean;
}

export type SignalFreshness = Pick<SignalScan, "scannedAt" | "lastSuccessfulAt" | "sources" | "showingPrevious">;
const FRESHNESS_KEY = "kerr.signalsFreshness.v1";
let freshness: SignalFreshness | null = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(FRESHNESS_KEY) ?? "null") as Partial<SignalFreshness> | null;
    if (!saved || typeof saved.scannedAt !== "number" || !Number.isFinite(saved.scannedAt)) return null;
    const sources = Array.isArray(saved.sources) ? saved.sources.filter(source =>
      typeof source?.name === "string" && typeof source.available === "boolean") : undefined;
    return { scannedAt: saved.scannedAt, lastSuccessfulAt: typeof saved.lastSuccessfulAt === "number" ? saved.lastSuccessfulAt : undefined,
      sources, showingPrevious: saved.showingPrevious === true };
  } catch { return null; }
})();
let scanVersion = 0;
const freshnessListeners = new Set<() => void>();
export const readSignalFreshness = () => freshness;
export function watchSignalFreshness(onChange: () => void): () => void {
  freshnessListeners.add(onChange);
  return () => { freshnessListeners.delete(onChange); };
}

function updateFreshness(next: SignalFreshness) {
  freshness = next;
  try { localStorage.setItem(FRESHNESS_KEY, JSON.stringify(next)); } catch { /* this window only */ }
  for (const notify of freshnessListeners) notify();
}

export async function scanSignals(query: string): Promise<SignalScan> {
  const version = ++scanVersion;
  try {
    const scan = await requestSignals(query);
    if (version === scanVersion) {
      const { scannedAt, sources, lastSuccessfulAt, showingPrevious } = scan;
      const lastComplete = lastSuccessfulAt ?? (!sources?.some(source => !source.available) && !showingPrevious ? scannedAt : undefined);
      updateFreshness({ scannedAt, sources, lastSuccessfulAt: lastComplete, showingPrevious });
    }
    return scan;
  } catch (error) {
    if (version === scanVersion) {
      const verified = freshness?.lastSuccessfulAt;
      updateFreshness({ scannedAt: Date.now(), sources: [{ name: "Signals", available: false }], lastSuccessfulAt: verified, showingPrevious: Boolean(verified) });
    }
    throw error;
  }
}

async function requestSignals(query: string): Promise<SignalScan> {
  const response = await fetch(`/api/kerr/signals?q=${encodeURIComponent(query)}`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body: unknown = await response.json().catch(() => null);
  if (Array.isArray(body)) return { signals: body as Signal[], scannedAt: Date.now() };
  if (body && typeof body === "object") {
    const payload = body as Partial<SignalScan>;
    return {
      signals: Array.isArray(payload.signals) ? payload.signals as Signal[] : [],
      scannedAt: typeof payload.scannedAt === "number" ? payload.scannedAt : Date.now(),
      ...(typeof payload.lastSuccessfulAt === "number" ? { lastSuccessfulAt: payload.lastSuccessfulAt } : {}),
      ...(Array.isArray(payload.sources) ? { sources: payload.sources } : {}),
      ...(payload.showingPrevious === true ? { showingPrevious: true } : {}),
    };
  }
  return { signals: [], scannedAt: Date.now() };
}
