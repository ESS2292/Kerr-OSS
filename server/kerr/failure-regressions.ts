// Failure-to-Regression Registry (Phase 4 / Upgrade 04): saves each failure as a durable test case with
// an optional undo checkpoint, linked goal, and linked learning proposal. A relapse from verified -> failed
// reopens the SAME case and linked goal ONCE, restores prior known-good behavior, and preserves evidence.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { readJsonSafe, writeAtomicJson } from "./atomic-json.ts";
import { revertProposalsForRegression } from "./learning-loop.ts";

export type RegressionStatus = "open" | "verified" | "reopened";

export interface RegressionEvidenceEntry {
  at: number;
  passed: boolean;
  note?: string;
}

export interface RegressionCase {
  id: string;
  title: string;
  detail: string;
  sourceThreadId?: string;
  goalId?: string;
  linkedProposalId?: string;
  undoCheckpointHash?: string;
  status: RegressionStatus;
  createdAt: number;
  updatedAt: number;
  verifiedAt?: number;
  reopenedAt?: number;
  /** Number of distinct relapses (verified -> reopened). Repeated checks while already reopened do not double-count. */
  reopenCount?: number;
  runCount: number;
  evidenceHistory?: RegressionEvidenceEntry[];
}

export interface ReopenedGoalRecord {
  goalId: string;
  status: "open" | "closed" | "reopened";
  reopenCount: number;
  linkedRegressionId?: string;
  lastVerifiedEvidence?: RegressionEvidenceEntry;
  relapseEvidence?: RegressionEvidenceEntry;
  updatedAt: number;
}

const MAX_REGRESSIONS = 100;
const MAX_EVIDENCE = 40;
const regressionsFile = (dir: string) => join(dir, "kerr", "regressions.json");
const goalsFile = (dir: string) => join(dir, "kerr", "regression-goals.json");

export function readRegressionGoals(dir: string): Record<string, ReopenedGoalRecord> {
  const raw = readJsonSafe<unknown>(goalsFile(dir), {});
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, ReopenedGoalRecord>) : {};
}

export function getRegressionGoal(dir: string, goalId: string): ReopenedGoalRecord | null {
  return readRegressionGoals(dir)[goalId] ?? null;
}

function upsertRegressionGoal(dir: string, goalId: string, updater: (prev: ReopenedGoalRecord | null) => ReopenedGoalRecord): ReopenedGoalRecord {
  const all = readRegressionGoals(dir);
  const next = updater(all[goalId] ?? null);
  all[goalId] = next;
  writeAtomicJson(goalsFile(dir), all);
  return next;
}

export function readRegressions(dir: string): RegressionCase[] {
  const raw = readJsonSafe<unknown>(regressionsFile(dir), []);
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is RegressionCase =>
    Boolean(item) && typeof item === "object" && typeof (item as RegressionCase).id === "string",
  );
}

export function createRegressionCase(
  dir: string,
  input: unknown,
  now = Date.now(),
): { ok: true; regression: RegressionCase } | { ok: false; error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "regression must be a JSON object" };
  }
  const b = input as Record<string, unknown>;
  const title = typeof b.title === "string" ? b.title.trim().slice(0, 140) : "";
  if (!title) return { ok: false, error: "title is required" };
  const detail = typeof b.detail === "string" ? b.detail.trim().slice(0, 1000) : "";
  const sourceThreadId = typeof b.sourceThreadId === "string" && b.sourceThreadId.trim() ? b.sourceThreadId.trim() : undefined;
  const goalId = typeof b.goalId === "string" && b.goalId.trim() ? b.goalId.trim() : undefined;
  const linkedProposalId = typeof b.linkedProposalId === "string" && b.linkedProposalId.trim() ? b.linkedProposalId.trim().slice(0, 80) : undefined;
  const undoCheckpointHash = typeof b.undoCheckpointHash === "string" && b.undoCheckpointHash.trim() ? b.undoCheckpointHash.trim().slice(0, 64) : undefined;

  const regression: RegressionCase = {
    id: `reg-${randomUUID().slice(0, 8)}`,
    title,
    detail,
    ...(sourceThreadId ? { sourceThreadId } : {}),
    ...(goalId ? { goalId } : {}),
    ...(linkedProposalId ? { linkedProposalId } : {}),
    ...(undoCheckpointHash ? { undoCheckpointHash } : {}),
    status: "open",
    createdAt: now,
    updatedAt: now,
    reopenCount: 0,
    runCount: 0,
    evidenceHistory: [],
  };
  const next = [regression, ...readRegressions(dir)].slice(0, MAX_REGRESSIONS);
  writeAtomicJson(regressionsFile(dir), next);
  return { ok: true, regression };
}

