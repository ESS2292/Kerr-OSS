import {
  evaluateQueuedTask,
  type QueueEvaluation,
  type QueueRowSnapshot,
  type QueueSessionSnapshot,
  type QueuedTask,
  type QueueTrigger,
  type ThreadTurnOutcome,
} from "../shared/manager-queue";

export { evaluateQueuedTask };
export type { QueueEvaluation, QueueRowSnapshot, QueueSessionSnapshot, QueuedTask, QueueTrigger, ThreadTurnOutcome };

export type CodeView = "cockpit" | "spec" | "manager";
export const CODE_VIEWS: { id: CodeView; label: string; hint: string }[] = [
  { id: "cockpit", label: "Cockpit", hint: "One session: plan, steps, review and terminal" },
  { id: "spec", label: "Spec", hint: "Requirements, design and tasks, one task at a time" },
  { id: "manager", label: "Manager", hint: "Every coding agent at once, with a review queue" },
];
const VIEW_KEY = "kerr.code.view.v1";
const readJson = <T>(key: string, fallback: T): T => {
  try { const v = JSON.parse(localStorage.getItem(key) ?? "null") as T | null; return v ?? fallback; } catch { return fallback; }
};
const writeJson = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ } };
export function readCodeView(): CodeView {
  const v = readJson<string>(VIEW_KEY, "cockpit");
  return v === "spec" || v === "manager" ? v : "cockpit";
}
export const saveCodeView = (view: CodeView) => writeJson(VIEW_KEY, view);

export type PanelTab = "changes" | "peek" | "map" | "preview" | "plan" | "rules" | "files" | "usage" | "branches" | "atlas";
export type PanelGroup = "review" | "preview" | "plan" | "context";
export const PANEL_GROUPS: { id: PanelGroup; label: string; tabs: { id: PanelTab; label: string }[] }[] = [
  { id: "review", label: "Review", tabs: [{ id: "changes", label: "Changes" }, { id: "branches", label: "Branches" }] },
  { id: "preview", label: "Preview", tabs: [{ id: "preview", label: "App" }, { id: "peek", label: "Side Peek" }] },
  { id: "plan", label: "Plan", tabs: [{ id: "plan", label: "Plan" }, { id: "rules", label: "Rules" }] },
  { id: "context", label: "Context", tabs: [{ id: "files", label: "Files" }, { id: "map", label: "Map" }, { id: "atlas", label: "Atlas" }, { id: "usage", label: "Usage" }] },
];
export const groupOf = (tab: PanelTab): PanelGroup => PANEL_GROUPS.find((g) => g.tabs.some((t) => t.id === tab))!.id;

export function relTime(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  return d < 7 ? `${d}d` : new Date(at).toLocaleDateString([], { month: "short", day: "numeric" });
}

export type DiffStat = { branch: string | null; files: number; added: number; removed: number };

// Spec flow (Kiro style): the agent writes requirements, design and tasks; you approve; it does one task at a time.
export type SpecTask = { id: string; title: string; verify?: string; dependsOn?: string[] };
export type SpecPlan = { title: string; requirements: string; design: string; tasks: SpecTask[] };
export type SpecStage = "requirements" | "design" | "tasks" | "verify" | "ship";

export type SpecCheckStatus =
  | "unchecked"
  | "running"
  | "waiting"
  | "blocked"
  | "out-of-date"
  | "ready-for-review";

export interface SpecAttempt {
  attemptId: string;
  jobId: string;
  taskId: string;
  startedAt: number;
  rowCountAtStart: number;
  turnCountAtStart: number;
  turnId: string | null;
  outputVersion: string | null;
  planDigest?: string | null;
  requiredCheckIds?: string[];
}

export interface SpecWaitingRequest {
  requestId: string;
  tool: string;
  summary: string;
  question: boolean;
}

export interface SpecHostCheckRecord {
  checkId: string;
  label: string;
  jobId: string;
  taskId: string;
  attemptId: string;
  turnId: string | null;
  planDigest?: string | null;
  outputDigest: string | null;
  environment?: string;
  checkedAt: number;
  status: "passed" | "failed" | "skipped" | "unchecked";
  exitCode?: number | null;
  logRef?: string | null;
  issuedBy: "host";
}

export interface SpecHumanReviewRecord {
  reviewer: string;
  note: string;
  at: number;
  outputVersion: string | null;
}

export interface SpecVerification {
  status: SpecCheckStatus;
  detail: string;
  attemptId: string | null;
  turnId: string | null;
  outputVersion: string | null;
  checkedAt: number | null;
  waitingRequest?: SpecWaitingRequest | null;
  errors?: string[];
  requiredCheckIds?: string[];
  checks?: SpecHostCheckRecord[];
  humanReview?: SpecHumanReviewRecord | null;
}

export interface SpecTaskResult {
  status: SpecCheckStatus;
  detail: string;
  turnId?: string | null;
  outputVersion?: string | null;
  errors?: string[];
  waitingRequest?: SpecWaitingRequest | null;
}

