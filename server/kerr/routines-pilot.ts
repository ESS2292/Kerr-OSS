// Wave C3 Proposals 33, 34, 35, and 36:
// - 33: Read-only change check per source with saved cursor; quiet receipt (0 model calls) on unchanged checks; separate approval for new schedule/destination.
// - 34: Partial coverage vs silence: list checked inputs, show stale last-known value & failure on unavailable read, never advance cursor on failed read.
// - 35: Project field guide sections linked to exact input files; refresh only affected sections and protect owner-written notes.
// - 36: Preview routine rule changes on redacted past events (surfaced/suppressed/repeated/missedExceptions) with zero real deliveries.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";

export interface SourceCursorState {
  sourceId: string;
  lastPosition: string;
  lastFingerprint: string;
  lastSuccessfulValue: string;
  lastCheckedAt: number;
  lastSucceededAt: number;
  consecutiveFailures: number;
  stale: boolean;
  lastError?: string;
}

export interface RoutineSourceCheckInput {
  sourceId: string;
  ok: boolean;
  position?: string;
  /** Redacted or normalized relevant field values used to detect real changes. */
  relevantFields?: Record<string, string | number | boolean | null>;
  summaryValue?: string;
  error?: string;
}

export interface RoutineCheckReceipt {
  id: string;
  routineId: string;
  at: number;
  checkedInputs: Array<{ sourceId: string; ok: boolean; changed: boolean; stale: boolean; checkedAt: number; lastSuccessfulValue?: string; error?: string }>;
  unchangedCount: number;
  changedCount: number;
  failedCount: number;
  /** True ONLY when at least one source genuinely changed; zero model calls on quiet unchanged checks! */
  invokedModel: boolean;
  draftingCalls: number;
  quietReceipt: boolean;
  changedItems: Array<{ sourceId: string; position: string; value: string }>;
  failedSources: Array<{ sourceId: string; error: string; lastSuccessfulValue?: string; stale: true; retryable: boolean }>;
}

export interface RoutineConfigApproval {
  routineId: string;
  schedule: string;
  destination: string;
  approvedSchedule: string | null;
  approvedDestination: string | null;
  requiresApproval: boolean;
}

export interface FieldGuideSection {
  id: string;
  title: string;
  linkedFiles: string[];
  inputHashes: Record<string, string>;
  generatedContent: string;
  ownerNotes: string;
  ownerEdited: boolean;
  updatedAt: number;
}

export interface ProjectFieldGuide {
  projectId: string;
  sections: FieldGuideSection[];
  updatedAt: number;
}

export interface RoutinesPilotStore {
  cursors: Record<string, Record<string, SourceCursorState>>;
  receipts: RoutineCheckReceipt[];
  approvals: Record<string, RoutineConfigApproval>;
  fieldGuides: Record<string, ProjectFieldGuide>;
  seenChangeKeys: string[];
  /** Proposal 33: Persisted runtime draft receipts keyed by stable change operation ID (reconciled before retry after restart). */
  draftReceipts?: Record<string, { operationId: string; receiptId: string; routineId: string; at: number }>;
  /** Proposal 33: Pending change operations persisted before calling the runtime draft adapter. */
  pendingOperations?: Record<string, { operationId: string; routineId: string; changeKeys: string[]; at: number }>;
  /** Proposal 36: Explicitly approved active routine rules (rehearsal never touches this). */
  activeRules?: Record<string, { rule: RoutineRuleSpec; version: number; approvedAt: number; approvedBy: string }>;
}

const storeFile = (dataDir: string) => join(dataDir, "kerr", "pilot", "routines-state.json");

function emptyStore(): RoutinesPilotStore {
  return {
    cursors: {},
    receipts: [],
    approvals: {},
    fieldGuides: {},
    seenChangeKeys: [],
    draftReceipts: {},
    pendingOperations: {},
    activeRules: {},
  };
}

