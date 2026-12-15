// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { freshness, layoutSignals } from "./signal-radar";
import { readSignalFreshness, scanSignals, watchSignalFreshness, type Signal } from "./signals-client";
import { SignalRadar } from "./SignalRadar";

const testGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
testGlobal.IS_REACT_ACT_ENVIRONMENT = true;

const now = Date.parse("2026-12-07T18:00:00.000Z");
const fixture = (overrides: Partial<Signal> = {}): Signal => ({
  id: "hn:1",
  title: "Agent runtimes",
  url: "https://example.com/agents",
  source: "HN",
  publishedAt: "2026-12-07T16:00:00.000Z",
  score: 42,
  ...overrides,
});

let root: Root | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function mount(element: ReturnType<typeof createElement>): void {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(element));
}

function button(label: string): HTMLButtonElement {
  const match = [...document.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

describe("signal radar layout", () => {
  it("places the newest signal nearest the center with deterministic angles", () => {
    const signals = [
      fixture({ id: "old", publishedAt: "2026-12-05T18:00:00.000Z" }),
      fixture({ id: "new", publishedAt: "2026-12-07T17:30:00.000Z" }),
      fixture({ id: "middle", publishedAt: "2026-12-07T06:00:00.000Z" }),
    ];

    const points = layoutSignals(signals, now);

    expect(points.map((point) => point.id)).toEqual(["new", "middle", "old"]);
    expect(points[0]!.radius).toBeLessThan(points[1]!.radius);
    expect(points[1]!.radius).toBeLessThan(points[2]!.radius);
    expect(points.map((point) => point.angle)).toEqual(
      layoutSignals([...signals].reverse(), now).map((point) => point.angle),
    );
    for (const point of points) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(100);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeLessThanOrEqual(100);
    }
  });

  it("uses one dot at the inner radius for a single signal", () => {
    const [point] = layoutSignals([fixture()], now);
    expect(point).toMatchObject({ id: "hn:1", radius: 12, ageHours: 2 });
  });

  it("labels fresh, recent and older signals", () => {
    expect(freshness(0)).toBe("fresh");
    expect(freshness(6)).toBe("fresh");
    expect(freshness(7)).toBe("recent");
    expect(freshness(24)).toBe("recent");
    expect(freshness(25)).toBe("older");
    expect(freshness(Number.NaN)).toBe("unknown");
    expect(layoutSignals([fixture(), fixture({ id: "a", publishedAt: "invalid" }), fixture({ id: "b", publishedAt: "2030-01-01" })], now)
      .map(point => point.freshness)).toEqual(["fresh", "unknown", "unknown"]);
  });
});

describe("signals client", () => {
  it("makes metadata from a requested scan available to other views without fetching again", async () => {
    const sources = [{ name: "HN", available: true }, { name: "GitHub", available: false }];
    const payload = { signals: [fixture()], scannedAt: now, lastSuccessfulAt: now - 100, sources, showingPrevious: true };
    const fetchFn = vi.fn(async () => Response.json(payload));
    vi.stubGlobal("fetch", fetchFn);
    const changed = vi.fn();
    const stop = watchSignalFreshness(changed);
    try {
      readSignalFreshness();
      expect(fetchFn).not.toHaveBeenCalled();
      await scanSignals("Kerr");
      expect(readSignalFreshness()).toEqual({ scannedAt: now, lastSuccessfulAt: now - 100, sources, showingPrevious: true });
      expect(changed).toHaveBeenCalledOnce();
      expect(fetchFn).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  });

  it("gets the encoded query and returns the scan payload", async () => {
    const payload = { signals: [fixture()], scannedAt: 1234 };
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchFn);

    await expect(scanSignals("AI agents")).resolves.toEqual(payload);
    expect(fetchFn).toHaveBeenCalledWith("/api/kerr/signals?q=AI%20agents");
  });

  it("reports an HTTP failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 503 })));
    await expect(scanSignals("ai")).rejects.toThrow("HTTP 503");
  });
});

describe("SignalRadar", () => {
  it("filters the radar and list together and opens the source details from the list", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      mount(createElement(SignalRadar, {
        signals: [fixture(), fixture({ id: "unknown", title: "Undated report", publishedAt: "", source: "GitHub" })],
        scanning: false,
        scan: { signals: [], scannedAt: now, sources: [{ name: "GitHub", available: false }] },
        onScan: () => undefined,
        onSave: () => undefined,
      }));
      act(() => button("Unknown · 1").click());
      expect(document.querySelector("svg title")?.textContent).toContain("Undated report");
      expect(document.querySelector("svg")?.textContent).not.toContain("Agent runtimes");
      expect(document.querySelector('[aria-label="Signal sources"]')?.textContent).not.toContain("Agent runtimes");
      act(() => button("Undated report").click());
      const detail = document.querySelector('[aria-label="Signal details"]');
      expect(detail?.textContent).toContain("Publication time unknown");
      expect(detail?.textContent).toContain("Unavailable");
      expect(detail?.querySelector("a")?.getAttribute("href")).toBe("https://example.com/agents");
    } finally {
      clock.mockRestore();
    }
  });

  it("renders the radar and sources without scanning automatically", () => {
    const signal = fixture();
    const html = renderToStaticMarkup(createElement(SignalRadar, {
      signals: [signal],
      scanning: false,
      onScan: () => undefined,
      onSave: () => undefined,
    }));

    expect(html).toContain("Signal radar");
    expect(html).toContain("<svg");
    expect(html).toContain("Agent runtimes");
    expect(html).toContain("https://example.com/agents");
  });

  it("scans and saves only when the person acts", () => {
    const scans: number[] = [];
    const saved: Signal[] = [];
    const signal = fixture();

    mount(createElement(SignalRadar, {
      signals: [signal],
      scanning: false,
      onScan: () => scans.push(1),
      onSave: (item) => saved.push(item),
    }));

    expect(scans).toEqual([]);
    act(() => button("Scan").dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(scans).toEqual([1]);

    act(() => button("Save").dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(saved).toEqual([signal]);
  });

  it("keeps the scan control disabled while a scan is running", () => {
    mount(createElement(SignalRadar, {
      signals: [],
      scanning: true,
      onScan: () => undefined,
      onSave: () => undefined,
    }));

    expect(button("Scanning…").disabled).toBe(true);
  });
});
