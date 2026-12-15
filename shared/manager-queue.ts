// Shared contract and prerequisite evaluator for the Agent Manager follow-up queue.
// Pure logic with zero Node/DOM imports so server and UI agree on every transition.

export type QueueTrigger = "after-success" | "after-any";
export type QueuedTaskStatus = "queued" | "dispatching" | "paused" | "dispatched" | "cancelled";

export interface ThreadTurnOutcome {
  turnId?: string;
  attemptId?: string;
  ok: boolean;
  at: number;
  stopReason?: string;
}

export interface QueuedTask {
  id: string;
  threadId: string;
  profileId: string;
  afterThreadId: string;
  /** Optional named prerequisite attempt or turn ID that must settle to release this task. */
  afterAttemptId?: string;
  prompt: string;
  at: number;
  /** Default is "after-success". "after-any" is only enabled when explicitly selected (e.g. cleanup). */
  trigger: QueueTrigger;
  status: QueuedTaskStatus;
  /** Persisted operation ID recorded before task creation or dispatch so retries reconcile cleanly. */
  operationId?: string;
  /** Stable idempotency key sent as `sendId` so retries and reconnects produce one receipt. */
  sendId: string;
  /** Timestamp recorded when queued; prerequisite must settle strictly after this to trigger. */
  afterBaselineAt: number;
  attempts: number;
  lastAttemptAt?: number;
  lastError?: string;
  claimToken?: string;
  claimExpiresAt?: number;
  acknowledgedAt?: number;
  receiptId?: string;
  pauseReason?: string;
  /** True when a prior send ended with an ambiguous error/lost ack and must reconcile before retry. */
  unresolved?: boolean;
}

export interface QueueSessionSnapshot {
  threadId: string;
  state: "running" | "needs-you" | "idle" | "failed";
  updatedAt: number;
}

export interface QueueRowSnapshot {
  kind: "user" | "agent" | "tool" | "turn" | "ask";
  id?: string;
  at: number;
  ok?: boolean;
  resolved?: string;
}

export type QueueEvaluation =
  | { action: "dispatch"; reason: string }
  | { action: "wait"; reason: string }
  | { action: "pause"; reason: string }
  | { action: "done"; reason: string };

/**
 * Decides whether a queued follow-up may dispatch now.
 * - Missing, running, or waiting (`needs-you` / open ask) prerequisites NEVER trigger a follow-up.
 * - A newer idle timestamp without a recorded terminal outcome CANNOT release dependent work.
 * - When `afterAttemptId` is bound, only a terminal outcome for that named attempt/turn satisfies it.
 * - Failed prerequisites pause `"after-success"` tasks and only trigger `"after-any"` when explicitly chosen.
 */
export function evaluateQueuedTask(
  task: QueuedTask,
  depSession: QueueSessionSnapshot | undefined,
  depOutcome?: ThreadTurnOutcome,
  depRows?: readonly QueueRowSnapshot[],
  now = Date.now(),
): QueueEvaluation {
  if (task.status === "dispatched" || task.status === "cancelled") {
    return { action: "done", reason: `Task already ${task.status}.` };
  }
  if (task.status === "dispatching" && typeof task.claimExpiresAt === "number" && task.claimExpiresAt > now) {
    return { action: "wait", reason: "Dispatch is already in flight." };
  }
  if (!depSession) {
    return { action: "pause", reason: "Prerequisite session is missing or not loaded." };
  }
  if (depSession.state === "running") {
    return { action: "wait", reason: "Prerequisite session is still running." };
  }
  if (depSession.state === "needs-you") {
    return { action: "wait", reason: "Prerequisite is waiting for approval or an answer." };
  }

  let hasOpenAsk = false;
  let lastTurn: QueueRowSnapshot | undefined;
  if (depRows) {
    for (const row of depRows) {
      if (row.kind === "ask" && !row.resolved) hasOpenAsk = true;
      if (row.kind === "turn") lastTurn = row;
    }
  }
  if (hasOpenAsk) {
    return { action: "wait", reason: "Prerequisite has an open approval or question." };
  }

  const baseline = Number.isFinite(task.afterBaselineAt) ? task.afterBaselineAt : task.at;
  const boundAttempt = task.afterAttemptId?.trim() || undefined;

  const outcomeMatchesAttempt = depOutcome !== undefined && depOutcome.at > baseline && (
    !boundAttempt || depOutcome.attemptId === boundAttempt || depOutcome.turnId === boundAttempt
  );
  const turnMatchesAttempt = lastTurn !== undefined && lastTurn.at > baseline && typeof lastTurn.ok === "boolean" && (
    !boundAttempt || lastTurn.id === boundAttempt
  );

  // Explicit failed session state counts as a terminal failure once updated past baseline (unless awaiting a different named attempt).
  const sessionFailed = depSession.state === "failed" && (depSession.updatedAt > baseline || outcomeMatchesAttempt || turnMatchesAttempt) && !boundAttempt;

  const hasExplicitOutcome = outcomeMatchesAttempt || turnMatchesAttempt || sessionFailed;
  if (!hasExplicitOutcome) {
    if (boundAttempt && (depOutcome || lastTurn)) {
      return { action: "wait", reason: `Waiting for prerequisite attempt ${boundAttempt} to settle.` };
    }
    return { action: "wait", reason: "Prerequisite is idle without a recorded terminal outcome after queueing." };
  }

  const outcomeFailed = outcomeMatchesAttempt && depOutcome!.ok === false;
  const turnFailed = turnMatchesAttempt && lastTurn!.ok === false;
  const failed = sessionFailed || outcomeFailed || turnFailed;

  if (failed) {
    if (task.trigger === "after-any") {
      return { action: "dispatch", reason: "Prerequisite ended (after-any cleanup selected)." };
    }
    return { action: "pause", reason: "Prerequisite failed. Follow-up paused until you review or start it." };
  }

  return { action: "dispatch", reason: "Prerequisite succeeded." };
}