export function readRoutinesPilotStore(dataDir: string): RoutinesPilotStore {
  try {
    const parsed = JSON.parse(readFileSync(storeFile(dataDir), "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return emptyStore();
    return { ...emptyStore(), ...(parsed as Partial<RoutinesPilotStore>) };
  } catch {
    return emptyStore();
  }
}

function saveRoutinesPilotStore(dataDir: string, store: RoutinesPilotStore): void {
  const path = storeFile(dataDir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
}

function fingerprint(value: unknown): string {
  const str = JSON.stringify(value ?? "");
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * Proposals 33 & 34: Evaluates a batch of read-only source checks before invoking any model.
 * - Unchanged sources produce a quiet local receipt with `invokedModel: false` and `draftingCalls: 0`.
 * - Failed reads surface visible failure + last known value marked `stale: true`, and NEVER update the saved position.
 * - Restart-safe `seenChangeKeys` prevents duplicate drafting calls for the same (routineId, sourceId, position, fingerprint) after restart.
 */
export function runQuietRoutineCheck(
  dataDir: string,
  routineId: string,
  checks: readonly RoutineSourceCheckInput[],
  options: { maxRetries?: number; now?: number } = {},
): RoutineCheckReceipt {
  const now = options.now ?? Date.now();
  const maxRetries = options.maxRetries ?? 3;
  const store = readRoutinesPilotStore(dataDir);
  const routineCursors = store.cursors[routineId] ?? (store.cursors[routineId] = {});
  const seen = new Set(store.seenChangeKeys);

  const checkedInputs: RoutineCheckReceipt["checkedInputs"] = [];
  const changedItems: RoutineCheckReceipt["changedItems"] = [];
  const failedSources: RoutineCheckReceipt["failedSources"] = [];
  let unchangedCount = 0;
  let changedCount = 0;
  let failedCount = 0;

  for (const check of checks) {
    const srcId = check.sourceId.trim();
    const prev = routineCursors[srcId];
    if (!check.ok) {
      failedCount += 1;
      const errMsg = check.error?.trim() || "Source unavailable";
      const consecutiveFailures = (prev?.consecutiveFailures ?? 0) + 1;
      // CRITICAL (Proposal 34): NEVER overwrite lastPosition or lastFingerprint on a failed read!
      routineCursors[srcId] = {
        sourceId: srcId,
        lastPosition: prev?.lastPosition ?? "",
        lastFingerprint: prev?.lastFingerprint ?? "",
        lastSuccessfulValue: prev?.lastSuccessfulValue ?? "",
        lastCheckedAt: now,
        lastSucceededAt: prev?.lastSucceededAt ?? 0,
        consecutiveFailures,
        stale: true,
        lastError: errMsg,
      };
      checkedInputs.push({
        sourceId: srcId,
        ok: false,
        changed: false,
        stale: true,
        checkedAt: now,
        ...(prev?.lastSuccessfulValue ? { lastSuccessfulValue: prev.lastSuccessfulValue } : {}),
        error: errMsg,
      });
      failedSources.push({
        sourceId: srcId,
        error: errMsg,
        ...(prev?.lastSuccessfulValue ? { lastSuccessfulValue: prev.lastSuccessfulValue } : {}),
        stale: true,
        retryable: consecutiveFailures <= maxRetries,
      });
      continue;
    }

    const pos = check.position?.trim() ?? prev?.lastPosition ?? "";
    const fp = fingerprint({ fields: check.relevantFields ?? {}, value: check.summaryValue ?? "" });
    const value = check.summaryValue?.trim() || JSON.stringify(check.relevantFields ?? {});
    const changeKey = `${routineId}::${srcId}::${pos}::${fp}`;

    const isSameAsSaved = Boolean(prev && prev.lastPosition === pos && prev.lastFingerprint === fp);
    const alreadyDrafted = seen.has(changeKey);
    const isChanged = !isSameAsSaved && !alreadyDrafted;

    routineCursors[srcId] = {
      sourceId: srcId,
      lastPosition: pos,
      lastFingerprint: fp,
      lastSuccessfulValue: value,
      lastCheckedAt: now,
      lastSucceededAt: now,
      consecutiveFailures: 0,
      stale: false,
    };

    if (isChanged) {
      changedCount += 1;
      seen.add(changeKey);
      changedItems.push({ sourceId: srcId, position: pos, value });
    } else {
      unchangedCount += 1;
    }

    checkedInputs.push({
      sourceId: srcId,
      ok: true,
      changed: isChanged,
      stale: false,
      checkedAt: now,
      lastSuccessfulValue: value,
    });
  }

  const invokedModel = changedItems.length > 0;
  const receipt: RoutineCheckReceipt = {
    id: `rcpt-${now.toString(36)}-${store.receipts.length + 1}`,
    routineId,
    at: now,
    checkedInputs,
    unchangedCount,
    changedCount,
    failedCount,
    invokedModel,
    draftingCalls: invokedModel ? 1 : 0,
    quietReceipt: !invokedModel && failedCount === 0,
    changedItems,
    failedSources,
  };
  store.receipts = [...store.receipts.slice(-99), receipt];
  store.seenChangeKeys = [...seen].slice(-500);
  saveRoutinesPilotStore(dataDir, store);
  return receipt;
}

export interface RoutineDraftAdapterResult {
  accepted: boolean;
  receiptId?: string;
  error?: string;
}

/**
 * Proposal 33 & 34: Connects quiet local comparison to a real runtime draft adapter.
 * - Compares approved fields locally BEFORE calling `draftAdapter` (0 calls when unchanged).
 * - Persists a stable operation ID BEFORE invoking `draftAdapter` and reconciles any existing
 *   runtime receipt on restart BEFORE retrying (zero duplicate drafts if restarted before checkpointing!).
 * - Counts `draftingCalls` ONLY from an accepted runtime receipt (`accepted: true` + `receiptId`).
 * - Blocks execution if schedule or destination was modified without separate approval.
 */
export async function executeQuietRoutineWithAdapter(
  dataDir: string,
  routineId: string,
  checks: readonly RoutineSourceCheckInput[],
  options: {
    now?: number;
    maxRetries?: number;
    draftAdapter: (input: {
      operationId: string;
      routineId: string;
      changedItems: Array<{ sourceId: string; position: string; value: string }>;
    }) => Promise<RoutineDraftAdapterResult>;
    /** Optional runtime receipt reconciler consulted before retrying a pending operation after restart. */
    reconcileReceipt?: (operationId: string) => Promise<string | null>;
    /** Test seam: simulates a crash/restart right after adapter acceptance BEFORE checkpointing cursors. */
    crashBeforeCheckpoint?: boolean;
  },
): Promise<
  | { ok: true; receipt: RoutineCheckReceipt; runtimeReceiptId?: string; reconciledFromPriorAccept?: boolean }
  | { ok: false; status: number; error: string }
> {
  const now = options.now ?? Date.now();
  const maxRetries = options.maxRetries ?? 3;
  const store = readRoutinesPilotStore(dataDir);
  const approval = store.approvals[routineId];
  if (approval?.requiresApproval) {
    return {
      ok: false,
      status: 409,
      error: `Routine "${routineId}" has unapproved schedule or destination changes; approve separately before running.`,
    };
  }

  const routineCursors = store.cursors[routineId] ?? (store.cursors[routineId] = {});
  const seen = new Set(store.seenChangeKeys);
  const draftReceipts = store.draftReceipts ?? (store.draftReceipts = {});
  const pendingOperations = store.pendingOperations ?? (store.pendingOperations = {});

  const checkedInputs: RoutineCheckReceipt["checkedInputs"] = [];
  const changedItems: RoutineCheckReceipt["changedItems"] = [];
  const changedKeys: string[] = [];
  const nextCursorsToApply: Array<{ srcId: string; state: SourceCursorState }> = [];
  const failedSources: RoutineCheckReceipt["failedSources"] = [];
  let unchangedCount = 0;
  let changedCount = 0;
  let failedCount = 0;

  for (const check of checks) {
    const srcId = check.sourceId.trim();
    const prev = routineCursors[srcId];
    if (!check.ok) {
      failedCount += 1;
      const errMsg = check.error?.trim() || "Source unavailable";
      const consecutiveFailures = (prev?.consecutiveFailures ?? 0) + 1;
      // NEVER advance lastPosition or lastFingerprint on failure!
      routineCursors[srcId] = {
        sourceId: srcId,
        lastPosition: prev?.lastPosition ?? "",
        lastFingerprint: prev?.lastFingerprint ?? "",
        lastSuccessfulValue: prev?.lastSuccessfulValue ?? "",
        lastCheckedAt: now,
        lastSucceededAt: prev?.lastSucceededAt ?? 0,
        consecutiveFailures,
        stale: true,
        lastError: errMsg,
      };
      checkedInputs.push({
        sourceId: srcId,
        ok: false,
        changed: false,
        stale: true,
        checkedAt: now,
        ...(prev?.lastSuccessfulValue ? { lastSuccessfulValue: prev.lastSuccessfulValue } : {}),
        error: errMsg,
      });
      failedSources.push({
        sourceId: srcId,
        error: errMsg,
        ...(prev?.lastSuccessfulValue ? { lastSuccessfulValue: prev.lastSuccessfulValue } : {}),
        stale: true,
        retryable: consecutiveFailures <= maxRetries,
      });
      continue;
    }

    const pos = check.position?.trim() ?? prev?.lastPosition ?? "";
    const fp = fingerprint({ fields: check.relevantFields ?? {}, value: check.summaryValue ?? "" });
    const value = check.summaryValue?.trim() || JSON.stringify(check.relevantFields ?? {});
    const changeKey = `${routineId}::${srcId}::${pos}::${fp}`;

    const isSameAsSaved = Boolean(prev && prev.lastPosition === pos && prev.lastFingerprint === fp);
    const alreadyDrafted = seen.has(changeKey);
    const isChanged = !isSameAsSaved && !alreadyDrafted;

    const nextCursorState: SourceCursorState = {
      sourceId: srcId,
      lastPosition: pos,
      lastFingerprint: fp,
      lastSuccessfulValue: value,
      lastCheckedAt: now,
      lastSucceededAt: now,
      consecutiveFailures: 0,
      stale: false,
    };

    if (isChanged) {
      changedCount += 1;
      changedKeys.push(changeKey);
      changedItems.push({ sourceId: srcId, position: pos, value });
      nextCursorsToApply.push({ srcId, state: nextCursorState });
    } else {
      unchangedCount += 1;
      routineCursors[srcId] = nextCursorState;
    }

    checkedInputs.push({
      sourceId: srcId,
      ok: true,
      changed: isChanged,
      stale: false,
      checkedAt: now,
      lastSuccessfulValue: value,
    });
  }

  let runtimeReceiptId: string | undefined;
  let reconciledFromPriorAccept = false;
  let draftingCalls = 0;

  if (changedItems.length > 0) {
    const operationId = `rop_${fingerprint({ routineId, changedKeys })}`;
    // Persist pending operation BEFORE calling the runtime adapter!
    if (!pendingOperations[operationId]) {
      pendingOperations[operationId] = { operationId, routineId, changeKeys: changedKeys, at: now };
      saveRoutinesPilotStore(dataDir, store);
    }

    // Reconcile any existing accepted receipt (persisted or on runtime) BEFORE retrying!
    const priorPersisted = draftReceipts[operationId]?.receiptId;
    const reconciled = priorPersisted ?? (options.reconcileReceipt ? await options.reconcileReceipt(operationId) : null);
    if (reconciled) {
      runtimeReceiptId = reconciled;
      reconciledFromPriorAccept = true;
      draftingCalls = 0; // Already counted when originally accepted — zero duplicate call!
    } else {
      let adapterRes: RoutineDraftAdapterResult;
      try {
        adapterRes = await options.draftAdapter({ operationId, routineId, changedItems });
      } catch (err) {
        adapterRes = { accepted: false, error: err instanceof Error ? err.message : String(err) };
      }
      if (adapterRes.accepted && adapterRes.receiptId?.trim()) {
        runtimeReceiptId = adapterRes.receiptId.trim();
        draftingCalls = 1;
        if (options.crashBeforeCheckpoint) {
          // Simulate crash right after runtime accepted, BEFORE checkpointing cursor/seenChangeKeys!
          throw new Error("Simulated crash after runtime acceptance before checkpoint");
        }
      } else {
        // Unaccepted or failed draft has ZERO accepted calls and does NOT advance cursors or mark seen!
        draftingCalls = 0;
      }
    }

    if (runtimeReceiptId) {
      draftReceipts[operationId] = { operationId, receiptId: runtimeReceiptId, routineId, at: now };
      delete pendingOperations[operationId];
      for (const { srcId, state: cState } of nextCursorsToApply) {
        routineCursors[srcId] = cState;
      }
      for (const k of changedKeys) seen.add(k);
    }
  }

  const receipt: RoutineCheckReceipt = {
    id: `rcpt-${now.toString(36)}-${store.receipts.length + 1}`,
    routineId,
    at: now,
    checkedInputs,
    unchangedCount,
    changedCount,
    failedCount,
    invokedModel: draftingCalls > 0 || reconciledFromPriorAccept,
    draftingCalls,
    quietReceipt: changedItems.length === 0 && failedCount === 0,
    changedItems,
    failedSources,
  };
  store.receipts = [...store.receipts.slice(-99), receipt];
  store.seenChangeKeys = [...seen].slice(-500);
  saveRoutinesPilotStore(dataDir, store);
  return { ok: true, receipt, ...(runtimeReceiptId ? { runtimeReceiptId } : {}), ...(reconciledFromPriorAccept ? { reconciledFromPriorAccept: true } : {}) };
}

/** Proposal 36: Activates a rehearsed routine rule ONLY with explicit owner approval. */
export function activateRehearsedRoutineRule(
  dataDir: string,
  routineId: string,
  rule: RoutineRuleSpec,
  options: { ownerApproved: boolean; approvedBy?: string; now?: number },
): { ok: true; version: number } | { ok: false; status: number; error: string } {
  if (!options.ownerApproved) {
    return { ok: false, status: 409, error: "Explicit owner approval is required to activate a rehearsed routine rule." };
  }
  const store = readRoutinesPilotStore(dataDir);
  const activeRules = store.activeRules ?? (store.activeRules = {});
  const prevVersion = activeRules[routineId]?.version ?? 0;
  const version = prevVersion + 1;
  activeRules[routineId] = {
    rule,
    version,
    approvedAt: options.now ?? Date.now(),
    approvedBy: options.approvedBy?.trim() || "Owner",
  };
  saveRoutinesPilotStore(dataDir, store);
  return { ok: true, version };
}

/** Proposal 33: Requires separate explicit approval before activating a new schedule or delivery destination. */
export function updateRoutineScheduleDestination(
  dataDir: string,
  input: { routineId: string; schedule: string; destination: string; approved?: boolean },
): RoutineConfigApproval {
  const store = readRoutinesPilotStore(dataDir);
  const prev = store.approvals[input.routineId];
  const approvedSchedule = input.approved ? input.schedule : (prev?.approvedSchedule ?? null);
  const approvedDestination = input.approved ? input.destination : (prev?.approvedDestination ?? null);
  const approval: RoutineConfigApproval = {
    routineId: input.routineId,
    schedule: input.schedule,
    destination: input.destination,
    approvedSchedule,
    approvedDestination,
    requiresApproval: approvedSchedule !== input.schedule || approvedDestination !== input.destination,
  };
  store.approvals[input.routineId] = approval;
  saveRoutinesPilotStore(dataDir, store);
  return approval;
}

/** Proposal 35: Refreshes ONLY field-guide sections whose linked input file hashes changed, strictly protecting owner notes. */
export function syncProjectFieldGuide(
  dataDir: string,
  projectId: string,
  sections: Array<{
    id: string;
    title: string;
    linkedFiles: readonly string[];
    fileContents: Record<string, string>;
    generatedContent: string;
    ownerNotes?: string;
  }>,
  now = Date.now(),
): { guide: ProjectFieldGuide; refreshedSectionIds: string[]; untouchedSectionIds: string[]; protectedOwnerNotes: string[] } {
  const store = readRoutinesPilotStore(dataDir);
  const prev = store.fieldGuides[projectId];
  const prevById = new Map((prev?.sections ?? []).map((s) => [s.id, s]));

  const refreshedSectionIds: string[] = [];
  const untouchedSectionIds: string[] = [];
  const protectedOwnerNotes: string[] = [];

  const nextSections: FieldGuideSection[] = sections.map((sec) => {
    const old = prevById.get(sec.id);
    const nextHashes: Record<string, string> = {};
    for (const file of sec.linkedFiles) {
      nextHashes[file] = fingerprint(sec.fileContents[file] ?? "");
    }
    const hashesUnchanged = Boolean(
      old
      && old.linkedFiles.length === sec.linkedFiles.length
      && sec.linkedFiles.every((f) => old.inputHashes[f] === nextHashes[f]),
    );

    const ownerNotes = sec.ownerNotes !== undefined ? sec.ownerNotes : (old?.ownerNotes ?? "");
    const ownerEdited = Boolean(old?.ownerEdited || (sec.ownerNotes !== undefined && sec.ownerNotes.trim().length > 0));
    if (ownerEdited && old?.ownerNotes) protectedOwnerNotes.push(sec.id);

    if (hashesUnchanged && old) {
      untouchedSectionIds.push(sec.id);
      return { ...old, ownerNotes, ownerEdited };
    }
    refreshedSectionIds.push(sec.id);
    return {
      id: sec.id,
      title: sec.title,
      linkedFiles: [...sec.linkedFiles],
      inputHashes: nextHashes,
      generatedContent: sec.generatedContent,
      ownerNotes,
      ownerEdited,
      updatedAt: now,
    };
  });

  const guide: ProjectFieldGuide = { projectId, sections: nextSections, updatedAt: now };
  store.fieldGuides[projectId] = guide;
  saveRoutinesPilotStore(dataDir, store);
  return { guide, refreshedSectionIds, untouchedSectionIds, protectedOwnerNotes };
}

/** Proposal 36: Rehearses old vs new routine rules on redacted past events with strictly ZERO real deliveries. */
export interface PastRoutineEvent {
  id: string;
  summary: string;
  severity: "normal" | "exception";
  tags: string[];
  fingerprint: string;
}

export interface RoutineRuleSpec {
  includeTags: readonly string[];
  excludeTags?: readonly string[];
  dedupeByFingerprint?: boolean;
}

export interface RoutinePreviewComparison {
  surfaced: string[];
  suppressed: string[];
  repeated: string[];
  missedExceptions: string[];
  delta: { newlySurfaced: string[]; newlySuppressed: string[] };
  /** Strict invariant: previewing a routine NEVER triggers a real delivery. */
  realDeliveries: 0;
}

function evaluateRuleSet(events: readonly PastRoutineEvent[], rule: RoutineRuleSpec) {
  const inc = new Set(rule.includeTags.map((t) => t.toLowerCase()));
  const exc = new Set((rule.excludeTags ?? []).map((t) => t.toLowerCase()));
  const seenFp = new Set<string>();
  const surfaced: string[] = [];
  const suppressed: string[] = [];
  const repeated: string[] = [];
  const missedExceptions: string[] = [];

  for (const ev of events) {
    const tags = ev.tags.map((t) => t.toLowerCase());
    const matches = (inc.size === 0 || tags.some((t) => inc.has(t))) && !tags.some((t) => exc.has(t));
    if (!matches) {
      suppressed.push(ev.id);
      if (ev.severity === "exception") missedExceptions.push(ev.id);
      continue;
    }
    if (seenFp.has(ev.fingerprint)) {
      if (rule.dedupeByFingerprint !== false) {
        suppressed.push(ev.id);
      } else {
        repeated.push(ev.id);
        surfaced.push(ev.id);
      }
      continue;
    }
    seenFp.add(ev.fingerprint);
    surfaced.push(ev.id);
  }
  return { surfaced, suppressed, repeated, missedExceptions };
}

export function previewRoutineOnPastEvents(
  events: readonly PastRoutineEvent[],
  oldRule: RoutineRuleSpec,
  newRule: RoutineRuleSpec,
): RoutinePreviewComparison {
  const before = evaluateRuleSet(events, oldRule);
  const after = evaluateRuleSet(events, newRule);
  const beforeSet = new Set(before.surfaced);
  const afterSet = new Set(after.surfaced);
  return {
    surfaced: after.surfaced,
    suppressed: after.suppressed,
    repeated: after.repeated,
    missedExceptions: after.missedExceptions,
    delta: {
      newlySurfaced: after.surfaced.filter((id) => !beforeSet.has(id)),
      newlySuppressed: before.surfaced.filter((id) => !afterSet.has(id)),
    },
    realDeliveries: 0,
  };
}
