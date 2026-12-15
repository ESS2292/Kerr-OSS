import { afterEach, describe, expect, it, vi } from "vitest";
import { clearSignalCache, fetchSignals, getSignals, type Signal } from "./signals.ts";

const HN_URL = "https://hn.algolia.com/api/v1/search_by_date";
const GITHUB_URL = "https://api.github.com/search/repositories";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function hnHit(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    objectID: "hn-1",
    title: "A fresh agent runtime",
    url: "https://example.com/agent-runtime",
    points: 42,
    created_at: "2026-12-07T12:00:00.000Z",
    ...overrides,
  };
}

function githubRepo(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 101,
    full_name: "acme/signal-kit",
    html_url: "https://github.com/acme/signal-kit",
    stargazers_count: 321,
    pushed_at: "2026-12-07T13:00:00.000Z",
    ...overrides,
  };
}

function fakeSources(hn: unknown, github: unknown): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith(HN_URL)) return jsonResponse(hn);
    if (url.startsWith(GITHUB_URL)) return jsonResponse(github);
    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;
}

afterEach(() => {
  clearSignalCache();
  vi.restoreAllMocks();
});

describe("signal retrieval", () => {
  it("normalizes HN Algolia and GitHub repositories newest first", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.startsWith(HN_URL)) return jsonResponse({ hits: [hnHit()] });
      return jsonResponse({ items: [githubRepo()] });
    }) as typeof fetch;

    const signals = await fetchSignals("AI agents", fetchFn);

    expect(calls.map((call) => call.url)).toEqual([
      `${HN_URL}?query=AI%20agents&tags=story&hitsPerPage=20`,
      `${GITHUB_URL}?q=AI%20agents&sort=updated&order=desc&per_page=20`,
    ]);
    expect(calls.every((call) => call.init?.signal instanceof AbortSignal)).toBe(true);
    expect(signals).toEqual([
      {
        id: "github:101",
        title: "acme/signal-kit",
        url: "https://github.com/acme/signal-kit",
        source: "GitHub",
        publishedAt: "2026-12-07T13:00:00.000Z",
        score: 321,
      },
      {
        id: "hn:hn-1",
        title: "A fresh agent runtime",
        url: "https://example.com/agent-runtime",
        source: "HN",
        publishedAt: "2026-12-07T12:00:00.000Z",
        score: 42,
      },
    ]);
  });

  it("drops invalid URLs and deduplicates the same URL across sources", async () => {
    const fetchFn = fakeSources(
      {
        hits: [
          hnHit({ objectID: "bad", title: "Bad protocol", url: "file:///etc/passwd" }),
          hnHit({ objectID: "dupe", title: "HN duplicate", url: "https://github.com/acme/signal-kit" }),
          hnHit({ objectID: "relative", title: "Relative URL", url: "/local" }),
        ],
      },
      { items: [githubRepo()] },
    );

    const signals = await fetchSignals("duplicates", fetchFn);

    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ id: "github:101", title: "acme/signal-kit" });
    expect(signals.every((signal) => /^https?:\/\//.test(signal.url))).toBe(true);
  });

  it("keeps the healthy source when the other fails", async () => {
    const hnOnly = (async (input: string | URL | Request) => {
      if (String(input).startsWith(GITHUB_URL)) throw new Error("GitHub unavailable");
      return jsonResponse({ hits: [hnHit()] });
    }) as typeof fetch;

    await expect(fetchSignals("resilient", hnOnly)).resolves.toHaveLength(1);

    const githubOnly = (async (input: string | URL | Request) => {
      if (String(input).startsWith(HN_URL)) return new Response("no", { status: 503 });
      return jsonResponse({ items: [githubRepo()] });
    }) as typeof fetch;

    await expect(fetchSignals("resilient", githubOnly)).resolves.toMatchObject([
      { source: "GitHub", title: "acme/signal-kit" },
    ]);
  });

  it("caps the combined feed at 12 signals", async () => {
    const hits = Array.from({ length: 16 }, (_, index) => hnHit({
      objectID: `hn-${index}`,
      title: `Story ${index}`,
      url: `https://example.com/story-${index}`,
      created_at: new Date(Date.UTC(2026, 11, 7, 12, index)).toISOString(),
    }));
    const fetchFn = fakeSources({ hits }, { items: [] });

    const signals = await fetchSignals("many", fetchFn);

    expect(signals).toHaveLength(12);
    expect(signals[0]!.title).toBe("Story 15");
    expect(signals[11]!.title).toBe("Story 4");
  });

  it("returns an empty scan with scannedAt when both sources fail", async () => {
    const failing = (async () => {
      throw new Error("offline");
    }) as typeof fetch;

    const scan = await getSignals("offline", failing);

    expect(scan.signals).toEqual([]);
    expect(scan.sources).toEqual([{ name: "HN", available: false }, { name: "GitHub", available: false }]);
    expect(typeof scan.scannedAt).toBe("number");
  });

  it("keeps the last good result through a failed scan and retries failed sources", async () => {
    let time = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => time);
    const healthy = fakeSources({ hits: [hnHit()] }, { items: [] });
    const first = await getSignals("repeat topic", healthy);
    time += 15 * 60_000;
    const down = vi.fn(async () => new Response(null, { status: 429 }));
    const retry = await getSignals("repeat topic", down);
    expect(retry).toMatchObject({ signals: first.signals, lastSuccessfulAt: first.scannedAt, showingPrevious: true });
    await getSignals("repeat topic", down);
    expect(down).toHaveBeenCalledTimes(4);
  });

  it("caches each query for 15 minutes and clears on demand", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const fetchFn = vi.fn(fakeSources({ hits: [hnHit()] }, { items: [githubRepo()] }));

    const first = await getSignals("ai", fetchFn);
    now += 15 * 60_000 - 1;
    const cached = await getSignals("ai", fetchFn);

    expect(cached).toEqual(first);
    expect(fetchFn).toHaveBeenCalledTimes(2);

    now += 1;
    const refreshed = await getSignals("ai", fetchFn);
    expect(refreshed).not.toBe(first);
    expect(fetchFn).toHaveBeenCalledTimes(4);

    clearSignalCache();
    await getSignals("ai", fetchFn);
    expect(fetchFn).toHaveBeenCalledTimes(6);
  });

  it("does not call either source for an empty query", async () => {
    const fetchFn = vi.fn();
    const signals: Signal[] = await fetchSignals("   ", fetchFn as typeof fetch);
    expect(signals).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
