export type GoalGateStatus = "passed" | "failed";

export interface GoalGateSpec {
  id: string;
  command: string;
  cwd: string;
  timeoutMs: number;
  /** Additional attempts after the first one. */
  retries: number;
  /** Files or directories hashed when the gate is created. */
  freezePaths: string[];
  createdAt: number;
}

export interface FrozenChange {
  path: string;
  kind: "changed" | "added" | "removed";
}

export interface FrozenFileEntry {
  path: string;
  kind: "file" | "directory";
  sha256: string;
  files: Record<string, string>;
}

export interface FreezeManifest {
  version: 1;
  root: string;
  createdAt: number;
  paths: FrozenFileEntry[];
}

export interface GoalGateRun {
  id: string;
  status: GoalGateStatus;
  attempts: number;
  exitCode: number | null;
  outputTail: string;
  freezeChanges: FrozenChange[];
  durationMs: number;
  timedOut?: boolean;
}

export interface GoalGateRecord {
  goalId: string;
  specs: GoalGateSpec[];
  runs: GoalGateRun[];
  updatedAt: number;
}

export const DEFAULT_GATE_TIMEOUT_MS = 5 * 60_000;
export const DEFAULT_GATE_RETRIES = 3;
export const DEFAULT_GATE_OUTPUT_TAIL = 3_000;
export const MAX_FROZEN_ENTRIES = 10_000;
export const FREEZE_CACHE_DIRS = new Set(["__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache"]);