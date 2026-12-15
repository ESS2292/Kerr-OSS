// Durable per-thread storage for versioned owner decisions (Proposal 09).
// Survives context compressions, worker switches, and server restarts outside rolling summaries.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";
import {
  detectDecisionConflicts,
  extractIntentDecisions,
  extractTarget,
  formatIntentBlock,
  isActionCancelled,
  type DecisionConflict,
  type IntentMessageLike,
  type IntentRecord,
  type IntentRecordKind,
} from "../../shared/intent-ledger.ts";
import { TOOL_CATEGORIES, type ToolCategory } from "../../shared/tool-selection.ts";

export type { DecisionConflict, IntentMessageLike, IntentRecord, IntentRecordKind } from "../../shared/intent-ledger.ts";
export { detectDecisionConflicts, extractIntentDecisions, formatIntentBlock, isActionCancelled } from "../../shared/intent-ledger.ts";

type LedgerMap = Record<string, IntentRecord[]>;

const ledgerFile = (dataDir: string) => join(dataDir, "kerr", "intent-ledger.json");

function readLedger(dataDir: string): LedgerMap {
  try {
    const parsed = JSON.parse(readFileSync(ledgerFile(dataDir), "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as LedgerMap;
  } catch {
    return {};
  }
}

function saveLedger(dataDir: string, ledger: LedgerMap): void {
  const path = ledgerFile(dataDir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify(ledger, null, 2)}\n`, { mode: 0o600 });
}

/** Reads all versioned decisions (active + superseded history) for a thread. */
export function readThreadDecisions(dataDir: string, threadId: string): IntentRecord[] {
  if (!threadId.trim()) return [];
  const list = readLedger(dataDir)[threadId.trim()];
  return Array.isArray(list) ? list : [];
}

/** Extracts any new owner decisions from messages and persists them atomically if changed. */
export function syncThreadDecisions(
  dataDir: string,
  threadId: string,
  messages: readonly IntentMessageLike[],
): IntentRecord[] {
  const key = threadId.trim();
  if (!key) return [];
  const ledger = readLedger(dataDir);
  const existing = Array.isArray(ledger[key]) ? ledger[key]! : [];
  const next = extractIntentDecisions(messages, key, existing);
  const changed = next.length !== existing.length || next.some((rec, i) => rec.active !== existing[i]?.active);
  if (changed) {
    ledger[key] = next;
    saveLedger(dataDir, ledger);
  }
  return next;
}

/** Explicitly saves one versioned decision record (scope, cancellation, or constraint). */
export function recordExplicitDecision(
  dataDir: string,
  threadId: string,
  input: { kind: IntentRecordKind; text: string; target?: string; jobId?: string; actionRevision?: number; sourceMessageId?: string },
  now = Date.now(),
): { ok: true; record: IntentRecord; records: IntentRecord[] } | { ok: false; error: string } {
  const key = threadId.trim();
  const text = input.text.trim().slice(0, 400);
  if (!key) return { ok: false, error: "threadId is required" };
  if (!text) return { ok: false, error: "decision text is required" };
  if (input.kind !== "scope" && input.kind !== "cancellation" && input.kind !== "constraint") {
    return { ok: false, error: "kind must be scope, cancellation, or constraint" };
  }

  const ledger = readLedger(dataDir);
  const existing = Array.isArray(ledger[key]) ? ledger[key]!.map((r) => ({ ...r })) : [];
  const norm = text.replace(/\s+/g, " ").toLowerCase();
  const dup = existing.find((rec) => rec.active && rec.kind === input.kind && rec.text.replace(/\s+/g, " ").toLowerCase() === norm);
  if (dup) return { ok: true, record: dup, records: existing };

  const version = existing.reduce((max, rec) => Math.max(max, rec.version), 0) + 1;
  const id = `dec-${key.slice(0, 12)}-v${version}`;
  if (input.kind === "scope") {
    for (const rec of existing) {
      if (rec.active && rec.kind === "scope") {
        rec.active = false;
        rec.supersededBy = id;
      }
    }
  }
  const target = input.target?.trim().toLowerCase() || (input.kind === "cancellation" ? extractTarget(text) : undefined);
  const record: IntentRecord = {
    id,
    threadId: key,
    ...(input.jobId?.trim() ? { jobId: input.jobId.trim().slice(0, 80) } : {}),
    ...(typeof input.actionRevision === "number" && Number.isInteger(input.actionRevision) ? { actionRevision: input.actionRevision } : {}),
    version,
    kind: input.kind,
    text,
    ...(target ? { target } : {}),
    ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
    at: now,
    active: true,
  };
  existing.push(record);
  ledger[key] = existing;
  saveLedger(dataDir, ledger);
  return { ok: true, record, records: existing };
}

/** Retires a decision record explicitly while preserving its version history. */
export function retireThreadDecision(
  dataDir: string,
  threadId: string,
  decisionId: string,
  supersededBy = "owner-retired",
): IntentRecord | null {
  const key = threadId.trim();
  if (!key || !decisionId.trim()) return null;
  const ledger = readLedger(dataDir);
  const existing = Array.isArray(ledger[key]) ? ledger[key]!.map((r) => ({ ...r })) : [];
  const found = existing.find((rec) => rec.id === decisionId.trim());
  if (!found || !found.active) return null;
  found.active = false;
  found.supersededBy = supersededBy;
  ledger[key] = existing;
  saveLedger(dataDir, ledger);
  return found;
}

/** Checks whether an action (like an old export or outbound send) is blocked by an active cancellation. */
export function checkCancelledAction(
  dataDir: string,
  threadId: string,
  actionText: string,
): { cancelled: boolean; record?: IntentRecord } {
  const records = readThreadDecisions(dataDir, threadId);
  const match = isActionCancelled(records, actionText);
  return match ? { cancelled: true, record: match } : { cancelled: false };
}

export type IntentEnforcementResult =
  | { status: "allow" }
  | { status: "blocked"; record: IntentRecord; reason: string }
  | { status: "hold_ambiguous"; record: IntentRecord; reason: string };

/**
 * Proposal 09: Enforceable decision check consulted at queue claim, worker dispatch, and tool adapter boundary.
 * Binds cancellations to job/action/revision, blocks exact matches until explicitly superseded,
 * and holds ambiguous matches for owner review while letting unrelated jobs proceed.
 */
export function evaluateActionAgainstIntentLedger(
  dataDir: string,
  input: {
    threadId: string;
    extraThreadIds?: readonly string[];
    jobId?: string;
    actionText: string;
    toolName?: string;
  },
): IntentEnforcementResult {
  const threadIds = [...new Set([input.threadId, ...(input.extraThreadIds ?? [])].map((t) => t.trim()).filter(Boolean))];
  const allRecords: IntentRecord[] = [];
  for (const tid of threadIds) {
    allRecords.push(...readThreadDecisions(dataDir, tid));
  }
  const activeCancels = allRecords.filter((rec) => rec.active && rec.kind === "cancellation");
  if (activeCancels.length === 0) return { status: "allow" };

  const probe = `${input.toolName ?? ""} ${input.actionText}`.trim();
  const sameJobCancels = activeCancels.filter((rec) => !rec.jobId || !input.jobId || rec.jobId === input.jobId);
  const exact = isActionCancelled(sameJobCancels, probe);
  if (exact) {
    return {
      status: "blocked",
      record: exact,
      reason: `Blocked by active cancellation ${exact.id} (v${exact.version}): "${exact.text}". Explicit supersession required before resuming.`,
    };
  }

  // Check for ambiguous target overlap (e.g., partial verb/noun overlap without exact target or different job ID) -> hold for review.
  const probeWords = new Set(probe.toLowerCase().replace(/[^a-z0-9\s_-]+/g, " ").split(/\s+/).filter((w) => w.length >= 4));
  for (const rec of sameJobCancels) {
    const recWords = `${rec.target ?? ""} ${rec.text}`.toLowerCase().replace(/[^a-z0-9\s_-]+/g, " ").split(/\s+/).filter((w) => w.length >= 4);
    const overlap = recWords.filter((w) => probeWords.has(w) && !["cancel", "stop", "halt", "abort", "that", "this", "from", "with"].includes(w));
    if (overlap.length > 0 && !isActionCancelled([rec], probe)) {
      return {
        status: "hold_ambiguous",
        record: rec,
        reason: `Held for owner review: action "${probe.slice(0, 80)}" may conflict with active cancellation "${rec.text}" (matched: ${overlap.join(", ")}).`,
      };
    }
  }

  return { status: "allow" };
}

/**
 * Proposal 09: Wraps any side-effect tool adapter (e.g. export/send) so the live host intent ledger
 * is consulted immediately before the tool acts. A cancelled action results in ZERO adapter invocations.
 */
export function wrapToolAdapterWithIntentGuard<TArgs, TResult>(
  dataDir: string,
  config: {
    threadId: string;
    jobId?: string;
    toolName: string;
    describeAction?: (args: TArgs) => string;
    execute: (args: TArgs) => Promise<TResult> | TResult;
  },
): (args: TArgs) => Promise<
  | { ok: true; result: TResult }
  | { ok: false; status: "blocked" | "hold_ambiguous"; record: IntentRecord; reason: string }
> {
  return async (args: TArgs) => {
    const actionText = config.describeAction ? config.describeAction(args) : `${config.toolName} ${typeof args === "string" ? args : JSON.stringify(args ?? "")}`;
    const verdict = evaluateActionAgainstIntentLedger(dataDir, {
      threadId: config.threadId,
      jobId: config.jobId,
      toolName: config.toolName,
      actionText,
    });
    if (verdict.status !== "allow") {
      return { ok: false, status: verdict.status, record: verdict.record, reason: verdict.reason };
    }
    const result = await config.execute(args);
    return { ok: true, result };
  };
}

/** Builds the verbatim decision block for worker switches, handoffs, and post-compression turns. */
export function buildWorkerIntentContext(
  dataDir: string,
  threadId: string,
  extraMessages: readonly IntentMessageLike[] = [],
): { records: IntentRecord[]; active: IntentRecord[]; cancelledTargets: string[]; promptBlock: string } {
  const records = extraMessages.length > 0
    ? syncThreadDecisions(dataDir, threadId, extraMessages)
    : readThreadDecisions(dataDir, threadId);
  const active = records.filter((rec) => rec.active);
  const cancelledTargets = active
    .filter((rec) => rec.kind === "cancellation")
    .map((rec) => rec.target ?? rec.text);
  const promptBlock = formatIntentBlock(active);
  return { records, active, cancelledTargets, promptBlock };
}

/**
 * Proposal 12: Explicitly retires an outdated instruction, links the replacement,
 * notifies affected workers, holds ONLY dependent steps (leaving unrelated steps running),
 * and checks for active rule conflicts.
 */
export function replaceThreadDecision(
  dataDir: string,
  threadId: string,
  input: {
    replacesId: string;
    kind: IntentRecordKind;
    text: string;
    affectedWorkers?: readonly string[];
    dependentSteps?: readonly string[];
    allSteps?: readonly string[];
  },
  now = Date.now(),
): {
  ok: true;
  retired: IntentRecord;
  replacement: IntentRecord;
  heldSteps: string[];
  continuingSteps: string[];
  conflicts: DecisionConflict[];
} | { ok: false; error: string } {
  const key = threadId.trim();
  const text = input.text.trim().slice(0, 400);
  if (!key || !input.replacesId.trim() || !text) {
    return { ok: false, error: "threadId, replacesId, and replacement text are required" };
  }
  const ledger = readLedger(dataDir);
  const existing = Array.isArray(ledger[key]) ? ledger[key]!.map((r) => ({ ...r })) : [];
  const oldRec = existing.find((rec) => rec.id === input.replacesId.trim());
  if (!oldRec) return { ok: false, error: "Outdated instruction not found" };

  const version = existing.reduce((max, rec) => Math.max(max, rec.version), 0) + 1;
  const newId = `dec-${key.slice(0, 12)}-v${version}`;
  oldRec.active = false;
  oldRec.supersededBy = newId;

  const notifiedWorkers = [...new Set((input.affectedWorkers ?? []).map((w) => w.trim()).filter(Boolean))];
  const heldSteps = [...new Set((input.dependentSteps ?? []).map((s) => s.trim()).filter(Boolean))];
  const heldSet = new Set(heldSteps);
  const continuingSteps = [...new Set((input.allSteps ?? []).map((s) => s.trim()).filter((s) => Boolean(s) && !heldSet.has(s)))];
  const target = input.kind === "cancellation" ? extractTarget(text) : undefined;

  const replacement: IntentRecord = {
    id: newId,
    threadId: key,
    version,
    kind: input.kind,
    text,
    ...(target ? { target } : {}),
    at: now,
    active: true,
    replacesId: oldRec.id,
    notifiedWorkers,
    acknowledgedBy: [],
    heldSteps,
  };
  existing.push(replacement);
  ledger[key] = existing;
  saveLedger(dataDir, ledger);

  return {
    ok: true,
    retired: oldRec,
    replacement,
    heldSteps,
    continuingSteps,
    conflicts: detectDecisionConflicts(existing),
  };
}

/** Proposal 12: Records a worker's acknowledgement of a decision/correction. */
export function acknowledgeThreadDecision(
  dataDir: string,
  threadId: string,
  decisionId: string,
  workerId: string,
): IntentRecord | null {
  const key = threadId.trim();
  const worker = workerId.trim();
  if (!key || !decisionId.trim() || !worker) return null;
  const ledger = readLedger(dataDir);
  const existing = Array.isArray(ledger[key]) ? ledger[key]!.map((r) => ({ ...r })) : [];
  const found = existing.find((rec) => rec.id === decisionId.trim());
  if (!found) return null;
  const acked = new Set(found.acknowledgedBy ?? []);
  acked.add(worker);
  found.acknowledgedBy = [...acked];
  ledger[key] = existing;
  saveLedger(dataDir, ledger);
  return found;
}

/** Proposal 12: Checks whether a worker may proceed with a dependent step or must acknowledge a newer correction first. */
export function canWorkerRunDependentStep(
  dataDir: string,
  threadId: string,
  workerId: string,
  stepId: string,
): { ok: true } | { ok: false; pendingDecisionIds: string[]; conflicts: DecisionConflict[]; reason: string } {
  const records = readThreadDecisions(dataDir, threadId);
  const active = records.filter((rec) => rec.active);
  const conflicts = detectDecisionConflicts(records);
  const pending = active.filter((rec) =>
    rec.replacesId
    && (rec.notifiedWorkers ?? []).includes(workerId)
    && (rec.heldSteps ?? []).includes(stepId)
    && !(rec.acknowledgedBy ?? []).includes(workerId),
  );
  if (pending.length > 0) {
    return {
      ok: false,
      pendingDecisionIds: pending.map((r) => r.id),
      conflicts,
      reason: `Worker "${workerId}" must acknowledge replacement decision(s) ${pending.map((r) => `${r.id} (v${r.version})`).join(", ")} before running "${stepId}".`,
    };
  }
  if (conflicts.length > 0 && active.some((rec) => (rec.heldSteps ?? []).includes(stepId))) {
    return {
      ok: false,
      pendingDecisionIds: [],
      conflicts,
      reason: `Step "${stepId}" is held because ${conflicts.length} active decision conflict(s) require owner resolution.`,
    };
  }
  return { ok: true };
}

/** Proposal 12: Lists workers with pending correction acknowledgements and any active rule conflicts for the owner. */
export function listPendingAcknowledgements(
  dataDir: string,
  threadId: string,
): { pending: Array<{ decisionId: string; version: number; text: string; pendingWorkers: string[]; heldSteps: string[] }>; conflicts: DecisionConflict[] } {
  const records = readThreadDecisions(dataDir, threadId);
  const pending = records
    .filter((rec) => rec.active && (rec.notifiedWorkers?.length ?? 0) > 0)
    .map((rec) => {
      const acked = new Set(rec.acknowledgedBy ?? []);
      const pendingWorkers = (rec.notifiedWorkers ?? []).filter((w) => !acked.has(w));
      return {
        decisionId: rec.id,
        version: rec.version,
        text: rec.text,
        pendingWorkers,
        heldSteps: rec.heldSteps ?? [],
      };
    })
    .filter((entry) => entry.pendingWorkers.length > 0);
  return { pending, conflicts: detectDecisionConflicts(records) };
}

/** Proposal 11: Host-backed context compression archiving large successful outputs first and preserving errors + host essentials. */
export interface CompressibleItem {
  id: string;
  kind: "tool-output" | "error" | "message";
  ok: boolean;
  text: string;
  at: number;
}

export interface CompressionHostEssentials {
  latestRequest: string;
  taskStates: Array<{ id: string; label: string; status: string }>;
  outstandingDecisions: IntentRecord[];
  authorizedEvidenceRefs: Array<{ id: string; label: string; version?: string; location?: string }>;
}

export interface SafeCompressionResult {
  keptItems: CompressibleItem[];
  archivedOutputs: Array<{ id: string; bytes: number; preview: string; fullText: string }>;
  restoredFromHost: CompressionHostEssentials;
}

export function compressContextSafely(input: {
  items: readonly CompressibleItem[];
  hostState: CompressionHostEssentials;
  largeOutputThresholdChars?: number;
  keepRecentCount?: number;
}): SafeCompressionResult {
  const threshold = input.largeOutputThresholdChars ?? 600;
  const keepRecent = input.keepRecentCount ?? 4;
  const cutoffIndex = Math.max(0, input.items.length - keepRecent);

  const archivedOutputs: SafeCompressionResult["archivedOutputs"] = [];
  const keptItems: CompressibleItem[] = [];

  for (let i = 0; i < input.items.length; i += 1) {
    const item = input.items[i]!;
    const isRecent = i >= cutoffIndex;
    // Archive large successful tool outputs first; NEVER archive errors or recent work!
    if (!isRecent && item.kind === "tool-output" && item.ok && item.text.length > threshold) {
      archivedOutputs.push({
        id: item.id,
        bytes: Buffer.byteLength(item.text, "utf8"),
        preview: `${item.text.slice(0, 120).trimEnd()}…`,
        fullText: item.text,
      });
      keptItems.push({
        ...item,
        text: `[Archived output ${item.id} (${Buffer.byteLength(item.text, "utf8")} bytes); inspect archive to expand]`,
      });
    } else {
      keptItems.push({ ...item });
    }
  }

  return {
    keptItems,
    archivedOutputs,
    restoredFromHost: {
      latestRequest: input.hostState.latestRequest,
      taskStates: input.hostState.taskStates.map((t) => ({ ...t })),
      outstandingDecisions: input.hostState.outstandingDecisions.filter((d) => d.active).map((d) => ({ ...d })),
      authorizedEvidenceRefs: input.hostState.authorizedEvidenceRefs.map((e) => ({ ...e })),
    },
  };
}

type ToolOverrideMap = Record<string, Partial<Record<ToolCategory, boolean>>>;
const overridesFile = (dataDir: string) => join(dataDir, "kerr", "tool-overrides.json");

function readOverrideStore(dataDir: string): ToolOverrideMap {
  try {
    const parsed = JSON.parse(readFileSync(overridesFile(dataDir), "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as ToolOverrideMap) : {};
  } catch {
    return {};
  }
}

export function readThreadToolOverrides(dataDir: string, threadId: string): Partial<Record<ToolCategory, boolean>> {
  const key = threadId.trim();
  if (!key) return {};
  const found = readOverrideStore(dataDir)[key];
  return found && typeof found === "object" ? { ...found } : {};
}

export function setThreadToolOverrides(
  dataDir: string,
  threadId: string,
  overrides: Record<string, unknown>,
): Partial<Record<ToolCategory, boolean>> {
  const key = threadId.trim();
  if (!key) return {};
  const clean: Partial<Record<ToolCategory, boolean>> = {};
  for (const cat of TOOL_CATEGORIES) {
    if (typeof overrides[cat] === "boolean") clean[cat] = overrides[cat] as boolean;
  }
  const store = readOverrideStore(dataDir);
  if (Object.keys(clean).length === 0) {
    delete store[key];
  } else {
    store[key] = clean;
  }
  const path = overridesFile(dataDir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
  return clean;
}