export type SpecState = {
  goal: string;
  stage: SpecStage;
  plan: SpecPlan | null;
  approved: boolean;
  done: string[];
  current: string | null;
  autopilot: boolean;
  verified: boolean;
  asked: number;
  activeAttempt?: SpecAttempt | null;
  verification?: SpecVerification;
  taskStatus?: Record<string, SpecTaskResult>;
  verifiedVersion?: string | null;
};

export const SPEC_STAGES: { id: SpecStage; label: string }[] = [
  { id: "requirements", label: "Requirements" }, { id: "design", label: "Design" }, { id: "tasks", label: "Tasks" },
  { id: "verify", label: "Verify" }, { id: "ship", label: "Ship" },
];
const specKey = (threadId: string) => `kerr.code.spec.v1.${threadId}`;
export const emptySpec = (): SpecState => ({
  goal: "", stage: "requirements", plan: null, approved: false, done: [], current: null,
  autopilot: false, verified: false, asked: 0, activeAttempt: null, taskStatus: {}, verifiedVersion: null,
});
export const readSpec = (threadId: string): SpecState => ({ ...emptySpec(), ...readJson<Partial<SpecState>>(specKey(threadId), {}) });
export const saveSpec = (threadId: string, spec: SpecState) => writeJson(specKey(threadId), spec);

export function specCheckLabel(status: SpecCheckStatus): string {
  switch (status) {
    case "waiting": return "Waiting";
    case "blocked": return "Blocked";
    case "unchecked": return "Unchecked";
    case "out-of-date": return "Out of date";
    case "ready-for-review": return "Ready for review";
    case "running": return "Checking";
  }
}

export function computeOutputVersion(
  checkpoints: readonly { hash: string; at: number }[] | undefined,
  stat: DiffStat | undefined,
  contentDigest?: string | null,
): string | null {
  const head = checkpoints?.[0]?.hash ?? "";
  const diff = stat ? `${stat.branch ?? ""}:${stat.files}:${stat.added}:${stat.removed}` : "";
  const digest = contentDigest?.trim() ?? "";
  if (!head && !diff && !digest) return null;
  const parts = [
    head ? `cp:${head.slice(0, 12)}` : "cp:none",
    diff ? `diff:${diff}` : "diff:none",
  ];
  if (digest) parts.push(`sha:${digest.slice(0, 16)}`);
  return parts.join("|");
}

export function shortOutputVersion(version: string | null | undefined): string {
  if (!version) return "working tree";
  const match = version.match(/^cp:([a-f0-9]{6,12})/i);
  if (match && match[1]) return match[1].slice(0, 8);
  return version.slice(0, 24);
}

export interface SpecRowLike {
  kind: "user" | "agent" | "tool" | "turn" | "ask";
  id: string;
  at: number;
  text?: string;
  ok?: boolean;
  tool?: { id: string; title: string; summary: string; input: string; done: boolean; ok?: boolean; denied?: boolean };
  requestId?: string;
  toolName?: string;
  summary?: string;
  question?: boolean;
  resolved?: string;
}

export interface SpecVerifyProbeResult {
  ok: boolean;
  status: "passed" | "failed" | "skipped";
  command?: string;
  errorCount?: number;
  errors?: string[];
  skipped?: string;
  checkId?: string;
  jobId?: string;
  taskId?: string;
  attemptId?: string;
  turnId?: string | null;
  planDigest?: string | null;
  outputDigest?: string | null;
  environment?: string;
  exitCode?: number | null;
  logRef?: string | null;
  checkedAt?: number;
  issuedBy?: "host" | "client" | "agent";
  checks?: SpecHostCheckRecord[];
}