export function recordRegressionCheck(
  dir: string,
  id: string,
  passed: boolean,
  now = Date.now(),
  options?: { note?: string },
): {
  ok: true;
  regression: RegressionCase;
  relapsed: boolean;
  reopenedGoalId?: string;
  autoRevertedProposalIds?: string[];
} | { ok: false; status: number; error: string } {
  const all = readRegressions(dir);
  const idx = all.findIndex((r) => r.id === id);
  if (idx === -1) return { ok: false, status: 404, error: "No such regression case" };

  const prev = all[idx]!;
  const wasVerified = prev.status === "verified";
  const alreadyReopened = prev.status === "reopened";
  const relapsed = !passed && wasVerified;
  const nextStatus: RegressionStatus = passed
    ? "verified"
    : (wasVerified || alreadyReopened) ? "reopened" : "open";

  const note = options?.note?.trim().slice(0, 400);
  const evidenceHistory: RegressionEvidenceEntry[] = [
    ...(prev.evidenceHistory ?? []),
    { at: now, passed, ...(note ? { note } : {}) },
  ].slice(-MAX_EVIDENCE);

  const updated: RegressionCase = {
    ...prev,
    status: nextStatus,
    updatedAt: now,
    runCount: prev.runCount + 1,
    reopenCount: (prev.reopenCount ?? 0) + (relapsed ? 1 : 0),
    evidenceHistory,
    ...(passed ? { verifiedAt: now } : {}),
    ...(relapsed ? { reopenedAt: now } : {}),
  };
  const next = [...all];
  next[idx] = updated;
  writeAtomicJson(regressionsFile(dir), next);

  let autoRevertedProposalIds: string[] = [];
  if (updated.goalId) {
    if (passed) {
      const passedEv = evidenceHistory.at(-1);
      upsertRegressionGoal(dir, updated.goalId, (existing) => ({
        goalId: updated.goalId!,
        status: "closed",
        reopenCount: existing?.reopenCount ?? 0,
        linkedRegressionId: updated.id,
        ...(passedEv ? { lastVerifiedEvidence: passedEv } : existing?.lastVerifiedEvidence ? { lastVerifiedEvidence: existing.lastVerifiedEvidence } : {}),
        ...(existing?.relapseEvidence ? { relapseEvidence: existing.relapseEvidence } : {}),
        updatedAt: now,
      }));
    } else if (relapsed) {
      const priorVerifiedEv = [...evidenceHistory].reverse().find((ev) => ev.passed);
      const relapseEv = evidenceHistory.at(-1);
      upsertRegressionGoal(dir, updated.goalId, (existing) => ({
        goalId: updated.goalId!,
        status: "reopened",
        reopenCount: (existing?.reopenCount ?? 0) + 1,
        linkedRegressionId: updated.id,
        ...(priorVerifiedEv ? { lastVerifiedEvidence: priorVerifiedEv } : existing?.lastVerifiedEvidence ? { lastVerifiedEvidence: existing.lastVerifiedEvidence } : {}),
        ...(relapseEv ? { relapseEvidence: relapseEv } : {}),
        updatedAt: now,
      }));
    }
  }
  if (relapsed) {
    const reverted = revertProposalsForRegression(
      dir,
      updated.id,
      `Auto-reverted because regression ${updated.id} (${updated.title}) relapsed.`,
      now,
    );
    autoRevertedProposalIds = reverted.map((p) => p.id);
  }

  return {
    ok: true,
    regression: updated,
    relapsed,
    ...(relapsed && updated.goalId ? { reopenedGoalId: updated.goalId } : {}),
    ...(autoRevertedProposalIds.length ? { autoRevertedProposalIds } : {}),
  };
}
