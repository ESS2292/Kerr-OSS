import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { elapsedSeconds, ThinkingRow, workedFor } from "./thinking";
import { viewModeOrDefault } from "./transcript-view";

describe("thinking labels", () => {
  it("uses a quiet thinking state while work runs", () => {
    expect(workedFor(5, true)).toBe("Thinking…");
  });

  it("uses the elapsed time after work finishes", () => {
    expect(workedFor(0, false)).toBe("Thought");
    expect(workedFor(42, false)).toBe("Thought for 42s");
    expect(workedFor(120, false)).toBe("Thought for 2m");
    expect(workedFor(194, false)).toBe("Thought for 3m 14s");
  });

  it("never shows negative elapsed time", () => {
    expect(elapsedSeconds(5_000, 2_000)).toBe(0);
    expect(elapsedSeconds(1_000, 42_000)).toBe(41);
  });

  it("defaults new transcripts to Thinking and preserves explicit modes", () => {
    expect(viewModeOrDefault(null)).toBe("summary");
    expect(viewModeOrDefault("unknown")).toBe("summary");
    expect(viewModeOrDefault("normal")).toBe("normal");
    expect(viewModeOrDefault("verbose")).toBe("verbose");
    expect(viewModeOrDefault("summary")).toBe("summary");
  });
});

describe("thinking row", () => {
  it("shows live activity and a way to inspect the background steps", () => {
    const html = renderToStaticMarkup(createElement(ThinkingRow, {
      running: true,
      startedAt: Date.now() - 5_000,
      detail: "Reading files",
      actionLabel: "Show live steps",
      onAction: () => {},
    }));
    expect(html).toContain("Thinking…");
    expect(html).toContain("Reading files");
    expect(html).toContain("Show live steps");
    expect(html).toContain('class="thinking-row live"');
    expect(html).toContain('aria-live="polite"');
  });

  it("shows completed time without exposing the log", () => {
    const html = renderToStaticMarkup(createElement(ThinkingRow, {
      running: false,
      seconds: 42,
      actionLabel: "Show steps",
      onAction: () => {},
    }));
    expect(html).toContain("Thought for 42s");
    expect(html).toContain("Show steps");
    expect(html).toContain('class="thinking-row"');
    expect(html).not.toContain("aria-live");
  });
});