export function beginSpecAttempt(
  spec: SpecState,
  args: {
    jobId: string;
    taskId: string;
    rows: readonly SpecRowLike[] | undefined;
    outputVersion: string | null;
    planDigest?: string | null;
    requiredCheckIds?: readonly string[];
    now?: number;
    attemptId?: string;
  },
): SpecState {
  const now = args.now ?? Date.now();
  const rows = args.rows ?? [];
  let turns = 0;
  for (const row of rows) if (row.kind === "turn") turns += 1;
  const frozenRequired = args.requiredCheckIds
    ? [...new Set(args.requiredCheckIds.map((id) => id.trim()).filter(Boolean))]
    : undefined;
  const attempt: SpecAttempt = {
    attemptId: args.attemptId ?? `att-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    jobId: args.jobId,
    taskId: args.taskId,
    startedAt: now,
    rowCountAtStart: rows.length,
    turnCountAtStart: turns,
    turnId: null,
    outputVersion: args.outputVersion,
    ...(args.planDigest !== undefined ? { planDigest: args.planDigest } : {}),
    ...(frozenRequired ? { requiredCheckIds: frozenRequired } : {}),
  };
  const isVerify = args.taskId === "verify";
  const isTask = !isVerify && !args.taskId.startsWith("hook:");
  return {
    ...spec,
    current: args.taskId,
    ...(isVerify ? {
      verified: false,
      verification: {
        status: "running",
        detail: "Running verification checks.",
        attemptId: attempt.attemptId,
        turnId: null,
        outputVersion: args.outputVersion,
        checkedAt: null,
        waitingRequest: null,
        errors: [],
        ...(frozenRequired ? { requiredCheckIds: frozenRequired } : {}),
        checks: [],
        ...(spec.verification?.humanReview ? { humanReview: spec.verification.humanReview } : {}),
      },
    } : {}),
    ...(isTask ? {
      taskStatus: {
        ...spec.taskStatus,
        [args.taskId]: {
          status: "running",
          detail: "Running task.",
          outputVersion: args.outputVersion,
        },
      },
    } : {}),
    activeAttempt: attempt,
  };
}

/** Records a human-only review note separately from executable checks; NEVER unlocks manual Ship on its own. */
export function recordSpecHumanReview(
  spec: SpecState,
  review: SpecHumanReviewRecord,
): SpecState {
  return {
    ...spec,
    verification: {
      ...(spec.verification ?? {
        status: "unchecked" as const,
        detail: "Human review recorded; executable verification checks are still required.",
        attemptId: null,
        turnId: null,
        outputVersion: review.outputVersion,
        checkedAt: null,
      }),
      humanReview: review,
    },
  };
}

/** Invalidates a prior verification pass whenever files change or the folder is rewound. */
export function invalidateSpecOnOutputChange(
  spec: SpecState,
  currentOutputVersion: string | null,
  reason = "Files changed after verification. Rerun checks before shipping.",
): SpecState {
  const hasVerified = spec.verified || spec.verification?.status === "ready-for-review";
  if (!hasVerified) return spec;
  if (!currentOutputVersion || !spec.verifiedVersion || currentOutputVersion === spec.verifiedVersion) {
    return spec;
  }
  return {
    ...spec,
    verified: false,
    verification: {
      status: "out-of-date",
      detail: `${reason} (checked ${shortOutputVersion(spec.verifiedVersion)}, now ${shortOutputVersion(currentOutputVersion)})`,
      attemptId: spec.verification?.attemptId ?? null,
      turnId: spec.verification?.turnId ?? null,
      outputVersion: currentOutputVersion,
      checkedAt: spec.verification?.checkedAt ?? null,
      waitingRequest: null,
      errors: [],
    },
  };
}

export interface SpecSettlementInput {
  spec: SpecState;
  session: { threadId: string; state: "running" | "needs-you" | "idle" | "failed" };
  rows: readonly SpecRowLike[] | undefined;
  outputVersion: string | null;
  event?: {
    threadId?: string;
    taskId?: string;
    attemptId?: string;
    turnId?: string;
    ok?: boolean;
    outputVersion?: string | null;
  };
  realVerify?: SpecVerifyProbeResult | null;
  now?: number;
}

export interface SpecSettlementOutcome {
  next: SpecState;
  settled: boolean;
  passed: boolean;
  status: SpecCheckStatus | null;
  ignored?: "no-attempt" | "wrong-job" | "wrong-task" | "stale-attempt" | "stale-turn" | "still-running";
  completedTaskId?: string;
  shouldAdvanceAutopilot?: boolean;
  shouldRunAfterTaskHooks?: boolean;
}

function askRowInfo(row: SpecRowLike): SpecWaitingRequest {
  const r = row as unknown as { requestId?: string; tool?: string; summary?: string; question?: boolean };
  return {
    requestId: r.requestId ?? row.id,
    tool: typeof r.tool === "string" ? r.tool : "Approval",
    summary: typeof r.summary === "string" && r.summary.trim() ? r.summary.trim() : "Action requires your confirmation.",
    question: Boolean(r.question),
  };
}

/**
 * Matches a turn outcome strictly to the active job, task, attempt, turn, and output version.
 * A question, permission request, error, missing turn, or late result from an earlier attempt
 * can NEVER mark a task or verification passed.
 */
export function evaluateSpecTurnSettlement(input: SpecSettlementInput): SpecSettlementOutcome {
  const { spec, session, rows, outputVersion, event, realVerify } = input;
  const now = input.now ?? Date.now();
  if (!spec.current) {
    return { next: spec, settled: false, passed: false, status: null, ignored: "no-attempt" };
  }

  const attempt: SpecAttempt = spec.activeAttempt ?? {
    attemptId: "legacy",
    jobId: session.threadId,
    taskId: spec.current,
    startedAt: 0,
    rowCountAtStart: 0,
    turnCountAtStart: 0,
    turnId: null,
    outputVersion: null,
  };

  if (event?.threadId && event.threadId !== attempt.jobId) {
    return { next: spec, settled: false, passed: false, status: null, ignored: "wrong-job" };
  }
  if (session.threadId !== attempt.jobId) {
    return { next: spec, settled: false, passed: false, status: null, ignored: "wrong-job" };
  }
  if (event?.taskId && event.taskId !== attempt.taskId) {
    return { next: spec, settled: false, passed: false, status: null, ignored: "wrong-task" };
  }
  if (attempt.taskId !== spec.current) {
    return { next: spec, settled: false, passed: false, status: null, ignored: "wrong-task" };
  }
  if (event?.attemptId && event.attemptId !== attempt.attemptId) {
    return { next: spec, settled: false, passed: false, status: null, ignored: "stale-attempt" };
  }

  const allRows = rows ?? [];
  const priorRows = allRows.slice(0, Math.min(attempt.rowCountAtStart, allRows.length));
  const newRows = allRows.slice(Math.min(attempt.rowCountAtStart, allRows.length));

  if (event?.turnId && priorRows.some((row) => row.kind === "turn" && row.id === event.turnId)) {
    return { next: spec, settled: false, passed: false, status: null, ignored: "stale-turn" };
  }

  const isVerify = spec.current === "verify";
  const isShipHook = spec.current === "hook:ship";
  const isTaskHook = spec.current.startsWith("hook:") && !isShipHook;
  const isTask = !isVerify && !isShipHook && !isTaskHook;

  const setResult = (
    status: SpecCheckStatus,
    detail: string,
    opts: {
      keepOpen?: boolean;
      passed?: boolean;
      turnId?: string | null;
      waitingRequest?: SpecWaitingRequest | null;
      errors?: string[];
      testedVersion?: string | null;
      checks?: SpecHostCheckRecord[];
    } = {},
  ): SpecSettlementOutcome => {
    const preservedWaiting = opts.waitingRequest !== undefined ? opts.waitingRequest : spec.verification?.waitingRequest ?? null;
    const preservedErrors = opts.errors !== undefined ? opts.errors : spec.verification?.errors ?? [];
    const record: SpecTaskResult = {
      status,
      detail,
      turnId: opts.turnId ?? null,
      outputVersion: opts.testedVersion ?? outputVersion,
      ...(preservedErrors.length ? { errors: preservedErrors } : {}),
      ...(preservedWaiting ? { waitingRequest: preservedWaiting } : {}),
    };
    const nextSpec: SpecState = {
      ...spec,
      current: opts.keepOpen ? spec.current : null,
      activeAttempt: opts.keepOpen ? attempt : null,
      ...(isVerify ? {
        verified: Boolean(opts.passed),
        ...(opts.passed ? { verifiedVersion: opts.testedVersion ?? outputVersion } : {}),
        verification: {
          status,
          detail,
          attemptId: attempt.attemptId,
          turnId: opts.turnId ?? null,
          outputVersion: opts.testedVersion ?? outputVersion,
          checkedAt: opts.keepOpen ? null : now,
          waitingRequest: preservedWaiting,
          errors: preservedErrors,
          ...(attempt.requiredCheckIds ? { requiredCheckIds: attempt.requiredCheckIds } : {}),
          checks: opts.checks ?? [],
          ...(spec.verification?.humanReview ? { humanReview: spec.verification.humanReview } : {}),
        },
      } : {}),
      ...(isTask ? {
        done: opts.passed && !spec.done.includes(spec.current!) ? [...spec.done, spec.current!] : spec.done,
        taskStatus: {
          ...spec.taskStatus,
          [spec.current!]: record,
        },
      } : {}),
    };
    return {
      next: nextSpec,
      settled: !opts.keepOpen,
      passed: Boolean(opts.passed),
      status,
      ...(opts.passed && isTask ? { completedTaskId: spec.current!, shouldRunAfterTaskHooks: true, shouldAdvanceAutopilot: spec.autopilot } : {}),
      ...(opts.passed && isTaskHook ? { shouldAdvanceAutopilot: spec.autopilot } : {}),
    };
  };

  // 1. Approval or question requested -> Waiting (keep task open, preserve any existing failure + exact request, never pass).
  const openAsk = [...newRows].reverse().find((row) => row.kind === "ask" && !row.resolved);
  if (session.state === "needs-you" || openAsk) {
    const req = openAsk ? askRowInfo(openAsk) : {
      requestId: "",
      tool: "Approval",
      summary: "This session needs your approval or answer before continuing.",
      question: false,
    };
    const label = req.question
      ? `Waiting for your answer: ${req.summary}`
      : `Waiting for approval (${req.tool}): ${req.summary}`;
    return setResult("waiting", label, { keepOpen: true, waitingRequest: req });
  }

  // 2. Still running with no matching terminal event -> stay open.
  const newTurns = newRows.filter((row) => row.kind === "turn");
  const latestTurn = newTurns[newTurns.length - 1];
  if (session.state === "running" && !event?.turnId && !latestTurn) {
    return { next: spec, settled: false, passed: false, status: "running", ignored: "still-running" };
  }

  // 3. Collect tool/ask evidence from THIS attempt only.
  const toolRows = newRows.filter((row) => row.kind === "tool" && row.tool);
  const failedTools = toolRows.filter((row) => row.tool!.done && (row.tool!.ok === false || row.tool!.denied === true));
  const lastTool = toolRows[toolRows.length - 1];
  const trailingToolFailed = Boolean(lastTool?.tool?.done && (lastTool.tool.ok === false || lastTool.tool.denied === true));
  const deniedAsks = newRows.filter((row) => row.kind === "ask" && typeof row.resolved === "string" && row.resolved.startsWith("Denied"));
  const passingTools = toolRows.filter((row) => row.tool!.done && row.tool!.ok !== false && !row.tool!.denied);

  const toolErrorLines = failedTools.slice(-5).map((row) => {
    const t = row.tool!;
    const why = t.denied ? "denied" : "failed";
    return `${t.title} (${why})${t.summary ? `: ${t.summary}` : ""}`;
  });
  for (const denied of deniedAsks) {
    const info = askRowInfo(denied);
    toolErrorLines.push(`Denied (${info.tool}): ${info.summary}`);
  }

  const matchedTurnId = event?.turnId ?? latestTurn?.id ?? null;

  // 4. Failed turn -> Blocked (preserve failure, never advance).
  if (session.state === "failed" || event?.ok === false || latestTurn?.ok === false) {
    const detail = toolErrorLines[0]
      ? `Check failed: ${toolErrorLines[0]}`
      : "The turn failed before completing this check.";
    return setResult("blocked", detail, { turnId: matchedTurnId, errors: toolErrorLines });
  }

  // 5. Idle without any completed turn record -> Unchecked (never pass on bare idle transition!).
  if (!latestTurn && !event?.turnId) {
    return setResult(
      "unchecked",
      "No completed turn result was recorded for this attempt. Dependent work stays paused.",
      { turnId: null },
    );
  }

  // 6. Output changed after the tested snapshot -> Out of date (invalidate and rerun).
  if (isVerify && event?.outputVersion && outputVersion && event.outputVersion !== outputVersion) {
    return setResult(
      "out-of-date",
      `Output changed while verification ran (tested ${shortOutputVersion(event.outputVersion)}, now ${shortOutputVersion(outputVersion)}). Rerun checks.`,
      { turnId: matchedTurnId, testedVersion: outputVersion },
    );
  }

  // 7. For Code Spec verification, require a matching host-issued passing check for this attempt & output version.
  if (isVerify) {
    // Missing verifier result (e.g. completed turn without executable check) stays Unchecked — never Ready for review!
    if (!realVerify) {
      return setResult(
        "unchecked",
        "No executable verification result was recorded for this attempt. Run checks before shipping.",
        { turnId: matchedTurnId, checks: [] },
      );
    }
    // Reject client- or agent-manufactured passing checks.
    if (realVerify.issuedBy && realVerify.issuedBy !== "host") {
      return setResult(
        "unchecked",
        `Rejected ${realVerify.issuedBy}-supplied check result; verification must be issued by the host.`,
        { turnId: matchedTurnId, checks: [] },
      );
    }
    // Reject stale or mismatched check bindings (wrong job, task, attempt, plan, or output version).
    if (realVerify.jobId && realVerify.jobId !== attempt.jobId) {
      return { next: spec, settled: false, passed: false, status: null, ignored: "wrong-job" };
    }
    if (realVerify.taskId && realVerify.taskId !== attempt.taskId) {
      return { next: spec, settled: false, passed: false, status: null, ignored: "wrong-task" };
    }
    if (realVerify.attemptId && realVerify.attemptId !== attempt.attemptId) {
      return { next: spec, settled: false, passed: false, status: null, ignored: "stale-attempt" };
    }
    if (realVerify.planDigest && attempt.planDigest && realVerify.planDigest !== attempt.planDigest) {
      return setResult(
        "out-of-date",
        "Plan changed after verification ran. Rerun checks against the approved plan.",
        { turnId: matchedTurnId, testedVersion: outputVersion, checks: [] },
      );
    }
    const testedDigest = realVerify.outputDigest ?? event?.outputVersion ?? null;
    if (testedDigest && outputVersion && testedDigest !== outputVersion) {
      return setResult(
        "out-of-date",
        `Output changed after check ran (tested ${shortOutputVersion(testedDigest)}, now ${shortOutputVersion(outputVersion)}). Rerun checks.`,
        { turnId: matchedTurnId, testedVersion: outputVersion, checks: [] },
      );
    }
    // Failed verifier -> Blocked even if agent prose claimed success.
    if (realVerify.status === "failed") {
      const verifyErrors = (realVerify.errors ?? []).slice(0, 6);
      const cmd = realVerify.command || "verifier";
      const count = realVerify.errorCount ?? verifyErrors.length;
      const detail = `Verification failed (${cmd}): ${count} error${count === 1 ? "" : "s"}.`;
      const failedRec: SpecHostCheckRecord = {
        checkId: realVerify.checkId || cmd,
        label: cmd,
        jobId: attempt.jobId,
        taskId: attempt.taskId,
        attemptId: attempt.attemptId,
        turnId: matchedTurnId,
        planDigest: attempt.planDigest ?? null,
        outputDigest: outputVersion ?? attempt.outputVersion,
        environment: realVerify.environment,
        checkedAt: realVerify.checkedAt ?? now,
        status: "failed",
        exitCode: realVerify.exitCode ?? 1,
        logRef: realVerify.logRef ?? null,
        issuedBy: "host",
      };
      return setResult("blocked", detail, {
        turnId: matchedTurnId,
        errors: [...verifyErrors, ...toolErrorLines].slice(0, 8),
        checks: realVerify.checks?.length ? realVerify.checks : [failedRec],
      });
    }
    // Skipped verifier ALWAYS stays Unchecked — a file read or non-verifier tool cannot substitute!
    if (realVerify.status === "skipped" || !realVerify.ok) {
      return setResult(
        "unchecked",
        realVerify.skipped || "Verification check was skipped. Run a real check command before shipping.",
        { turnId: matchedTurnId, checks: [] },
      );
    }
  }

  // 8. Unresolved trailing failed/denied tool call or denied permission -> Blocked even if agent claims passed!
  if (trailingToolFailed || (isVerify && (failedTools.length > 0 && passingTools.length === 0)) || deniedAsks.length > 0) {
    const detail = toolErrorLines[0]
      ? `Tool check failed: ${toolErrorLines[0]}`
      : "A required check failed or was denied.";
    return setResult("blocked", detail, { turnId: matchedTurnId, errors: toolErrorLines });
  }

  // 9. Verify required check IDs (frozen before execution) for Code Spec verification.
  const tested = outputVersion ?? attempt.outputVersion;
  let passedChecks: SpecHostCheckRecord[] = [];
  if (isVerify && realVerify) {
    const rawChecks: SpecHostCheckRecord[] = realVerify.checks?.length
      ? realVerify.checks.filter((c) => c.issuedBy === "host")
      : [{
          checkId: realVerify.checkId || realVerify.command || "verify",
          label: realVerify.command || "Verifier",
          jobId: attempt.jobId,
          taskId: attempt.taskId,
          attemptId: attempt.attemptId,
          turnId: matchedTurnId,
          planDigest: attempt.planDigest ?? null,
          outputDigest: tested,
          environment: realVerify.environment,
          checkedAt: realVerify.checkedAt ?? now,
          status: "passed",
          exitCode: realVerify.exitCode ?? 0,
          logRef: realVerify.logRef ?? null,
          issuedBy: "host",
        }];
    const matchingPasses = rawChecks.filter((c) =>
      c.status === "passed" &&
      c.issuedBy === "host" &&
      c.jobId === attempt.jobId &&
      c.taskId === attempt.taskId &&
      c.attemptId === attempt.attemptId &&
      (!tested || !c.outputDigest || c.outputDigest === tested) &&
      (!attempt.planDigest || !c.planDigest || c.planDigest === attempt.planDigest),
    );
    const missingRequired = (attempt.requiredCheckIds ?? []).filter(
      (reqId) => !matchingPasses.some((c) => c.checkId === reqId),
    );
    if (matchingPasses.length === 0 || missingRequired.length > 0) {
      const detail = missingRequired.length > 0
        ? `Missing required passing check(s): ${missingRequired.join(", ")}.`
        : "No matching host check passed for this attempt.";
      return setResult("unchecked", detail, { turnId: matchedTurnId, checks: rawChecks });
    }
    passedChecks = matchingPasses;
  }

  // 10. All matching checks passed for the current output version -> Ready for review (Ship stays separate!).
  const passDetail = isVerify
    ? `Matching checks passed on ${shortOutputVersion(tested)}.`
    : "Completed.";
  return setResult("ready-for-review", passDetail, {
    passed: true,
    turnId: matchedTurnId,
    testedVersion: tested,
    checks: passedChecks,
  });
}

export const SPEC_MARKER = "## Requirements";
export function specRequestPrompt(goal: string): string {
  return [
    "Plan mode: read and investigate only. Do not edit files yet.",
    `Write a build spec for: ${goal}`,
    "Reply with exactly this markdown and nothing before the title:",
    "# <short feature title>",
    "",
    "## Requirements",
    "<user stories, each with acceptance criteria>",
    "",
    "## Design",
    "<components, data, key choices and why>",
    "",
    "## Tasks",
    "- id: <kebab-id>",
    "  title: <one small task>",
    "  verify: <a command or check that proves it is done>",
    "  depends: <id of an earlier task, if any>",
    "",
    "Keep tasks small enough to finish in one turn each, in build order.",
  ].join("\n");
}
/** The spec markdown inside an agent reply: from its title (or the Requirements heading) to the end. */
export function extractSpec(text: string): string | null {
  const at = text.indexOf(SPEC_MARKER);
  if (at < 0 || !/##\s*Tasks/i.test(text)) return null;
  const title = text.lastIndexOf("\n# ", at);
  const start = title >= 0 ? title + 1 : text.startsWith("# ") ? 0 : at;
  return text.slice(start).trim();
}
export function nextTask(plan: SpecPlan, done: string[]): SpecTask | null {
  return plan.tasks.find((t) => !done.includes(t.id) && (t.dependsOn ?? []).every((d) => done.includes(d))) ?? null;
}
export function taskPrompt(plan: SpecPlan, task: SpecTask, index: number): string {
  return [
    `Spec "${plan.title}": do task ${index + 1} of ${plan.tasks.length}, and only this task.`,
    `Task: ${task.title}`,
    task.verify ? `Then verify it: ${task.verify}` : "Then check it works.",
    "Follow the approved design. When it is done and verified, say DONE on its own line.",
  ].join("\n");
}
export const VERIFY_PROMPT = "Verify the whole spec: run the build, the typecheck and the tests that cover these changes. Fix anything that fails, then summarize what passed.";
export function stageOf(spec: SpecState): SpecStage {
  if (!spec.plan) return "requirements";
  if (!spec.approved) return "design";
  if (nextTask(spec.plan, spec.done) || (spec.current && spec.current !== "verify" && spec.current !== "hook:ship")) {
    return "tasks";
  }
  const v = spec.verification;
  if (!spec.verified || !v || v.status !== "ready-for-review") return "verify";
  const passingHostChecks = (v.checks ?? []).filter((c) => c.status === "passed" && c.issuedBy === "host");
  if (passingHostChecks.length === 0) return "verify";
  const required = v.requiredCheckIds ?? [];
  if (required.length > 0 && !required.every((id) => passingHostChecks.some((c) => c.checkId === id))) {
    return "verify";
  }
  if (spec.verifiedVersion && v.outputVersion && spec.verifiedVersion !== v.outputVersion) return "verify";
  return "ship";
}

export type CodeHook = { id: string; when: "after-task" | "before-ship"; label: string; prompt: string };
export const CODE_HOOKS: CodeHook[] = [
  { id: "tests-after-task", when: "after-task", label: "After each task · run related tests", prompt: "Run the tests related to what you just changed and fix any failures." },
  { id: "typecheck-after-task", when: "after-task", label: "After each task · typecheck", prompt: "Run the typecheck and fix any errors." },
  { id: "changelog-before-ship", when: "before-ship", label: "Before ship · update CHANGELOG", prompt: "Add a short entry for this work to CHANGELOG.md, matching its existing style." },
];
const hooksKey = (cwd: string) => `kerr.code.hooks.v1.${cwd.toLowerCase()}`;
export const readHooks = (cwd: string | null): string[] => (cwd ? readJson<string[]>(hooksKey(cwd), ["tests-after-task"]) : []);
export const saveHooks = (cwd: string, ids: string[]) => writeJson(hooksKey(cwd), ids);
/** One follow-up message folding in every enabled hook for the moment, or null when none applies. */
export function hookPrompt(enabled: string[], when: CodeHook["when"]): string | null {
  const hooks = CODE_HOOKS.filter((h) => h.when === when && enabled.includes(h.id));
  return hooks.length ? hooks.map((h) => h.prompt).join("\n") : null;
}

// Legacy localStorage cache helpers kept for one-time migration to the server-backed queue.
const QUEUE_KEY = "kerr.code.queue.v1";
export const readQueue = (): QueuedTask[] => readJson<QueuedTask[]>(QUEUE_KEY, []);
export const saveQueue = (q: QueuedTask[]) => writeJson(QUEUE_KEY, q);

export interface ManagerQueueSnapshot {
  tasks: QueuedTask[];
  receipts: QueuedTask[];
  outcomes: Record<string, ThreadTurnOutcome>;
}

export interface ManagerQueueApi {
  list(): Promise<ManagerQueueSnapshot>;
  enqueue(input: {
    id?: string;
    threadId: string;
    profileId: string;
    afterThreadId: string;
    afterAttemptId?: string;
    prompt: string;
    trigger?: QueueTrigger;
    afterBaselineAt?: number;
    operationId?: string;
    sendId?: string;
    at?: number;
  }): Promise<QueuedTask>;
  claim(id: string): Promise<{ ok: true; task: QueuedTask; claimToken?: string } | { ok: false; code?: string; error?: string; task?: QueuedTask }>;
  ack(id: string, receiptId: string, claimToken?: string): Promise<{ ok: boolean; task?: QueuedTask }>;
  fail(id: string, error: string, pause?: boolean, claimToken?: string): Promise<{ ok: boolean; task?: QueuedTask }>;
  pause(id: string, reason: string): Promise<{ ok: boolean; task?: QueuedTask }>;
  cancel(id: string): Promise<{ ok: boolean }>;
  reconcile?(): Promise<ManagerQueueSnapshot>;
}

async function queueRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const body = await res.json().catch(() => ({})) as T & { error?: string };
  if (!res.ok) {
    const err = new Error(typeof body?.error === "string" ? body.error : `Queue request failed (${res.status})`) as Error & { status?: number; body?: unknown };
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

export const serverManagerQueueApi: ManagerQueueApi = {
  list: () => queueRequest<ManagerQueueSnapshot>("/api/kerr/manager-queue"),
  enqueue: async (input) => (await queueRequest<{ ok: true; task: QueuedTask }>("/api/kerr/manager-queue", {
    method: "POST",
    body: JSON.stringify(input),
  })).task,
  claim: async (id) => {
    const res = await fetch(`/api/kerr/manager-queue/${encodeURIComponent(id)}/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const body = await res.json().catch(() => ({})) as { ok?: boolean; code?: string; error?: string; task?: QueuedTask; claimToken?: string };
    if (res.ok && body.ok && body.task) return { ok: true, task: body.task, claimToken: body.claimToken };
    return { ok: false, code: body.code, error: body.error, task: body.task };
  },
  ack: (id, receiptId, claimToken) => queueRequest(`/api/kerr/manager-queue/${encodeURIComponent(id)}/ack`, {
    method: "POST",
    body: JSON.stringify({ receiptId, ...(claimToken ? { claimToken } : {}) }),
  }),
  fail: (id, error, pause = false, claimToken) => queueRequest(`/api/kerr/manager-queue/${encodeURIComponent(id)}/fail`, {
    method: "POST",
    body: JSON.stringify({ error, pause, ...(claimToken ? { claimToken } : {}) }),
  }),
  pause: (id, reason) => queueRequest(`/api/kerr/manager-queue/${encodeURIComponent(id)}/pause`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  }),
  cancel: (id) => queueRequest(`/api/kerr/manager-queue/${encodeURIComponent(id)}`, {
    method: "DELETE",
  }),
  reconcile: () => queueRequest<ManagerQueueSnapshot>("/api/kerr/manager-queue/reconcile", {
    method: "POST",
    body: "{}",
  }),
};

