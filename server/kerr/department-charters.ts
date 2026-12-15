// Server-persisted Department Charters (Upgrade 01): assigns each department a lasting goal,
// owner, budget, allowed actions, and progress note that survive restarts and flag gaps to Brain.
import { join } from "node:path";
import { readJsonSafe, writeAtomicJson } from "./atomic-json.ts";

export type CharterStatus = "active" | "paused";

export interface DepartmentCharter {
  department: string;
  goal: string;
  ownerBotId: string | null;
  budgetUsd: number;
  spentUsd: number;
  allowedActions: string[];
  progressNote: string;
  status: CharterStatus;
  updatedAt: number;
}

export interface DepartmentCharterGap {
  department: string;
  ownerBotId: string | null;
  kind: "missing-owner" | "over-budget" | "stale-progress" | "missing-goal";
  detail: string;
  updatedAt: number;
}

const DEFAULT_STALE_MS = 72 * 60 * 60_000;
const chartersFile = (dir: string) => join(dir, "kerr", "department-charters.json");

export function readDepartmentCharters(dir: string): DepartmentCharter[] {
  const raw = readJsonSafe<unknown>(chartersFile(dir), []);
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is DepartmentCharter =>
    Boolean(item) && typeof item === "object" && typeof (item as DepartmentCharter).department === "string",
  );
}

export function upsertDepartmentCharter(
  dir: string,
  input: unknown,
  now = Date.now(),
): { ok: true; charter: DepartmentCharter; charters: DepartmentCharter[] } | { ok: false; error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "charter must be a JSON object" };
  }
  const b = input as Record<string, unknown>;
  const department = typeof b.department === "string" ? b.department.trim().slice(0, 80) : "";
  if (!department) return { ok: false, error: "department is required" };
  const goal = typeof b.goal === "string" ? b.goal.trim().slice(0, 600) : "";
  const ownerBotId = typeof b.ownerBotId === "string" && b.ownerBotId.trim() ? b.ownerBotId.trim() : null;
  const budgetUsd = typeof b.budgetUsd === "number" && Number.isFinite(b.budgetUsd) && b.budgetUsd >= 0 ? Math.round(b.budgetUsd * 100) / 100 : 0;
  const spentUsd = typeof b.spentUsd === "number" && Number.isFinite(b.spentUsd) && b.spentUsd >= 0 ? Math.round(b.spentUsd * 100) / 100 : 0;
  const allowedActions = Array.isArray(b.allowedActions)
    ? [...new Set(b.allowedActions.filter((a): a is string => typeof a === "string" && a.trim().length > 0).map((a) => a.trim().slice(0, 80)))].slice(0, 20)
    : [];
  const progressNote = typeof b.progressNote === "string" ? b.progressNote.trim().slice(0, 1000) : "";
  const status: CharterStatus = b.status === "paused" ? "paused" : "active";

  const existing = readDepartmentCharters(dir);
  const charter: DepartmentCharter = {
    department,
    goal,
    ownerBotId,
    budgetUsd,
    spentUsd,
    allowedActions,
    progressNote,
    status,
    updatedAt: now,
  };
  const next = [charter, ...existing.filter((c) => c.department.toLowerCase() !== department.toLowerCase())];
  writeAtomicJson(chartersFile(dir), next);
  return { ok: true, charter, charters: next };
}

export function deleteDepartmentCharter(dir: string, department: string): boolean {
  const existing = readDepartmentCharters(dir);
  const next = existing.filter((c) => c.department.toLowerCase() !== department.trim().toLowerCase());
  if (next.length === existing.length) return false;
  writeAtomicJson(chartersFile(dir), next);
  return true;
}

/** Identifies concrete governance gaps across saved department charters so Brain and Chief of Staff can surface them. */
export function departmentCharterGaps(
  charters: readonly DepartmentCharter[],
  knownBotIds: readonly string[],
  now = Date.now(),
  staleAfterMs = DEFAULT_STALE_MS,
): DepartmentCharterGap[] {
  const known = new Set(knownBotIds);
  const gaps: DepartmentCharterGap[] = [];
  for (const c of charters) {
    if (c.status === "paused") continue;
    if (!c.goal.trim()) {
      gaps.push({ department: c.department, ownerBotId: c.ownerBotId, kind: "missing-goal", detail: `${c.department} has no lasting goal defined.`, updatedAt: c.updatedAt });
    }
    if (!c.ownerBotId || (known.size > 0 && !known.has(c.ownerBotId))) {
      gaps.push({ department: c.department, ownerBotId: c.ownerBotId, kind: "missing-owner", detail: `${c.department} has no active owner assigned.`, updatedAt: c.updatedAt });
    }
    if (c.budgetUsd > 0 && c.spentUsd > c.budgetUsd) {
      gaps.push({ department: c.department, ownerBotId: c.ownerBotId, kind: "over-budget", detail: `${c.department} exceeded budget ($${c.spentUsd.toFixed(2)} / $${c.budgetUsd.toFixed(2)}).`, updatedAt: c.updatedAt });
    }
    if (c.updatedAt > 0 && now - c.updatedAt > staleAfterMs) {
      gaps.push({ department: c.department, ownerBotId: c.ownerBotId, kind: "stale-progress", detail: `${c.department} has no progress update in over ${Math.round(staleAfterMs / 3_600_000)}h.`, updatedAt: c.updatedAt });
    }
  }
  return gaps;
}
