import { describe, expect, it } from "vitest";
import { judge, percentile, reportText } from "./perf-budget.mjs";

describe("responsiveness budgets", () => {
  const budgets = { "tab-switch": { p50: 120, p95: 250 } };
  it("reports fixture, repetitions and raw timings, and passes a run inside budget", () => {
    const report = { fixture: "200 sessions", os: "Windows 11", hardware: "8-core laptop", repetitions: 5, samples: { "tab-switch": [80, 90, 95, 100, 110] } };
    const rows = judge(report, budgets);
    expect(rows[0]).toMatchObject({ p50: 95, p95: 110, over: [] });
    expect(reportText(report, rows)).toContain("raw: 80, 90, 95, 100, 110");
    expect(reportText(report, rows)).toContain("Fixture 200 sessions");
  });
  it("catches a seeded regression", () => {
    const rows = judge({ samples: { "tab-switch": [300, 310, 320, 330, 900] } }, budgets);
    expect(rows[0]!.over.length).toBe(2);
    expect(percentile([], 50)).toBeNull();
  });
});
