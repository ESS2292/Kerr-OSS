// Wave C2 Proposals 25, 26, 27, and 28:
// - 25: Fork one disputed comment chain into a private alternative leaving the shared draft & other comments intact.
// - 26: Apply one instruction across multiple selections with per-selection Keep/Edit/Discard and overlap detection.
// - 27: Preview safe inverse undo in a copy, preserving later human edits & flagging collisions and irreversible outside actions.
// - 28: Editable instruction queue (nextUnreadJob, recallLastQueued while unclaimed, linked correction once claimed, never report active as unsent).
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";

function hashParagraph(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

export interface SelectionRange {
  id: string;
  start: number; // paragraph index, row index, or character offset
  end: number;   // inclusive
  label: string;
  /** Stable paragraph identity surviving insertions before identical paragraphs (Proposal 26). */
  paragraphId?: string;
  /** SHA-256 hash of original paragraph content at selection time. */
  contentHash?: string;
}

export interface CommentFork {
  id: string;
  draftId: string;
  commentId: string;
  baseRevision: number;
  baseContentHash?: string;
  selection: SelectionRange;
  discussion: string[];
  proposedText: string;
  status: "private" | "adopted" | "discarded";
  createdAt: number;
}

export interface SelectionChange {
  id: string;
  selection: SelectionRange;
  beforeText: string;
  beforeHash?: string;
  afterText: string;
  afterHash?: string;
  decision: "pending" | "keep" | "edit" | "discard";
  editedText?: string;
}

export interface BatchEditOperation {
  id: string;
  draftId: string;
  baseRevision?: number;
  instruction: string;
  reversible: boolean;
  externalActionNote?: string;
  changes: SelectionChange[];
  overlappingPairs: Array<[string, string]>;
  applied: boolean;
  undone: boolean;
  at: number;
}

export interface ReviewDraft {
  id: string;
  revision: number;
  paragraphs: string[];
  /** Parallel stable paragraph IDs so insertions before identical paragraphs resolve unambiguously. */
  paragraphIds?: string[];
  pendingCommentIds: string[];
  humanEditedParagraphs: Record<number, { text: string; at: number }>;
  updatedAt: number;
}

export interface QueuedInstruction {
  id: string;
  jobId: string;
  text: string;
  unread: boolean;
  status: "queued" | "claimed" | "active" | "completed" | "recalled";
  claimedBy?: string;
  claimedAt?: number;
  corrections: Array<{ text: string; at: number }>;
  at: number;
}

export interface ReviewStoreState {
  drafts: Record<string, ReviewDraft>;
  forks: Record<string, CommentFork>;
  operations: Record<string, BatchEditOperation>;
  queue: QueuedInstruction[];
}

const storeFile = (dataDir: string) => join(dataDir, "kerr", "pilot", "review-state.json");

function emptyState(): ReviewStoreState {
  return { drafts: {}, forks: {}, operations: {}, queue: [] };
}

export function readReviewState(dataDir: string): ReviewStoreState {
  try {
    const parsed = JSON.parse(readFileSync(storeFile(dataDir), "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return emptyState();
    return { ...emptyState(), ...(parsed as Partial<ReviewStoreState>) };
  } catch {
    return emptyState();
  }
}

function saveReviewState(dataDir: string, state: ReviewStoreState): void {
  const path = storeFile(dataDir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

export function createReviewDraft(
  dataDir: string,
  input: { id?: string; paragraphs: readonly string[]; pendingCommentIds?: readonly string[] },
  now = Date.now(),
): ReviewDraft {
  const state = readReviewState(dataDir);
  const id = input.id?.trim() || `draft-${now.toString(36)}`;
  const draft: ReviewDraft = {
    id,
    revision: 1,
    paragraphs: [...input.paragraphs],
    paragraphIds: input.paragraphs.map((_, idx) => `${id}-p${idx + 1}`),
    pendingCommentIds: [...(input.pendingCommentIds ?? [])],
    humanEditedParagraphs: {},
    updatedAt: now,
  };
  state.drafts[id] = draft;
  saveReviewState(dataDir, state);
  return draft;
}

/** Inserts a new paragraph at `index`, shifting subsequent indices while preserving stable paragraphIds. */
export function insertParagraphAt(
  dataDir: string,
  draftId: string,
  index: number,
  text: string,
  now = Date.now(),
): ReviewDraft | null {
  const state = readReviewState(dataDir);
  const draft = state.drafts[draftId];
  if (!draft) return null;
  const pos = Math.max(0, Math.min(draft.paragraphs.length, Math.floor(index)));
  const ids = draft.paragraphIds && draft.paragraphIds.length === draft.paragraphs.length
    ? [...draft.paragraphIds]
    : draft.paragraphs.map((_, i) => `${draft.id}-p${i + 1}`);
  draft.paragraphs.splice(pos, 0, text);
  ids.splice(pos, 0, `${draft.id}-ins-${now.toString(36)}-${ids.length + 1}`);
  draft.paragraphIds = ids;
  // Shift humanEditedParagraphs keys >= pos
  const shiftedHuman: Record<number, { text: string; at: number }> = {};
  for (const [k, v] of Object.entries(draft.humanEditedParagraphs)) {
    const n = Number(k);
    shiftedHuman[n >= pos ? n + 1 : n] = v;
  }
  draft.humanEditedParagraphs = shiftedHuman;
  draft.revision += 1;
  draft.updatedAt = now;
  saveReviewState(dataDir, state);
  return draft;
}

/** Proposal 25: Opens a private alternative from one disputed comment without mutating the shared draft or other pending comments. */
export function forkCommentChain(
  dataDir: string,
  input: {
    draftId: string;
    commentId: string;
    selection: SelectionRange;
    discussion: readonly string[];
    proposedText: string;
  },
  now = Date.now(),
): { ok: true; fork: CommentFork; sharedDraftUnchanged: true } | { ok: false; error: string } {
  const state = readReviewState(dataDir);
  const draft = state.drafts[input.draftId];
  if (!draft) return { ok: false, error: "Draft not found" };
  const baseText = draft.paragraphs[input.selection.start] ?? "";
  const fork: CommentFork = {
    id: `fork-${now.toString(36)}-${Object.keys(state.forks).length + 1}`,
    draftId: draft.id,
    commentId: input.commentId,
    baseRevision: draft.revision,
    baseContentHash: hashParagraph(baseText),
    selection: {
      ...input.selection,
      paragraphId: input.selection.paragraphId ?? draft.paragraphIds?.[input.selection.start],
      contentHash: input.selection.contentHash ?? hashParagraph(baseText),
    },
    discussion: [...input.discussion],
    proposedText: input.proposedText,
    status: "private",
    createdAt: now,
  };
  state.forks[fork.id] = fork;
  saveReviewState(dataDir, state);
  return { ok: true, fork, sharedDraftUnchanged: true };
}

/** Proposal 25: Merges an explicitly chosen private fork only after rechecking current source content; leaves unrelated comments pending. */
export function mergeCommentFork(
  dataDir: string,
  forkId: string,
  now = Date.now(),
): { ok: true; draft: ReviewDraft; fork: CommentFork } | { ok: false; status: number; error: string } {
  const state = readReviewState(dataDir);
  const fork = state.forks[forkId];
  if (!fork) return { ok: false, status: 404, error: "Fork not found" };
  if (fork.status !== "private") return { ok: false, status: 409, error: `Fork is already ${fork.status}` };
  const draft = state.drafts[fork.draftId];
  if (!draft) return { ok: false, status: 404, error: "Draft not found" };
  const targetIdx = fork.selection.paragraphId && draft.paragraphIds
    ? draft.paragraphIds.indexOf(fork.selection.paragraphId)
    : fork.selection.start;
  if (targetIdx < 0 || targetIdx >= draft.paragraphs.length) {
    return { ok: false, status: 409, error: "Target paragraph moved or deleted; review before merging." };
  }
  const currentHash = hashParagraph(draft.paragraphs[targetIdx] ?? "");
  if (fork.baseContentHash && currentHash !== fork.baseContentHash) {
    return { ok: false, status: 409, error: "Current source paragraph changed since fork was created; re-review before merging." };
  }
  draft.paragraphs[targetIdx] = fork.proposedText;
  draft.pendingCommentIds = draft.pendingCommentIds.filter((id) => id !== fork.commentId);
  draft.revision += 1;
  draft.updatedAt = now;
  fork.status = "adopted";
  saveReviewState(dataDir, state);
  return { ok: true, draft, fork };
}

/** Detects overlapping selections before applying a batch edit. */
export function detectOverlappingSelections(selections: readonly SelectionRange[]): Array<[string, string]> {
  const overlaps: Array<[string, string]> = [];
  for (let i = 0; i < selections.length; i += 1) {
    for (let j = i + 1; j < selections.length; j += 1) {
      const a = selections[i]!;
      const b = selections[j]!;
      if (a.start <= b.end && b.start <= a.end) {
        overlaps.push([a.id, b.id]);
      }
    }
  }
  return overlaps;
}

/** Proposal 26: Applies one instruction across several selections, producing independent per-selection changes and flagging overlaps first. */
export function createMultiSelectionEdit(
  dataDir: string,
  input: {
    draftId: string;
    instruction: string;
    selections: Array<{ selection: SelectionRange; afterText: string }>;
    reversible?: boolean;
    externalActionNote?: string;
  },
  now = Date.now(),
): { ok: true; operation: BatchEditOperation; blockedByOverlap: boolean } | { ok: false; error: string } {
  const state = readReviewState(dataDir);
  const draft = state.drafts[input.draftId];
  if (!draft) return { ok: false, error: "Draft not found" };

  const overlappingPairs = detectOverlappingSelections(input.selections.map((s) => s.selection));
  const changes: SelectionChange[] = input.selections.map((item, idx) => {
    const beforeText = draft.paragraphs[item.selection.start] ?? "";
    const beforeHash = hashParagraph(beforeText);
    const stableId = item.selection.paragraphId ?? draft.paragraphIds?.[item.selection.start];
    return {
      id: `chg-${idx + 1}`,
      selection: {
        ...item.selection,
        ...(stableId ? { paragraphId: stableId } : {}),
        contentHash: item.selection.contentHash ?? beforeHash,
      },
      beforeText,
      beforeHash,
      afterText: item.afterText,
      afterHash: hashParagraph(item.afterText),
      decision: "pending",
    };
  });

  const op: BatchEditOperation = {
    id: `op-${now.toString(36)}-${Object.keys(state.operations).length + 1}`,
    draftId: draft.id,
    baseRevision: draft.revision,
    instruction: input.instruction.trim(),
    reversible: input.reversible !== false,
    ...(input.externalActionNote ? { externalActionNote: input.externalActionNote } : {}),
    changes,
    overlappingPairs,
    applied: false,
    undone: false,
    at: now,
  };
  state.operations[op.id] = op;
  saveReviewState(dataDir, state);
  return { ok: true, operation: op, blockedByOverlap: overlappingPairs.length > 0 };
}

function resolveChangeIndex(
  draft: ReviewDraft,
  chg: SelectionChange,
  expectedText: string,
  expectedHash?: string,
): { ok: true; index: number; moved: boolean } | { ok: false; conflict: "moved-ambiguous" | "content-changed" | "missing"; reason: string } {
  const targetHash = expectedHash ?? hashParagraph(expectedText);
  // 1. Prefer stable paragraphId when present (handles paragraph insertion before two identical ranges!).
  if (chg.selection.paragraphId && draft.paragraphIds) {
    const byId = draft.paragraphIds.indexOf(chg.selection.paragraphId);
    if (byId >= 0) {
      const actual = draft.paragraphs[byId] ?? "";
      if (hashParagraph(actual) !== targetHash) {
        return { ok: false, conflict: "content-changed", reason: `Selection ${chg.selection.label} changed since preview.` };
      }
      return { ok: true, index: byId, moved: byId !== chg.selection.start };
    }
  }
  // 2. Fall back to index ONLY when content hash matches AND no other identical paragraphs make a shift ambiguous.
  const atIdx = chg.selection.start;
  const exactMatches = draft.paragraphs
    .map((p, idx) => (hashParagraph(p) === targetHash ? idx : -1))
    .filter((idx) => idx >= 0);
  if (atIdx >= 0 && atIdx < draft.paragraphs.length && hashParagraph(draft.paragraphs[atIdx]!) === targetHash) {
    return { ok: true, index: atIdx, moved: false };
  }
  if (exactMatches.length === 1) {
    return { ok: true, index: exactMatches[0]!, moved: true };
  }
  if (exactMatches.length > 1) {
    return {
      ok: false,
      conflict: "moved-ambiguous",
      reason: `Selection ${chg.selection.label} shifted and matches ${exactMatches.length} identical paragraphs; confirm target before applying.`,
    };
  }
  return { ok: false, conflict: "content-changed", reason: `Selection ${chg.selection.label} moved or changed since preview.` };
}

/** Proposal 26: Applies independent Keep/Edit/Discard decisions for each selection, resolving moved ranges by stable ID or flagging conflicts. */
export function applySelectionDecisions(
  dataDir: string,
  operationId: string,
  decisions: Record<string, { decision: "keep" | "edit" | "discard"; editedText?: string }>,
  now = Date.now(),
  options?: { confirmMoved?: boolean },
): { ok: true; draft: ReviewDraft; operation: BatchEditOperation; resolvedIndices?: Record<string, number> } | { ok: false; error: string; conflict?: string } {
  const state = readReviewState(dataDir);
  const op = state.operations[operationId];
  if (!op) return { ok: false, error: "Operation not found" };
  if (op.overlappingPairs.length > 0) return { ok: false, error: "Resolve overlapping selections before applying" };
  const draft = state.drafts[op.draftId];
  if (!draft) return { ok: false, error: "Draft not found" };

  // Pre-validate every non-discarded change before mutating the draft.
  const planned: Array<{ chg: SelectionChange; index: number; choice: { decision: "keep" | "edit" | "discard"; editedText?: string } }> = [];
  for (const chg of op.changes) {
    const choice = decisions[chg.id] ?? { decision: "keep" as const };
    if (choice.decision === "discard") {
      planned.push({ chg, index: chg.selection.start, choice });
      continue;
    }
    const resolved = resolveChangeIndex(draft, chg, chg.beforeText, chg.beforeHash);
    if (!resolved.ok) {
      return { ok: false, error: resolved.reason, conflict: resolved.conflict };
    }
    if (resolved.moved && options?.confirmMoved === false) {
      return { ok: false, error: `Selection ${chg.selection.label} moved from index ${chg.selection.start} to ${resolved.index}; confirmation required.`, conflict: "moved" };
    }
    planned.push({ chg, index: resolved.index, choice });
  }

  const resolvedIndices: Record<string, number> = {};
  for (const { chg, index, choice } of planned) {
    chg.decision = choice.decision;
    if (choice.decision === "edit" && typeof choice.editedText === "string") {
      chg.editedText = choice.editedText;
      chg.afterHash = hashParagraph(choice.editedText);
      chg.selection = { ...chg.selection, start: index, end: index };
      draft.paragraphs[index] = choice.editedText;
      resolvedIndices[chg.id] = index;
    } else if (choice.decision === "keep") {
      chg.afterHash = hashParagraph(chg.afterText);
      chg.selection = { ...chg.selection, start: index, end: index };
      draft.paragraphs[index] = chg.afterText;
      resolvedIndices[chg.id] = index;
    }
  }
  op.applied = true;
  draft.revision += 1;
  draft.updatedAt = now;
  saveReviewState(dataDir, state);
  return { ok: true, draft, operation: op, resolvedIndices };
}

/** Records a later human manual rewrite of a paragraph so safe undo detects the collision and preserves the human text. */
export function manualEditParagraph(
  dataDir: string,
  draftId: string,
  paragraphIndex: number,
  text: string,
  now = Date.now(),
): ReviewDraft | null {
  const state = readReviewState(dataDir);
  const draft = state.drafts[draftId];
  if (!draft || paragraphIndex < 0 || paragraphIndex >= draft.paragraphs.length) return null;
  draft.paragraphs[paragraphIndex] = text;
  draft.humanEditedParagraphs[paragraphIndex] = { text, at: now };
  draft.revision += 1;
  draft.updatedAt = now;
  saveReviewState(dataDir, state);
  return draft;
}

export interface SafeUndoPreview {
  operationId: string;
  reversible: boolean;
  externalActionWarning?: string;
  previewParagraphs: string[];
  restoredIndices: number[];
  collisions: Array<{ index: number; currentHumanText: string; operationBeforeText: string; action: "preserved-human-edit" }>;
}

/** Proposal 27: Previews the inverse change in a copy first, detecting collisions with later human edits and non-reversible outside actions. */
export function previewSafeUndo(dataDir: string, operationId: string): SafeUndoPreview | null {
  const state = readReviewState(dataDir);
  const op = state.operations[operationId];
  if (!op) return null;
  const draft = state.drafts[op.draftId];
  if (!draft) return null;

  const previewParagraphs = [...draft.paragraphs];
  const restoredIndices: number[] = [];
  const collisions: SafeUndoPreview["collisions"] = [];

  if (!op.reversible) {
    return {
      operationId: op.id,
      reversible: false,
      externalActionWarning: op.externalActionNote || "This outside action cannot be reversed by local history.",
      previewParagraphs,
      restoredIndices: [],
      collisions: [],
    };
  }

  for (const chg of op.changes) {
    if (chg.decision === "discard") continue;
    const expectedAfter = chg.decision === "edit" ? (chg.editedText ?? chg.afterText) : chg.afterText;
    const resolved = resolveChangeIndex(draft, chg, expectedAfter, chg.afterHash);
    if (!resolved.ok) {
      const idx = chg.selection.paragraphId && draft.paragraphIds
        ? Math.max(0, draft.paragraphIds.indexOf(chg.selection.paragraphId))
        : chg.selection.start;
      collisions.push({
        index: idx,
        currentHumanText: draft.paragraphs[idx] ?? "",
        operationBeforeText: chg.beforeText,
        action: "preserved-human-edit",
      });
      continue;
    }
    const idx = resolved.index;
    const current = draft.paragraphs[idx] ?? "";
    const humanEdit = draft.humanEditedParagraphs[idx];
    if ((humanEdit && humanEdit.at >= op.at) || current !== expectedAfter) {
      collisions.push({
        index: idx,
        currentHumanText: current,
        operationBeforeText: chg.beforeText,
        action: "preserved-human-edit",
      });
    } else {
      previewParagraphs[idx] = chg.beforeText;
      restoredIndices.push(idx);
    }
  }

  return {
    operationId: op.id,
    reversible: true,
    previewParagraphs,
    restoredIndices,
    collisions,
  };
}

/** Proposal 27: Executes safe undo preserving later human edits while restoring untouched selections. */
export function applySafeUndo(
  dataDir: string,
  operationId: string,
  now = Date.now(),
): { ok: true; draft: ReviewDraft; preview: SafeUndoPreview } | { ok: false; error: string; preview?: SafeUndoPreview } {
  const preview = previewSafeUndo(dataDir, operationId);
  if (!preview) return { ok: false, error: "Operation or draft not found" };
  if (!preview.reversible) return { ok: false, error: preview.externalActionWarning || "Irreversible outside action", preview };
  const state = readReviewState(dataDir);
  const op = state.operations[operationId]!;
  const draft = state.drafts[op.draftId]!;
  draft.paragraphs = [...preview.previewParagraphs];
  draft.revision += 1;
  draft.updatedAt = now;
  op.undone = true;
  saveReviewState(dataDir, state);
  return { ok: true, draft, preview };
}

/** Proposal 28: Editable queue operations (nextUnreadJob, recallLastQueued while unclaimed, claimed correction). */
export function enqueueInstruction(dataDir: string, jobId: string, text: string, now = Date.now()): QueuedInstruction {
  const state = readReviewState(dataDir);
  const item: QueuedInstruction = {
    id: `q-${now.toString(36)}-${state.queue.length + 1}`,
    jobId: jobId.trim(),
    text: text.trim(),
    unread: true,
    status: "queued",
    corrections: [],
    at: now,
  };
  state.queue.push(item);
  saveReviewState(dataDir, state);
  return item;
}

export function claimQueuedInstruction(dataDir: string, instructionId: string, workerId: string, now = Date.now()): QueuedInstruction | null {
  const state = readReviewState(dataDir);
  const item = state.queue.find((q) => q.id === instructionId);
  if (!item || item.status !== "queued") return null;
  item.status = "active";
  item.claimedBy = workerId.trim();
  item.claimedAt = now;
  saveReviewState(dataDir, state);
  return item;
}

export function nextUnreadQueuedJob(dataDir: string): QueuedInstruction | null {
  const state = readReviewState(dataDir);
  return state.queue.find((q) => q.unread && q.status !== "recalled") ?? null;
}

export function recallOrCorrectLastInstruction(
  dataDir: string,
  correctionText?: string,
  now = Date.now(),
): {
  action: "recalled" | "active-needs-correction" | "corrected" | "empty";
  item?: QueuedInstruction;
  reportedAsUnsent: boolean;
} {
  const state = readReviewState(dataDir);
  const last = [...state.queue].reverse().find((q) => q.status !== "recalled");
  if (!last) return { action: "empty", reportedAsUnsent: false };
  if (last.status === "queued") {
    last.status = "recalled";
    last.unread = false;
    saveReviewState(dataDir, state);
    return { action: "recalled", item: last, reportedAsUnsent: true };
  }
  // Once claimed/active, NEVER report an active task as unsent: show where it went and offer/attach a correction!
  if (correctionText?.trim()) {
    last.corrections.push({ text: correctionText.trim(), at: now });
    saveReviewState(dataDir, state);
    return { action: "corrected", item: last, reportedAsUnsent: false };
  }
  return { action: "active-needs-correction", item: last, reportedAsUnsent: false };
}
