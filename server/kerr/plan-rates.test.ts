import { describe, expect, it } from "vitest";
import { parseAntigravityQuota, parseGrokUsageJson, summarizeCompanyLedger } from "./plan-rates.ts";
import type { UsageRow } from "../usage-ledger.ts";

describe("parseAntigravityQuota", () => {
  it("groups Gemini and Partner quota buckets using peak usage and earliest reset time", () => {
    const gauges = parseAntigravityQuota({
      models: {
        tab_jump_flash_lite_preview: { quotaInfo: { remainingFraction: 1 } },
        "gemini-3.5-flash-lite": { displayName: "Gemini 3.5 Flash Lite", quotaInfo: { remainingFraction: 0.27, resetTime: "2026-12-05T17:41:23Z" } },
        "gemini-4-neon": { displayName: "Gemini 4 Neon", quotaInfo: { remainingFraction: 0.5, resetTime: "2026-12-05T18:00:00Z" } },
        "claude-sonnet-5-5-medium": { displayName: "Claude Sonnet 5.5 (Medium)", quotaInfo: { remainingFraction: 0.9, resetTime: "2026-12-05T21:52:50Z" } },
      },
    });
    expect(gauges).toEqual([
      { label: "Gemini", usedPercent: 73, resetsAt: "2026-12-05T17:41:23.000Z" },
      { label: "Partner", usedPercent: 10, resetsAt: "2026-12-05T21:52:50.000Z" },
    ]);
  });
});

describe("parseGrokUsageJson", () => {
  it("parses session and weekly windows when valid JSON is returned and ignores errors", () => {
    expect(parseGrokUsageJson("Error: not supported")).toEqual([]);
    expect(parseGrokUsageJson(JSON.stringify({
      five_hour: { used_percent: 42.4, resets_at: "2026-12-05T19:00:00Z" },
      weekly: { remaining_percent: 65, resets_at: "2026-12-10T00:00:00Z" },
    }))).toEqual([
      { label: "Session", usedPercent: 42, resetsAt: "2026-12-05T19:00:00.000Z" },
      { label: "Weekly", usedPercent: 35, resetsAt: "2026-12-10T00:00:00.000Z" },
    ]);
  });
});

describe("summarizeCompanyLedger", () => {
  it("totals turns and tokens for matching drivers only", () => {
    const rows = [
      { driverKind: "codex", input: 1000, output: 200 } as UsageRow,
      { driverKind: "codex", input: 500, output: 100 } as UsageRow,
      { driverKind: "grokAgent", input: 3000, output: 400 } as UsageRow,
    ];
    expect(summarizeCompanyLedger(rows, new Set(["codex"]))).toEqual({ turns: 2, tokens: 1800 });
    expect(summarizeCompanyLedger(rows, new Set(["grokAgent", "grokBuild"]))).toEqual({ turns: 1, tokens: 3400 });
  });
});
