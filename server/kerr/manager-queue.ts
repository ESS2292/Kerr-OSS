// Server-backed durable queue and server-side dispatcher for Agent Manager follow-up tasks.
// Tasks remain on disk until dispatch is explicitly acknowledged with a receipt, survive failed
// sends and server restarts, serialize claims with fencing tokens, and reconcile receipts before retry.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  evaluateQueuedTask,
  type QueuedTask,
  type QueueRowSnapshot,
  type QueueSessionSnapshot,
  type QueueTrigger,
  type ThreadTurnOutcome,
} from "../../shared/manager-queue.ts";
import { readJsonSafe, writeAtomicJson } from "./atomic-json.ts";
import { evaluateActionAgainstIntentLedger } from "./intent-ledger.ts";

const CLAIM_LEASE_MS = 30_000;
const MAX_RECEIPTS = 50;
const MAX_OUTCOMES = 500;
const VALID_SEND_ID = /^[A-Za-z0-9_-]{16,80}$/;

interface ManagerQueueFile {
  version: 1;
  tasks: QueuedTask[];
  outcomes: Record<string, ThreadTurnOutcome>;
}

export interface EnqueueManagerTaskInput {
  id?: string;
  threadId: string;
  profileId: string;
  afterThreadId: string;
  afterAttemptId?: string;
  prompt: string;
  at?: number;
  afterBaselineAt?: number;
  trigger?: QueueTrigger;
  operationId?: string;
  sendId?: string;
}

export type ManagerQueueClaimResult =
  | { ok: true; task: QueuedTask; claimToken: string }
  | { ok: false; code: "not_found" | "already_dispatched" | "cancelled" | "cancelled_by_intent" | "held_for_review" | "in_flight"; error: string; task?: QueuedTask };

export type ManagerQueueMutationResult =
  | { ok: true; task: QueuedTask }
  | { ok: false; code?: "not_found" | "stale_claim" | "already_dispatched" | "already_claimed"; error: string; task?: QueuedTask };

export interface ManagerQueueStore {
  list(): { tasks: QueuedTask[]; receipts: QueuedTask[]; outcomes: Record<string, ThreadTurnOutcome> };
  get(id: string): QueuedTask | null;
  enqueue(input: EnqueueManagerTaskInput): QueuedTask;
  claim(id: string, now?: number): ManagerQueueClaimResult;
  acknowledge(id: string, receiptId: string, now?: number, claimToken?: string): ManagerQueueMutationResult;
  recordFailure(
    id: string,
    errorMessage: string,
    opts?: { pause?: boolean; unresolved?: boolean; now?: number; claimToken?: string },
  ): ManagerQueueMutationResult;
  setPaused(id: string, reason: string): ManagerQueueMutationResult;
  cancel(id: string): ManagerQueueMutationResult;
  /** Proposal 28: Conditional recall succeeding ONLY if the task is still unclaimed ("queued"). */
  recallIfUnclaimed(id: string): ManagerQueueMutationResult;
  noteTurnCompleted(threadId: string, outcome: ThreadTurnOutcome): void;
  outcomeOf(threadId: string): ThreadTurnOutcome | undefined;
}

function makeSendId(): string {
  return `mq_${randomUUID().replace(/-/g, "")}`;
}

