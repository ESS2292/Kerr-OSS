// Responsiveness baseline: repeated local timings against agreed budgets. Input is a JSON report:
//   { fixture, os, hardware, repetitions, samples: { "cold-start": [ms...], "tab-switch": [ms...], ... } }
// Budgets (scripts/perf-budgets.json) set a p50 and p95 ceiling per measure, agreed from observed distributions.
// Usage: node scripts/perf-budget.mjs report.json [budgets.json]   exits 1 when any measure is over budget.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[at];
}

/** One row per measure: its raw timings, p50 and p95, its budget and whether it is over. Measures without a budget are reported, not judged. */
export function judge(report, budgets) {
  return Object.entries(report.samples ?? {}).map(([name, raw]) => {
    const p50 = percentile(raw, 50);
    const p95 = percentile(raw, 95);
    const budget = budgets[name] ?? null;
    const over = budget ? [budget.p50 !== undefined && p50 > budget.p50 ? `p50 ${p50} ms > ${budget.p50}` : null, budget.p95 !== undefined && p95 > budget.p95 ? `p95 ${p95} ms > ${budget.p95}` : null].filter(Boolean) : [];
    return { name, raw, p50, p95, budget, over };
  });
}

export function reportText(report, rows) {
  const head = `Fixture ${report.fixture ?? "unnamed"} · ${report.os ?? "unknown OS"} · ${report.hardware ?? "unknown hardware"} · ${report.repetitions ?? "?"} repetitions`;
  return [head, ...rows.map((r) => `${r.over.length ? "OVER" : "ok  "} ${r.name}: p50 ${r.p50} ms, p95 ${r.p95} ms${r.budget ? ` (budget p50 ${r.budget.p50 ?? "-"}, p95 ${r.budget.p95 ?? "-"})` : " (no budget yet)"}${r.over.length ? ` · ${r.over.join(", ")}` : ""}\n     raw: ${r.raw.join(", ")}`)].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [reportPath, budgetPath = new URL("./perf-budgets.json", import.meta.url)] = process.argv.slice(2);
  if (!reportPath) { console.error("Usage: node scripts/perf-budget.mjs report.json [budgets.json]"); process.exit(2); }
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  const rows = judge(report, JSON.parse(readFileSync(budgetPath, "utf8")));
  console.log(reportText(report, rows));
  process.exit(rows.some((r) => r.over.length) ? 1 : 0);
}
