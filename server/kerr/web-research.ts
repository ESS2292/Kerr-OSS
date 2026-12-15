// Live web source retrieval for Kerr Chats' Web Research council mode.
// Uses Brave Search if BRAVE_SEARCH_API_KEY is present, otherwise zero-key DuckDuckGo HTML with Wikipedia fallback.
// Security: only public http(s) URLs are kept; private/loopback hosts are rejected.

export interface WebSource {
  id: string;
  title: string;
  url: string;
  domain: string;
  snippet: string;
}

const DEFAULT_TIMEOUT_MS = 8_000;
const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.0\.0\.0|\[::1\])/i;

function decodeHtml(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/\s+/g, " ")
    .trim();
}

export function cleanPublicUrl(raw: string): { url: string; domain: string } | null {
  let candidate = raw.trim();
  if (!candidate) return null;
  // Unwrap DuckDuckGo redirect links (`//duckduckgo.com/l/?uddg=https%3A%2F%2F...`).
  if (candidate.startsWith("//")) candidate = `https:${candidate}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.hostname.endsWith("duckduckgo.com") && parsed.searchParams.has("uddg")) {
      const unwrapped = parsed.searchParams.get("uddg");
      if (unwrapped) candidate = unwrapped;
    }
    const finalUrl = new URL(candidate);
    if (finalUrl.protocol !== "https:" && finalUrl.protocol !== "http:") return null;
    if (!finalUrl.hostname || PRIVATE_HOST.test(finalUrl.hostname)) return null;
    return { url: finalUrl.toString(), domain: finalUrl.hostname.replace(/^www\./, "") };
  } catch {
    return null;
  }
}

export function parseDuckDuckGoHtml(html: string, limit = 6): WebSource[] {
  const out: WebSource[] = [];
  const seen = new Set<string>();
  // Match result anchors + optional following snippet blocks in DDG's HTML layout.
  const blocks = html.split(/class="result\b/);
  for (const block of blocks.slice(1)) {
    if (out.length >= limit) break;
    const linkMatch = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block)
      ?? /<a[^>]*href="([^"]+)"[^>]*class="result__a"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!linkMatch) continue;
    const cleaned = cleanPublicUrl(decodeHtml(linkMatch[1]!));
    if (!cleaned || seen.has(cleaned.url)) continue;
    const title = decodeHtml(linkMatch[2]!).slice(0, 140);
    if (!title) continue;
    const snipMatch = /class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i.exec(block);
    const snippet = snipMatch ? decodeHtml(snipMatch[1]!).slice(0, 320) : "";
    seen.add(cleaned.url);
    out.push({ id: `W${out.length + 1}`, title, url: cleaned.url, domain: cleaned.domain, snippet });
  }
  return out;
}

async function searchBrave(query: string, apiKey: string, limit: number, fetchFn: typeof fetch, timeoutMs: number): Promise<WebSource[]> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`;
  const res = await fetchFn(url, {
    headers: { accept: "application/json", "x-subscription-token": apiKey },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { web?: { results?: Array<{ title?: string; url?: string; description?: string }> } };
  const out: WebSource[] = [];
  const seen = new Set<string>();
  for (const item of data.web?.results ?? []) {
    if (out.length >= limit) break;
    const cleaned = cleanPublicUrl(String(item.url ?? ""));
    if (!cleaned || seen.has(cleaned.url)) continue;
    const title = decodeHtml(String(item.title ?? "")).slice(0, 140);
    if (!title) continue;
    seen.add(cleaned.url);
    out.push({
      id: `W${out.length + 1}`,
      title,
      url: cleaned.url,
      domain: cleaned.domain,
      snippet: decodeHtml(String(item.description ?? "")).slice(0, 320),
    });
  }
  return out;
}

async function searchDuckDuckGo(query: string, limit: number, fetchFn: typeof fetch, timeoutMs: number): Promise<WebSource[]> {
  const res = await fetchFn(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    headers: {
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
      accept: "text/html,application/xhtml+xml",
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return [];
  return parseDuckDuckGoHtml(await res.text(), limit);
}

async function searchWikipedia(query: string, limit: number, fetchFn: typeof fetch, timeoutMs: number): Promise<WebSource[]> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${limit}&format=json`;
  const res = await fetchFn(url, {
    headers: { accept: "application/json", "user-agent": "KerrDesktop/1.0" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { query?: { search?: Array<{ title?: string; snippet?: string }> } };
  const out: WebSource[] = [];
  for (const hit of data.query?.search ?? []) {
    if (out.length >= limit) break;
    const title = decodeHtml(String(hit.title ?? "")).slice(0, 140);
    if (!title) continue;
    const pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, "_"))}`;
    out.push({
      id: `W${out.length + 1}`,
      title,
      url: pageUrl,
      domain: "en.wikipedia.org",
      snippet: decodeHtml(String(hit.snippet ?? "")).slice(0, 320),
    });
  }
  return out;
}

export async function searchWebSources(
  query: string,
  opts: { limit?: number; fetchFn?: typeof fetch; timeoutMs?: number; env?: Record<string, string | undefined> } = {},
): Promise<WebSource[]> {
  const clean = query.replace(/\s+/g, " ").trim().slice(0, 240);
  if (!clean) return [];
  const limit = Math.min(8, Math.max(1, opts.limit ?? 6));
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env = opts.env ?? process.env;

  const braveKey = env.BRAVE_SEARCH_API_KEY?.trim();
  if (braveKey) {
    try {
      const hits = await searchBrave(clean, braveKey, limit, fetchFn, timeoutMs);
      if (hits.length) return hits;
    } catch { /* fall through */ }
  }
  try {
    const hits = await searchDuckDuckGo(clean, limit, fetchFn, timeoutMs);
    if (hits.length) return hits;
  } catch { /* fall through */ }
  try {
    return await searchWikipedia(clean, Math.min(4, limit), fetchFn, timeoutMs);
  } catch {
    return [];
  }
}