function makeClaimToken(): string {
  return `clm_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

function normalizeTrigger(trigger: unknown): QueueTrigger {
  return trigger === "after-any" ? "after-any" : "after-success";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizeTask(raw: unknown): QueuedTask | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const threadId = typeof raw.threadId === "string" ? raw.threadId.trim() : "";
  const profileId = typeof raw.profileId === "string" ? raw.profileId.trim() : "";
  const afterThreadId = typeof raw.afterThreadId === "string" ? raw.afterThreadId.trim() : "";
  const prompt = typeof raw.prompt === "string" ? raw.prompt : "";
  if (!id || !threadId || !profileId || !afterThreadId || !prompt.trim()) return null;
  const at = typeof raw.at === "number" && Number.isFinite(raw.at) ? raw.at : Date.now();
  const afterBaselineAt = typeof raw.afterBaselineAt === "number" && Number.isFinite(raw.afterBaselineAt) ? raw.afterBaselineAt : at;
  const sendId = typeof raw.sendId === "string" && VALID_SEND_ID.test(raw.sendId) ? raw.sendId : makeSendId();
  const rawStatus = raw.status;
  // On load after a restart, any task left in "dispatching" was interrupted mid-flight and recovers to "queued" with unresolved=true.
  const interrupted = rawStatus === "dispatching";
  const status: QueuedTask["status"] =
    rawStatus === "dispatched" || rawStatus === "cancelled" || rawStatus === "paused" || rawStatus === "queued"
      ? rawStatus
      : "queued";
  const attempts = typeof raw.attempts === "number" && Number.isFinite(raw.attempts) && raw.attempts >= 0 ? Math.floor(raw.attempts) : 0;
  return {
    id,
    threadId,
    profileId,
    afterThreadId,
    ...(typeof raw.afterAttemptId === "string" && raw.afterAttemptId.trim() ? { afterAttemptId: raw.afterAttemptId.trim() } : {}),
    prompt,
    at,
    trigger: normalizeTrigger(raw.trigger),
    status,
    operationId: typeof raw.operationId === "string" && raw.operationId.trim() ? raw.operationId.trim() : `op_${sendId}`,
    sendId,
    afterBaselineAt,
    attempts,
    ...(typeof raw.lastAttemptAt === "number" ? { lastAttemptAt: raw.lastAttemptAt } : {}),
    ...(typeof raw.lastError === "string" && raw.lastError ? { lastError: raw.lastError } : {}),
    ...(typeof raw.acknowledgedAt === "number" ? { acknowledgedAt: raw.acknowledgedAt } : {}),
    ...(typeof raw.receiptId === "string" && raw.receiptId ? { receiptId: raw.receiptId } : {}),
    ...(typeof raw.pauseReason === "string" && raw.pauseReason ? { pauseReason: raw.pauseReason } : {}),
    ...(interrupted || raw.unresolved === true ? { unresolved: true } : {}),
  };
}

export function createManagerQueueStore(dataDir: string, nowFn: () => number = Date.now): ManagerQueueStore {
  const filePath = join(dataDir, "kerr", "manager-queue.json");
  const raw = readJsonSafe<Partial<ManagerQueueFile>>(filePath, { version: 1, tasks: [], outcomes: {} });
  let tasks: QueuedTask[] = Array.isArray(raw.tasks)
    ? raw.tasks.map(sanitizeTask).filter((task): task is QueuedTask => task !== null)
    : [];
  const outcomes: Record<string, ThreadTurnOutcome> = {};
  if (isRecord(raw.outcomes)) {
    for (const [threadId, value] of Object.entries(raw.outcomes)) {
      if (isRecord(value) && typeof value.ok === "boolean" && typeof value.at === "number") {
        outcomes[threadId] = {
          ...(typeof value.turnId === "string" ? { turnId: value.turnId } : {}),
          ...(typeof value.attemptId === "string" ? { attemptId: value.attemptId } : {}),
          ok: value.ok,
          at: value.at,
          ...(typeof value.stopReason === "string" ? { stopReason: value.stopReason } : {}),
        };
      }
    }
  }

  function prune(): void {
    const active = tasks.filter((t) => t.status === "queued" || t.status === "dispatching" || t.status === "paused");
    const dispatched = tasks
      .filter((t) => t.status === "dispatched")
      .sort((a, b) => (b.acknowledgedAt ?? b.at) - (a.acknowledgedAt ?? a.at))
      .slice(0, MAX_RECEIPTS);
    tasks = [...active, ...dispatched];
    const entries = Object.entries(outcomes);
    if (entries.length > MAX_OUTCOMES) {
      entries.sort((a, b) => b[1].at - a[1].at);
      for (const [key] of entries.slice(MAX_OUTCOMES)) delete outcomes[key];
    }
  }

  function save(): void {
    prune();
    writeAtomicJson(filePath, { version: 1, tasks, outcomes } satisfies ManagerQueueFile);
  }

  // Persist recovery immediately if any interrupted "dispatching" task was restored on startup.
  if (Array.isArray(raw.tasks) && raw.tasks.some((item) => isRecord(item) && item.status === "dispatching")) {
    save();
  }

  return {
    list() {
      const now = nowFn();
      let recovered = false;
      for (const task of tasks) {
        if (task.status === "dispatching" && typeof task.claimExpiresAt === "number" && task.claimExpiresAt <= now) {
          task.status = "queued";
          task.unresolved = true;
          delete task.claimExpiresAt;
          delete task.claimToken;
          recovered = true;
        }
      }
      if (recovered) save();
      return {
        tasks: tasks
          .filter((t) => t.status === "queued" || t.status === "dispatching" || t.status === "paused")
          .map((t) => ({ ...t })),
        receipts: tasks
          .filter((t) => t.status === "dispatched")
          .sort((a, b) => (b.acknowledgedAt ?? b.at) - (a.acknowledgedAt ?? a.at))
          .slice(0, MAX_RECEIPTS)
          .map((t) => ({ ...t })),
        outcomes: Object.fromEntries(Object.entries(outcomes).map(([k, v]) => [k, { ...v }])),
      };
    },

    get(id) {
      const found = tasks.find((t) => t.id === id);
      return found ? { ...found } : null;
    },

    enqueue(input) {
      const existing = tasks.find((t) =>
        (input.id && t.id === input.id)
        || (input.sendId && t.sendId === input.sendId)
        || (input.operationId && t.operationId === input.operationId),
      );
      if (existing) return { ...existing };
      const now = typeof input.at === "number" && Number.isFinite(input.at) ? input.at : nowFn();
      const id = input.id?.trim() || `${input.threadId}-${now.toString(36)}-${randomUUID().slice(0, 6)}`;
      const sendId = input.sendId && VALID_SEND_ID.test(input.sendId) ? input.sendId : makeSendId();
      const operationId = input.operationId?.trim() || `op_${sendId}`;
      const task: QueuedTask = {
        id,
        threadId: input.threadId.trim(),
        profileId: input.profileId.trim(),
        afterThreadId: input.afterThreadId.trim(),
        ...(input.afterAttemptId?.trim() ? { afterAttemptId: input.afterAttemptId.trim() } : {}),
        prompt: input.prompt,
        at: now,
        trigger: normalizeTrigger(input.trigger),
        status: "queued",
        operationId,
        sendId,
        afterBaselineAt: typeof input.afterBaselineAt === "number" && Number.isFinite(input.afterBaselineAt) ? input.afterBaselineAt : now,
        attempts: 0,
      };
      tasks.push(task);
      save();
      return { ...task };
    },

    claim(id, now = nowFn()) {
      const task = tasks.find((t) => t.id === id);
      if (!task) return { ok: false, code: "not_found", error: "Queued task not found." };
      if (task.status === "dispatched") {
        return { ok: false, code: "already_dispatched", error: "Task already dispatched.", task: { ...task } };
      }
      if (task.status === "cancelled") {
        return { ok: false, code: "cancelled", error: "Task was cancelled.", task: { ...task } };
      }
      if (task.status === "dispatching" && typeof task.claimExpiresAt === "number" && task.claimExpiresAt > now) {
        return { ok: false, code: "in_flight", error: "Task dispatch is already in flight.", task: { ...task } };
      }
      // Proposal 09: Consult the live host intent ledger at queue claim before granting a worker claim!
      const intentCheck = evaluateActionAgainstIntentLedger(dataDir, {
        threadId: task.threadId,
        extraThreadIds: [task.afterThreadId],
        actionText: task.prompt,
      });
      if (intentCheck.status === "blocked") {
        task.status = "cancelled";
        task.pauseReason = intentCheck.reason;
        delete task.claimExpiresAt;
        delete task.claimToken;
        save();
        return { ok: false, code: "cancelled_by_intent", error: intentCheck.reason, task: { ...task } };
      }
      if (intentCheck.status === "hold_ambiguous") {
        task.status = "paused";
        task.pauseReason = intentCheck.reason;
        delete task.claimExpiresAt;
        delete task.claimToken;
        save();
        return { ok: false, code: "held_for_review", error: intentCheck.reason, task: { ...task } };
      }
      const claimToken = makeClaimToken();
      task.status = "dispatching";
      task.attempts += 1;
      task.lastAttemptAt = now;
      task.claimToken = claimToken;
      task.claimExpiresAt = now + CLAIM_LEASE_MS;
      delete task.pauseReason;
      save();
      return { ok: true, task: { ...task }, claimToken };
    },

    acknowledge(id, receiptId, now = nowFn(), claimToken) {
      const task = tasks.find((t) => t.id === id);
      if (!task) return { ok: false, code: "not_found", error: "Queued task not found." };
      if (task.status === "dispatched") return { ok: true, task: { ...task } };
      if (claimToken && task.claimToken && task.claimToken !== claimToken) {
        return { ok: false, code: "stale_claim", error: "Claim expired or superseded by a later claimant." };
      }
      if (claimToken && task.status !== "dispatching") {
        return { ok: false, code: "stale_claim", error: "Claim is no longer active." };
      }
      task.status = "dispatched";
      task.acknowledgedAt = now;
      task.receiptId = receiptId.trim() || task.sendId;
      delete task.claimExpiresAt;
      delete task.claimToken;
      delete task.lastError;
      delete task.pauseReason;
      delete task.unresolved;
      save();
      return { ok: true, task: { ...task } };
    },

    recordFailure(id, errorMessage, opts) {
      const task = tasks.find((t) => t.id === id);
      if (!task) return { ok: false, code: "not_found", error: "Queued task not found." };
      if (task.status === "dispatched" || task.status === "cancelled") {
        return { ok: true, task: { ...task } };
      }
      if (opts?.claimToken && task.claimToken && task.claimToken !== opts.claimToken) {
        return { ok: false, code: "stale_claim", error: "Claim expired or superseded by a later claimant." };
      }
      const now = opts?.now ?? nowFn();
      const detail = errorMessage.trim().slice(0, 500) || "Dispatch failed.";
      task.status = opts?.pause ? "paused" : "queued";
      task.lastAttemptAt = now;
      task.lastError = detail;
      if (opts?.pause) task.pauseReason = detail;
      if (opts?.unresolved) task.unresolved = true;
      delete task.claimExpiresAt;
      delete task.claimToken;
      save();
      return { ok: true, task: { ...task } };
    },

    setPaused(id, reason) {
      const task = tasks.find((t) => t.id === id);
      if (!task) return { ok: false, code: "not_found", error: "Queued task not found." };
      if (task.status === "dispatched" || task.status === "cancelled") {
        return { ok: true, task: { ...task } };
      }
      const clean = reason.trim().slice(0, 300);
      if (task.status === "paused" && task.pauseReason === clean) return { ok: true, task: { ...task } };
      task.status = "paused";
      task.pauseReason = clean;
      delete task.claimExpiresAt;
      delete task.claimToken;
      save();
      return { ok: true, task: { ...task } };
    },

    cancel(id) {
      const task = tasks.find((t) => t.id === id);
      if (!task) return { ok: false, code: "not_found", error: "Queued task not found." };
      if (task.status === "dispatched") return { ok: false, code: "already_dispatched", error: "Task already dispatched." };
      task.status = "cancelled";
      delete task.claimExpiresAt;
      delete task.claimToken;
      delete task.unresolved;
      save();
      return { ok: true, task: { ...task } };
    },

    recallIfUnclaimed(id) {
      const task = tasks.find((t) => t.id === id);
      if (!task) return { ok: false, code: "not_found", error: "Queued task not found." };
      if (task.status === "dispatched") {
        return {
          ok: false,
          code: "already_dispatched",
          error: `Already dispatched to ${task.profileId} (receipt ${task.receiptId ?? task.sendId}). Send a linked correction instead.`,
          task: { ...task },
        };
      }
      if (task.status === "dispatching") {
        return {
          ok: false,
          code: "already_claimed",
          error: `Already claimed by ${task.profileId}. Wait for receipt or send a linked correction.`,
          task: { ...task },
        };
      }
      task.status = "cancelled";
      delete task.claimExpiresAt;
      delete task.claimToken;
      delete task.unresolved;
      save();
      return { ok: true, task: { ...task } };
    },

    noteTurnCompleted(threadId, outcome) {
      if (!threadId) return;
      outcomes[threadId] = { ...outcome };
      save();
    },

    outcomeOf(threadId) {
      const found = outcomes[threadId];
      return found ? { ...found } : undefined;
    },
  };
}

export interface ManagerQueueDispatcherDeps {
  store: ManagerQueueStore;
  /** Returns current prerequisite session state from server store. */
  getSession(threadId: string): QueueSessionSnapshot | undefined;
  /** Optional rows for open-ask checks. */
  getRows?(threadId: string): readonly QueueRowSnapshot[] | undefined;
  /** Reconciles an already-accepted message or queued item matching `task.sendId` before sending again. */
  reconcileReceipt(task: QueuedTask): Promise<string | null>;
  /** Dispatches the queued task using `task.sendId` and returns the canonical message/queue receipt ID. */
  dispatchTask(task: QueuedTask): Promise<{ receiptId: string }>;
  now?: () => number;
  onEvent?: (event: { kind: "dispatched" | "reconciled" | "paused" | "failed"; taskId: string; detail?: string }) => void;
}

export interface ManagerQueueDispatchPass {
  dispatched: string[];
  reconciled: string[];
  paused: string[];
  failed: string[];
}

export interface ManagerQueueDispatcher {
  runPass(): Promise<ManagerQueueDispatchPass>;
  onTurnCompleted(threadId: string, outcome: ThreadTurnOutcome): Promise<ManagerQueueDispatchPass>;
  recover(): Promise<ManagerQueueDispatchPass>;
}

/**
 * Server-owned serialized Manager queue dispatcher.
 * Triggered by terminal outcomes, restart recovery, and explicit reconcile requests — never a renderer timer.
 */
export function createManagerQueueDispatcher(deps: ManagerQueueDispatcherDeps): ManagerQueueDispatcher {
  const nowFn = deps.now ?? Date.now;
  let running: Promise<ManagerQueueDispatchPass> | null = null;
  let rerunRequested = false;

  async function executeOnce(): Promise<ManagerQueueDispatchPass> {
    const dispatched: string[] = [];
    const reconciled: string[] = [];
    const paused: string[] = [];
    const failed: string[] = [];
    const snapshot = deps.store.list();
    const now = nowFn();

    for (const task of snapshot.tasks) {
      const dep = deps.getSession(task.afterThreadId);
      const outcome = snapshot.outcomes[task.afterThreadId];
      const rows = deps.getRows?.(task.afterThreadId);
      const verdict = evaluateQueuedTask(task, dep, outcome, rows, now);

      if (verdict.action === "pause") {
        if (task.status !== "paused" || task.pauseReason !== verdict.reason) {
          deps.store.setPaused(task.id, verdict.reason);
          deps.onEvent?.({ kind: "paused", taskId: task.id, detail: verdict.reason });
        }
        paused.push(task.id);
        continue;
      }
      if (verdict.action !== "dispatch") continue;

      const claimed = deps.store.claim(task.id, nowFn());
      if (!claimed.ok) continue;
      const { claimToken } = claimed;

      // Always reconcile first before sending so interrupted/expired claims or lost acks never duplicate delivery!
      try {
        const existingReceipt = await deps.reconcileReceipt(claimed.task);
        if (existingReceipt) {
          const ack = deps.store.acknowledge(claimed.task.id, existingReceipt, nowFn(), claimToken);
          if (ack.ok) {
            reconciled.push(claimed.task.id);
            deps.onEvent?.({ kind: "reconciled", taskId: claimed.task.id, detail: existingReceipt });
          }
          continue;
        }
      } catch {
        // Fall through to dispatch/failure handling below if reconcile probe threw transiently.
      }

      try {
        const receipt = await deps.dispatchTask(claimed.task);
        const ack = deps.store.acknowledge(claimed.task.id, receipt.receiptId, nowFn(), claimToken);
        if (ack.ok) {
          dispatched.push(claimed.task.id);
          deps.onEvent?.({ kind: "dispatched", taskId: claimed.task.id, detail: receipt.receiptId });
        }
      } catch (error) {
        // On any dispatch error (including lost ack / timeout / 502), reconcile immediately before marking unresolved!
        try {
          const acceptedAfterError = await deps.reconcileReceipt(claimed.task);
          if (acceptedAfterError) {
            const ack = deps.store.acknowledge(claimed.task.id, acceptedAfterError, nowFn(), claimToken);
            if (ack.ok) {
              reconciled.push(claimed.task.id);
              deps.onEvent?.({ kind: "reconciled", taskId: claimed.task.id, detail: acceptedAfterError });
              continue;
            }
          }
        } catch {
          // Still unresolved.
        }
        const message = error instanceof Error ? error.message : String(error);
        deps.store.recordFailure(claimed.task.id, message, { unresolved: true, now: nowFn(), claimToken });
        failed.push(claimed.task.id);
        deps.onEvent?.({ kind: "failed", taskId: claimed.task.id, detail: message });
      }
    }

    return { dispatched, reconciled, paused, failed };
  }

  function runPass(): Promise<ManagerQueueDispatchPass> {
    if (running) {
      rerunRequested = true;
      return running;
    }
    running = (async () => {
      let last = await executeOnce();
      while (rerunRequested) {
        rerunRequested = false;
        const next = await executeOnce();
        last = {
          dispatched: [...last.dispatched, ...next.dispatched],
          reconciled: [...last.reconciled, ...next.reconciled],
          paused: [...last.paused, ...next.paused],
          failed: [...last.failed, ...next.failed],
        };
      }
      return last;
    })().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    runPass,
    async onTurnCompleted(threadId, outcome) {
      deps.store.noteTurnCompleted(threadId, outcome);
      return runPass();
    },
    recover() {
      return runPass();
    },
  };
}