/** One-time migration of legacy localStorage queued items onto the durable server queue. */
export async function migrateLegacyLocalQueue(api: ManagerQueueApi = serverManagerQueueApi): Promise<void> {
  const legacy = readQueue();
  if (!legacy.length) return;
  const remaining: QueuedTask[] = [];
  for (const item of legacy) {
    try {
      await api.enqueue({
        id: item.id,
        threadId: item.threadId,
        profileId: item.profileId,
        afterThreadId: item.afterThreadId,
        prompt: item.prompt,
        at: item.at,
        afterBaselineAt: item.afterBaselineAt ?? item.at,
        trigger: item.trigger ?? "after-success",
        ...(item.sendId ? { sendId: item.sendId } : {}),
      });
    } catch {
      remaining.push(item);
    }
  }
  saveQueue(remaining);
}

/**
 * Evaluates every active server-backed queued task once.
 * Never removes a task before dispatch succeeds and is acknowledged with a receipt.
 * Re-checks prerequisites safely across failed sends, server restarts, and reconnects.
 */
export async function runManagerQueuePass(args: {
  sessions: readonly QueueSessionSnapshot[];
  rowsByThread?: Readonly<Record<string, readonly QueueRowSnapshot[] | undefined>>;
  queueApi?: ManagerQueueApi;
  reconcileReceipt?: (task: QueuedTask) => Promise<string | null>;
  sendWithReceipt: (profileId: string, threadId: string, prompt: string, sendId: string) => Promise<{ receiptId: string }>;
  now?: () => number;
  onError?: (task: QueuedTask, message: string) => void;
}): Promise<{ snapshot: ManagerQueueSnapshot; dispatched: string[]; failed: string[]; paused: string[] }> {
  const api = args.queueApi ?? serverManagerQueueApi;
  const now = args.now?.() ?? Date.now();
  const snapshot = await api.list();
  const byThread = new Map(args.sessions.map((s) => [s.threadId, s]));
  const dispatched: string[] = [];
  const failed: string[] = [];
  const paused: string[] = [];

  for (const task of snapshot.tasks) {
    const dep = byThread.get(task.afterThreadId);
    const outcome = snapshot.outcomes[task.afterThreadId];
    const depRows = args.rowsByThread?.[task.afterThreadId];
    const verdict = evaluateQueuedTask(task, dep, outcome, depRows, now);

    if (verdict.action === "pause") {
      if (task.status !== "paused" || task.pauseReason !== verdict.reason) {
        await api.pause(task.id, verdict.reason).catch(() => undefined);
      }
      paused.push(task.id);
      continue;
    }
    if (verdict.action !== "dispatch") continue;

    const claimed = await api.claim(task.id);
    if (!claimed.ok) continue;

    if (args.reconcileReceipt) {
      const existing = await args.reconcileReceipt(claimed.task).catch(() => null);
      if (existing) {
        await api.ack(claimed.task.id, existing, claimed.claimToken);
        dispatched.push(claimed.task.id);
        continue;
      }
    }

    try {
      const receipt = await args.sendWithReceipt(
        claimed.task.profileId,
        claimed.task.threadId,
        claimed.task.prompt,
        claimed.task.sendId,
      );
      await api.ack(claimed.task.id, receipt.receiptId, claimed.claimToken);
      dispatched.push(claimed.task.id);
    } catch (error) {
      if (args.reconcileReceipt) {
        const existingAfterErr = await args.reconcileReceipt(claimed.task).catch(() => null);
        if (existingAfterErr) {
          await api.ack(claimed.task.id, existingAfterErr, claimed.claimToken);
          dispatched.push(claimed.task.id);
          continue;
        }
      }
      const message = error instanceof Error ? error.message : String(error);
      await api.fail(claimed.task.id, message, false, claimed.claimToken).catch(() => undefined);
      args.onError?.(claimed.task, message);
      failed.push(claimed.task.id);
    }
  }

  const latest = dispatched.length || failed.length || paused.length
    ? await api.list().catch(() => snapshot)
    : snapshot;
  return { snapshot: latest, dispatched, failed, paused };
}

const DISMISSED_KEY = "kerr.code.reviewed.v1";
export const readReviewed = (): Record<string, number> => readJson(DISMISSED_KEY, {});
export function markReviewed(threadId: string, at: number): Record<string, number> {
  const next = { ...readReviewed(), [threadId]: at };
  writeJson(DISMISSED_KEY, next);
  return next;
}

export type Todo = { content: string; status: "pending" | "in_progress" | "completed" };
export function todoProgress(todos: Todo[] | null): { done: number; total: number; now: string | null } {
  if (!todos?.length) return { done: 0, total: 0, now: null };
  return { done: todos.filter((t) => t.status === "completed").length, total: todos.length, now: todos.find((t) => t.status === "in_progress")?.content ?? null };
}
