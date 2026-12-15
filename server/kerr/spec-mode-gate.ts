// Server-side durable enforcement for Spec Mode / Plan Approval holds (S4).
// Stores pending plan digest, project, thread, revision and decision durably on disk so an unrelated message,
// clarification, provider/model switch or server restart never unlocks the hold.
// Read-only planning stays allowed; state-changing edits/commands/queued mutations require explicit approval
// matching the current revision and plan digest. Editing or replacing the plan invalidates prior approval.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ApprovalMode } from "../../shared/approval-mode.ts";
import { writeFileAtomic } from "../atomic.ts";

export type PlanHoldDecision = "pending" | "approved" | "cancelled";

export interface SpecModeHoldRecord {
  threadId: string;
  project: string;
  planDigest: string;
  revision: number;
  decision: PlanHoldDecision;
  approvedDigest?: string;
  approvedRevision?: number;
  approvedBy?: string;
  approvedAt?: number;
  cancelledAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface ApprovePlanResult {
  ok: boolean;
  status: 200 | 404 | 409;
  hold?: SpecModeHoldRecord;
  error?: string;
}

export interface SpecModeGate {
  enable(threadId: string, opts?: { project?: string; planText?: string; planDigest?: string }): SpecModeHoldRecord;
  updatePlan(threadId: string, opts: { project?: string; planText?: string; planDigest?: string }): SpecModeHoldRecord;
  approve(threadId: string, opts?: { expectedRevision?: number; expectedDigest?: string; approvedBy?: string }): ApprovePlanResult;
  cancel(threadId: string): SpecModeHoldRecord | null;
  disable(threadId: string): void;
  getHold(threadId: string): SpecModeHoldRecord | null;
  isActive(threadId: string): boolean;
  canExecuteMutation(threadId: string, opts?: { planDigest?: string; revision?: number }): { allowed: boolean; reason?: string; hold?: SpecModeHoldRecord };
  approvalModeFor(threadId: string, baseMode: ApprovalMode): ApprovalMode;
}

const READ_ONLY_TOOL_PATTERN = /^(read|read_file|view_file|grep|grep_search|glob|find_by_name|ls|list_dir|search|searchProjectEvidence|countProjectEvidence|excerptProjectEvidence|web_search|fetch_readonly)$/i;

export function isReadOnlyPlanningTool(toolName?: string, summary?: string): boolean {
  const name = (toolName ?? "").trim();
  if (!name) return false;
  if (READ_ONLY_TOOL_PATTERN.test(name)) return true;
  if (/^(bash|shell|exec|terminal|run_command|write|edit|patch|delete|remove|send|mail|deploy)/i.test(name)) return false;
  if (/^read\b/i.test(name) && !/\b(write|edit|modify|delete|rm|send)\b/i.test(summary ?? "")) return true;
  return false;
}

export function hashPlanContent(text: string): string {
  return createHash("sha256").update(text.trim(), "utf8").digest("hex");
}

function storePath(dataDir: string): string {
  return join(dataDir, "kerr", "spec-mode-holds.json");
}

function loadHolds(dataDir?: string): Map<string, SpecModeHoldRecord> {
  if (!dataDir) return new Map();
  try {
    const raw = JSON.parse(readFileSync(storePath(dataDir), "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return new Map();
    const out = new Map<string, SpecModeHoldRecord>();
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const rec = value as Partial<SpecModeHoldRecord>;
        if (typeof rec.threadId === "string" && typeof rec.planDigest === "string" && typeof rec.revision === "number") {
          out.set(key, {
            threadId: rec.threadId,
            project: typeof rec.project === "string" ? rec.project : "",
            planDigest: rec.planDigest,
            revision: rec.revision,
            decision: rec.decision === "approved" || rec.decision === "cancelled" ? rec.decision : "pending",
            ...(typeof rec.approvedDigest === "string" ? { approvedDigest: rec.approvedDigest } : {}),
            ...(typeof rec.approvedRevision === "number" ? { approvedRevision: rec.approvedRevision } : {}),
            ...(typeof rec.approvedBy === "string" ? { approvedBy: rec.approvedBy } : {}),
            ...(typeof rec.approvedAt === "number" ? { approvedAt: rec.approvedAt } : {}),
            ...(typeof rec.cancelledAt === "number" ? { cancelledAt: rec.cancelledAt } : {}),
            createdAt: typeof rec.createdAt === "number" ? rec.createdAt : 0,
            updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : 0,
          });
        }
      }
    }
    return out;
  } catch {
    return new Map();
  }
}

export function createSpecModeGate(dataDir?: string, now: () => number = Date.now): SpecModeGate {
  const holds = loadHolds(dataDir);

  const persist = () => {
    if (!dataDir) return;
    const path = storePath(dataDir);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileAtomic(path, `${JSON.stringify(Object.fromEntries(holds), null, 2)}\n`, { mode: 0o600 });
  };

  const holdActive = (rec: SpecModeHoldRecord | undefined): boolean => {
    if (!rec) return false;
    if (rec.decision === "pending") return true;
    if (rec.decision === "cancelled") return true;
    return rec.approvedDigest !== rec.planDigest || rec.approvedRevision !== rec.revision;
  };

  const upsertPending = (
    threadId: string,
    opts?: { project?: string; planText?: string; planDigest?: string },
  ): SpecModeHoldRecord => {
    const ts = now();
    const existing = holds.get(threadId);
    const digest = opts?.planDigest?.trim()
      || (opts?.planText !== undefined ? hashPlanContent(opts.planText) : existing?.planDigest ?? hashPlanContent(`spec:${threadId}`));
    const revision = existing ? existing.revision + 1 : 1;
    const record: SpecModeHoldRecord = {
      threadId,
      project: opts?.project ?? existing?.project ?? "",
      planDigest: digest,
      revision,
      decision: "pending",
      createdAt: existing?.createdAt ?? ts,
      updatedAt: ts,
    };
    if (threadId) {
      holds.set(threadId, record);
      persist();
    }
    return record;
  };

  return {
    enable(threadId, opts) {
      return upsertPending(threadId, opts);
    },
    updatePlan(threadId, opts) {
      return upsertPending(threadId, opts);
    },
    approve(threadId, opts = {}) {
      const existing = holds.get(threadId);
      if (!existing) return { ok: false, status: 404, error: "No pending plan hold for this thread." };
      if (existing.decision === "cancelled") {
        return { ok: false, status: 409, hold: existing, error: "This plan was cancelled; create a new plan revision to approve." };
      }
      if (opts.expectedRevision !== undefined && opts.expectedRevision !== existing.revision) {
        return {
          ok: false,
          status: 409,
          hold: existing,
          error: `Stale plan approval: expected revision ${opts.expectedRevision}, current revision is ${existing.revision}.`,
        };
      }
      if (opts.expectedDigest !== undefined && opts.expectedDigest !== existing.planDigest) {
        return {
          ok: false,
          status: 409,
          hold: existing,
          error: "Stale plan approval: plan content changed since review.",
        };
      }
      const ts = now();
      const updated: SpecModeHoldRecord = {
        ...existing,
        decision: "approved",
        approvedDigest: existing.planDigest,
        approvedRevision: existing.revision,
        ...(opts.approvedBy ? { approvedBy: opts.approvedBy } : {}),
        approvedAt: ts,
        updatedAt: ts,
      };
      holds.set(threadId, updated);
      persist();
      return { ok: true, status: 200, hold: updated };
    },
    cancel(threadId) {
      const existing = holds.get(threadId);
      if (!existing) return null;
      const ts = now();
      const updated: SpecModeHoldRecord = {
        ...existing,
        decision: "cancelled",
        approvedDigest: undefined,
        approvedRevision: undefined,
        cancelledAt: ts,
        updatedAt: ts,
      };
      holds.set(threadId, updated);
      persist();
      return updated;
    },
    disable(threadId) {
      if (holds.delete(threadId)) persist();
    },
    getHold(threadId) {
      return holds.get(threadId) ?? null;
    },
    isActive(threadId) {
      return holdActive(holds.get(threadId));
    },
    canExecuteMutation(threadId, opts = {}) {
      const rec = holds.get(threadId);
      if (!rec) return { allowed: true };
      if (rec.decision === "cancelled") {
        return { allowed: false, reason: "Plan was cancelled; pending mutations were abandoned.", hold: rec };
      }
      if (rec.decision !== "approved" || rec.approvedDigest !== rec.planDigest || rec.approvedRevision !== rec.revision) {
        return { allowed: false, reason: `Plan revision ${rec.revision} awaits owner approval before state-changing execution.`, hold: rec };
      }
      if (opts.revision !== undefined && opts.revision !== rec.approvedRevision) {
        return { allowed: false, reason: `Queued action targets plan revision ${opts.revision}, but approved revision is ${rec.approvedRevision}.`, hold: rec };
      }
      if (opts.planDigest !== undefined && opts.planDigest !== rec.approvedDigest) {
        return { allowed: false, reason: "Queued action targets a different plan digest than the approved version.", hold: rec };
      }
      return { allowed: true, hold: rec };
    },
    approvalModeFor(threadId, baseMode) {
      return holdActive(holds.get(threadId)) ? "ask" : baseMode;
    },
  };
}

/** Tightens permission inputs when a thread is locked in Spec Mode so no edit/write/command auto-approves while read-only planning remains permitted. */
export function applySpecModePermissionLock(
  specLocked: boolean,
  input: {
    effectiveApprovalMode: ApprovalMode;
    requiresExplicitApproval?: boolean;
    commandAllowed: boolean;
    toolAllowed: boolean;
    toolName?: string;
    summary?: string;
  },
): {
  effectiveApprovalMode: ApprovalMode;
  requiresExplicitApproval: boolean;
  commandAllowed: boolean;
  toolAllowed: boolean;
} {
  if (!specLocked || isReadOnlyPlanningTool(input.toolName, input.summary)) {
    return {
      effectiveApprovalMode: input.effectiveApprovalMode,
      requiresExplicitApproval: Boolean(input.requiresExplicitApproval),
      commandAllowed: input.commandAllowed,
      toolAllowed: input.toolAllowed,
    };
  }
  return {
    effectiveApprovalMode: "ask",
    requiresExplicitApproval: true,
    commandAllowed: false,
    toolAllowed: false,
  };
}
