// Lightweight SRE production diagnostics for Kerr (GET /api/kerr/diagnostics).
// Tracks bounded redacted error history, process memory/uptime, storage writability,
// and p50/p95 turn latency without background timers or extra RAM overhead.
import { accessSync, constants } from "node:fs";
import { redactSecretsInText } from "../../shared/redact.ts";
import type { TurnTiming } from "../perf/turn-record.ts";

export interface DiagnosticErrorEntry {
  at: number;
  source: string;
  message: string;
}

export interface DiagnosticsSnapshot {
  status: "healthy" | "degraded";
  uptimeSec: number;
  nodeVersion: string;
  platform: NodeJS.Platform;
  memory: {
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
  };
  storageWritable: boolean;
  perf: {
    sampleCount: number;
    successRatePct: number | null;
    p50TtftMs: number | null;
    p95TtftMs: number | null;
    p50TotalMs: number | null;
    p95TotalMs: number | null;
  };
  recentErrors: DiagnosticErrorEntry[];
}

const MAX_ERRORS = 25;
const errors: DiagnosticErrorEntry[] = [];

export function recordServerDiagnosticError(source: string, error: unknown, now = Date.now()): void {
  const raw = error instanceof Error ? error.message : String(error ?? "Unknown error");
  const message = redactSecretsInText(raw).slice(0, 300);
  errors.unshift({ at: now, source: source.slice(0, 60), message });
  if (errors.length > MAX_ERRORS) errors.length = MAX_ERRORS;
}

export function clearServerDiagnosticErrors(): void {
  errors.length = 0;
}

export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]!);
}

export function buildDiagnosticsSnapshot(input: {
  dataDir: string;
  recentTimings: readonly TurnTiming[];
  now?: number;
}): DiagnosticsSnapshot {
  const mem = process.memoryUsage();
  const toMb = (bytes: number) => Math.round((bytes / (1024 * 1024)) * 10) / 10;

  let storageWritable = false;
  try {
    accessSync(input.dataDir, constants.R_OK | constants.W_OK);
    storageWritable = true;
  } catch {
    storageWritable = false;
  }

  const timings = input.recentTimings;
  const sampleCount = timings.length;
  const okCount = timings.filter((t) => t.ok).length;
  const ttfts = timings.map((t) => t.ms.ttft).filter((n): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0);
  const totals = timings.map((t) => t.ms.total).filter((n): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0);

  const now = input.now ?? Date.now();
  const recentFatalCount = errors.filter((e) => now - e.at < 5 * 60_000).length;
  const status: "healthy" | "degraded" = !storageWritable || recentFatalCount >= 5 ? "degraded" : "healthy";

  return {
    status,
    uptimeSec: Math.round(process.uptime()),
    nodeVersion: process.version,
    platform: process.platform,
    memory: {
      rssMb: toMb(mem.rss),
      heapUsedMb: toMb(mem.heapUsed),
      heapTotalMb: toMb(mem.heapTotal),
    },
    storageWritable,
    perf: {
      sampleCount,
      successRatePct: sampleCount > 0 ? Math.round((okCount / sampleCount) * 1000) / 10 : null,
      p50TtftMs: percentile(ttfts, 50),
      p95TtftMs: percentile(ttfts, 95),
      p50TotalMs: percentile(totals, 50),
      p95TotalMs: percentile(totals, 95),
    },
    recentErrors: [...errors],
  };
}
