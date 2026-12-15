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
  sources?: { name: "HN" | "GitHub"; available: boolean }[];
  showingPrevious?: boolean;
}

const HN_SEARCH_URL = "https://hn.algolia.com/api/v1/search_by_date";
const GITHUB_SEARCH_URL = "https://api.github.com/search/repositories";
const SOURCE_TIMEOUT_MS = 8_000;
const CACHE_MS = 15 * 60_000;
const MAX_SIGNALS = 12;

type CacheEntry = SignalScan & { expiresAt: number };

const cache = new Map<string, CacheEntry>();

function cleanText(value: unknown, max = 240): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function cleanHttpUrl(value: unknown): string | null {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function timestamp(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function fetchJson(url: string, fetchFn: typeof fetch): Promise<unknown | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Signal source timed out"));
    }, SOURCE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      fetchFn(url, {
        headers: { accept: "application/json", "user-agent": "KerrDesktop/1.0" },
        signal: controller.signal,
      }).then(response => response.ok === false ? null : response.json()),
      timeout,
    ]);
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function normalizeHn(payload: unknown): Signal[] {
  if (!payload || typeof payload !== "object") return [];
  const hits = (payload as { hits?: unknown }).hits;
  if (!Array.isArray(hits)) return [];
  const signals: Signal[] = [];
  for (const value of hits) {
    if (!value || typeof value !== "object") continue;
    const hit = value as Record<string, unknown>;
    const url = cleanHttpUrl(hit.url);
    const title = cleanText(hit.title);
    if (!url || !title) continue;
    const objectId = cleanText(hit.objectID, 80) || url;
    const signal: Signal = {
      id: `hn:${objectId}`,
      title,
      url,
      source: "HN",
      publishedAt: cleanText(hit.created_at, 80),
    };
    const score = finiteNumber(hit.points);
    if (score !== undefined) signal.score = score;
    signals.push(signal);
  }
  return signals;
}

function normalizeGithub(payload: unknown): Signal[] {
  if (!payload || typeof payload !== "object") return [];
  const items = (payload as { items?: unknown }).items;
  if (!Array.isArray(items)) return [];
  const signals: Signal[] = [];
  for (const value of items) {
    if (!value || typeof value !== "object") continue;
    const repo = value as Record<string, unknown>;
    const url = cleanHttpUrl(repo.html_url);
    const title = cleanText(repo.full_name) || cleanText(repo.name);
    if (!url || !title) continue;
    const repoId = finiteNumber(repo.id);
    const signal: Signal = {
      id: `github:${repoId ?? url}`,
      title,
      url,
      source: "GitHub",
      publishedAt: cleanText(repo.pushed_at, 80) || cleanText(repo.updated_at, 80),
    };
    const score = finiteNumber(repo.stargazers_count);
    if (score !== undefined) signal.score = score;
    signals.push(signal);
  }
  return signals;
}

function mergeSignals(groups: Signal[][]): Signal[] {
  const ordered = groups.flat().sort((a, b) =>
    timestamp(b.publishedAt) - timestamp(a.publishedAt) || a.id.localeCompare(b.id));
  const seen = new Set<string>();
  const signals: Signal[] = [];
  for (const signal of ordered) {
    if (seen.has(signal.url)) continue;
    seen.add(signal.url);
    signals.push(signal);
    if (signals.length === MAX_SIGNALS) break;
  }
  return signals;
}

async function scanSources(query: string, fetchFn: typeof fetch): Promise<Pick<SignalScan, "signals"> & { sources: NonNullable<SignalScan["sources"]> }> {
  const clean = query.replace(/\s+/g, " ").trim();
  if (!clean) return { signals: [], sources: [] };
  const encoded = encodeURIComponent(clean);
  const hnUrl = `${HN_SEARCH_URL}?query=${encoded}&tags=story&hitsPerPage=20`;
  const githubUrl = `${GITHUB_SEARCH_URL}?q=${encoded}&sort=updated&order=desc&per_page=20`;
  const [hn, github] = await Promise.all([
    fetchJson(hnUrl, fetchFn),
    fetchJson(githubUrl, fetchFn),
  ]);
  const hnAvailable = Array.isArray((hn as { hits?: unknown } | null)?.hits);
  const ghAvailable = Array.isArray((github as { items?: unknown } | null)?.items);
  return {
    signals: mergeSignals([normalizeHn(hn), normalizeGithub(github)]),
    sources: [{ name: "HN", available: hnAvailable }, { name: "GitHub", available: ghAvailable }],
  };
}

export async function fetchSignals(query: string, fetchFn: typeof fetch = fetch): Promise<Signal[]> {
  return (await scanSources(query, fetchFn)).signals;
}

export async function getSignals(query: string, fetchFn: typeof fetch = fetch): Promise<SignalScan> {
  const clean = query.replace(/\s+/g, " ").trim();
  if (!clean) return { signals: [], scannedAt: Date.now() };
  const cached = cache.get(clean);
  if (cached && cached.expiresAt > Date.now()) {
    const { expiresAt: _expiresAt, ...scan } = cached;
    return scan;
  }
  const { sources, signals } = await scanSources(clean, fetchFn);
  const scannedAt = Date.now();
  if (sources.every(source => source.available)) {
    const scan = { signals, sources, scannedAt, lastSuccessfulAt: scannedAt };
    cache.set(clean, { ...scan, expiresAt: scannedAt + CACHE_MS });
    return scan;
  }
  return {
    signals: signals.length ? signals : cached?.signals ?? [],
    sources,
    scannedAt,
    lastSuccessfulAt: cached?.scannedAt,
    showingPrevious: signals.length === 0 && Boolean(cached?.signals.length),
  };
}

export function clearSignalCache(): void {
  cache.clear();
}
