import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readJsonSafe, writeAtomicJson } from "./atomic-json.ts";
import {
  buildDiagnosticsSnapshot,
  clearServerDiagnosticErrors,
  percentile,
  recordServerDiagnosticError,
} from "./prod-diagnostics.ts";
import type { TurnTiming } from "../perf/turn-record.ts";

const roots: string[] = [];
afterEach(() => {
  clearServerDiagnosticErrors();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe("atomic-json and prod-diagnostics", () => {
  it("writes JSON atomically without leaving tmp files and quarantines corrupt JSON safely", () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-atomic-"));
    roots.push(dir);
    const file = join(dir, "nested", "state.json");

    writeAtomicJson(file, { ok: true, count: 3 });
    expect(readJsonSafe(file, { ok: false, count: 0 })).toEqual({ ok: true, count: 3 });
    expect(readdirSync(join(dir, "nested")).filter((f) => f.endsWith(".tmp"))).toEqual([]);

    // Corrupt the file and verify readJsonSafe falls back and creates a quarantine backup
    writeFileSync(file, "{ broken json", "utf8");
    expect(readJsonSafe(file, { ok: false, count: 0 })).toEqual({ ok: false, count: 0 });
    const files = readdirSync(join(dir, "nested"));
    expect(files.some((f) => f.startsWith("state.json.corrupt."))).toBe(true);
    expect(existsSync(file)).toBe(true);
  });

  it("computes p50/p95 latencies, redacts secrets in error buffer, and flags degraded state", () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-diag-"));
    roots.push(dir);
    const now = 1_800_000_000_000;

    expect(percentile([100, 200, 300, 400, 1000], 50)).toBe(300);
    expect(percentile([100, 200, 300, 400, 1000], 95)).toBe(1000);

    recordServerDiagnosticError("POST /api/test", new Error("failed with key sk-proj-abcdef1234567890abcdef"), now);
    const timings = [
      { ok: true, ms: { ttft: 500, total: 1200 } },
      { ok: true, ms: { ttft: 900, total: 2000 } },
      { ok: false, ms: { ttft: 1800, total: 4500 } },
    ] as unknown as TurnTiming[];

    const snap = buildDiagnosticsSnapshot({ dataDir: dir, recentTimings: timings, now });
    expect(snap.status).toBe("healthy");
    expect(snap.storageWritable).toBe(true);
    expect(snap.perf).toMatchObject({
      sampleCount: 3,
      successRatePct: 66.7,
      p50TtftMs: 900,
      p95TtftMs: 1800,
      p50TotalMs: 2000,
      p95TotalMs: 4500,
    });
    expect(snap.recentErrors).toHaveLength(1);
    expect(snap.recentErrors[0]!.message).not.toContain("sk-proj-abcdef1234567890abcdef");

    // 5 recent errors within 5 minutes -> flips status to degraded
    for (let i = 0; i < 4; i++) recordServerDiagnosticError("route", new Error(`err ${i}`), now);
    expect(buildDiagnosticsSnapshot({ dataDir: dir, recentTimings: timings, now }).status).toBe("degraded");
  });
});
