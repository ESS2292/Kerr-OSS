// Crash-safe, concurrency-safe atomic JSON persistence for Kerr stores.
// Uses unique per-write temp files (PID + random UUID) so concurrent in-process writes never
// collide, cleans up on error, and quarantines corrupted JSON files instead of crashing the server.
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function writeAtomicJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    renameSync(tmp, filePath);
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch { /* ignore cleanup error */ }
    throw err;
  }
}

export function readJsonSafe<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    try {
      const quarantine = `${filePath}.corrupt.${Date.now()}`;
      copyFileSync(filePath, quarantine);
    } catch { /* ignore quarantine error */ }
    return fallback;
  }
}
