import type { Session } from "./client";
import type { GoalContract } from "./goal-contract";
import type { RoutinesPayload } from "./routines-client";
import type { SignalScan } from "./signals-client";

export type BriefDrawer = "goals" | "routines" | "radar" | "artifacts" | "charters" | "ops" | "regressions";
export type SourceDestination = { threadId: string } | { drawer: BriefDrawer; id?: string };
export type SourceKind = "session" | "goal" | "routine" | "signal" | "project" | "artifact" | "decision" | "summary";
export type SourceHealth = "ready" | "partial" | "stale" | "unavailable" | "unknown";
export type DecisionEvidence = {
  changed?: string;
  needsYou?: string;
  proof?: string;
};

export type ContextSource = {
  id: string;
  kind: SourceKind;
  title: string;
  detail: string;
  health: SourceHealth;
  verifiedAt?: number;
  updatedAt?: number;
  evidence?: DecisionEvidence;
  destination?: SourceDestination;
};

export type BriefGroup = "decision" | "moving" | "draft" | "done";
export type BriefRow = { source: ContextSource; owner: string | null; group: BriefGroup };
export type RoutineSource =
  | { state: "unknown" }
  | { state: "ready"; data: RoutinesPayload; lastVerifiedAt: number }
  | { state: "unavailable"; lastVerifiedAt?: number };

export interface CharterGapItem {
  department: string;
  ownerBotId: string | null;
  kind: "missing-owner" | "over-budget" | "stale-progress" | "missing-goal";
  detail: string;
  updatedAt: number;
}

export interface RegressionBriefItem {
  id: string;
  title: string;
  detail: string;
  status: "open" | "verified" | "reopened";
  sourceThreadId?: string;
  goalId?: string;
  undoCheckpointHash?: string;
  updatedAt: number;
  verifiedAt?: number;
}

export interface OpsEscalationBriefItem {
  requestId: string;
  subject: string;
  customer?: string;
  kind: "duplicate" | "missing-details" | "overdue" | "due-soon" | "needs-approval";
  reason: string;
  deadlineAt?: number;
  updatedAt: number;
}

export interface BriefInput {
  now: number;
  loaded: boolean;
  profiles: readonly { id: string; name: string }[];
  sessions: readonly Pick<Session, "threadId" | "title" | "profileId" | "state" | "updatedAt">[];
  finished: readonly { threadId: string; ok: boolean; at: number }[];
  goals: readonly GoalContract[];
  routines: RoutineSource;
  signals: Pick<SignalScan, "scannedAt" | "lastSuccessfulAt" | "sources" | "showingPrevious"> | null;
  failedSend?: { target: string; error: string; prompt: string; at: number } | null;
  charterGaps?: readonly CharterGapItem[];
  regressions?: readonly RegressionBriefItem[];
  opsEscalations?: readonly OpsEscalationBriefItem[];
}

const DAY = 24 * 60 * 60_000;
const TEXT_LIMIT = 2000;
const TITLE_LIMIT = 140;
const bounded = (text: string, limit: number) => text.trim().slice(0, limit);
const validTime = (timestamp: number | undefined, now: number): timestamp is number =>
  typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp > 0 && timestamp <= now;

export function briefRows(input: BriefInput): BriefRow[] {
  const rows: BriefRow[] = [];
  if (input.failedSend) {
    rows.push({
      group: "decision",
      owner: input.failedSend.target,
      source: {
        id: `failed-send:${input.failedSend.at}`,
        kind: "decision",
        title: `Send failed (${input.failedSend.target})`,
        detail: `${input.failedSend.error}${input.failedSend.prompt ? ` · Draft: "${input.failedSend.prompt}"` : ""}`,
        health: "unavailable",
        updatedAt: input.failedSend.at,
        evidence: {
          changed: `Send attempt to ${input.failedSend.target} was rejected.`,
          needsYou: "Retry or pick another agent; draft was preserved.",
          proof: input.failedSend.error,
        },
      },
    });
  }
  const names = new Map(input.profiles.map(p => [p.id, p.name]));
  for (const gap of input.charterGaps ?? []) {
    rows.push({
      group: "decision",
      owner: gap.ownerBotId ? names.get(gap.ownerBotId) ?? gap.department : gap.department,
      source: {
        id: `charter-gap:${gap.department}:${gap.kind}`,
        kind: "decision",
        title: `${gap.department} charter gap`,
        detail: gap.detail,
        health: "partial",
        updatedAt: gap.updatedAt,
        evidence: {
          changed: `Department charter check flagged ${gap.kind.replace("-", " ")}.`,
          needsYou: gap.detail,
          proof: `Saved department charter (${gap.department})`,
        },
        destination: { drawer: "charters", id: gap.department },
      },
    });
  }
  for (const esc of input.opsEscalations ?? []) {
    rows.push({
      group: "decision",
      owner: esc.customer ?? "Operations",
      source: {
        id: `ops-esc:${esc.requestId}`,
        kind: "decision",
        title: `Ops escalation (${esc.kind.replace("-", " ")}): ${esc.subject}`,
        detail: esc.reason,
        health: esc.kind === "overdue" || esc.kind === "duplicate" ? "unavailable" : "partial",
        updatedAt: esc.updatedAt,
        evidence: {
          changed: `Recurring ops intake flagged ${esc.kind.replace("-", " ")}.`,
          needsYou: esc.reason,
          proof: esc.deadlineAt ? `Deadline: ${new Date(esc.deadlineAt).toLocaleString()}` : `Request ID: ${esc.requestId}`,
        },
        destination: { drawer: "ops", id: esc.requestId },
      },
    });
  }
  const visible = new Map(input.sessions.map(session => [session.threadId, session]));
  for (const reg of input.regressions ?? []) {
    if (reg.status === "verified") continue;
    const session = reg.sourceThreadId ? visible.get(reg.sourceThreadId) : undefined;
    rows.push({
      group: "decision",
      owner: session ? names.get(session.profileId) ?? null : null,
      source: {
        id: `regression:${reg.id}`,
        kind: "decision",
        title: reg.status === "reopened" ? `Reopened regression: ${reg.title}` : `Open regression: ${reg.title}`,
        detail: reg.detail || "Saved failure case waiting for a verified fix.",
        health: "unavailable",
        updatedAt: reg.updatedAt,
        evidence: {
          changed: reg.status === "reopened" ? "A previously verified fix regressed after delivery." : "Failure saved as a regression test case.",
          needsYou: reg.goalId ? "Review the reopened goal and verify a fix." : "Verify a fix against this regression case.",
          proof: reg.undoCheckpointHash ? `Undo checkpoint: ${reg.undoCheckpointHash.slice(0, 7)}` : "No undo checkpoint recorded",
        },
        destination: session ? { threadId: session.threadId } : reg.goalId ? { drawer: "goals", id: reg.goalId } : { drawer: "regressions", id: reg.id },
      },
    });
  }
  const latest = new Map<string, BriefInput["finished"][number]>();
  for (const result of input.finished) {
    if (validTime(result.at, input.now) && result.at > (latest.get(result.threadId)?.at ?? 0)) latest.set(result.threadId, result);
  }
  for (const session of input.sessions) {
    const result = latest.get(session.threadId);
    const decision = session.state === "needs-you" || session.state === "failed";
    const active = session.state === "running";
    const done = !decision && !active && result?.ok === true && input.now - result.at < DAY;
    if (!decision && !active && !done) continue;
    rows.push({
      group: decision ? "decision" : active ? "moving" : "done",
      owner: names.get(session.profileId) ?? null,
      source: {
        id: `session:${session.threadId}`,
        kind: "session",
        title: session.title || "Session",
        detail: session.state === "needs-you" ? "The session is waiting for your decision."
          : session.state === "failed" ? "The last run failed. Open the session to see the error."
          : active ? "The agent is working on this session." : "The last run completed.",
        health: input.loaded ? "ready" : "stale",
        verifiedAt: done ? result.at : session.updatedAt,
        destination: { threadId: session.threadId },
      },
    });
  }
  for (const goal of input.goals) {
    const session = goal.threadId ? visible.get(goal.threadId) : undefined;
    const failed = goal.checks.some(check => check.status === "failed");
    const hasPassed = goal.checks.some(check => check.status === "passed");
    const hasRunning = goal.checks.some(check => check.status === "running");
    const passed = goal.checks.length > 0 && goal.checks.every(check => check.status === "passed");
    const started = Boolean(goal.threadId || session || hasRunning || hasPassed || failed);
    rows.push({
      group: failed ? "decision" : passed ? "done" : started ? "moving" : "draft",
      owner: session ? names.get(session.profileId) ?? null : null,
      source: {
        id: `goal:${goal.id}`, kind: "goal", title: goal.title,
        detail: failed ? "An acceptance check failed." : passed ? "All acceptance checks passed." : !started ? `Draft goal (not started). ${goal.goal}` : goal.goal,
        health: "ready",
        ...(hasPassed ? { verifiedAt: session?.updatedAt ?? goal.createdAt } : {}),
        updatedAt: session?.updatedAt ?? goal.createdAt,
        destination: session ? { threadId: session.threadId } : { drawer: "goals", id: goal.id },
      },
    });
  }
  if (input.routines.state === "ready") {
    const data = input.routines.data;
    const latestRun = new Map<string, RoutinesPayload["runs"][number]>();
    for (const run of data.runs) {
      const time = run.finishedAt ?? run.startedAt ?? run.createdAt ?? 0;
      const previous = latestRun.get(run.routineId);
      if (time >= (previous?.finishedAt ?? previous?.startedAt ?? previous?.createdAt ?? 0)) latestRun.set(run.routineId, run);
    }
    for (const routine of data.routines) {
      const run = latestRun.get(routine.id);
      const failed = Boolean(routine.warning || routine.failureStreak || run?.status === "failed");
      if (!failed && !routine.enabled) continue;
      const done = !failed && Boolean(run?.finishedAt && input.now - run.finishedAt < DAY && ["done", "completed", "succeeded"].includes(run.status));
      const next = routine.nextRunAt;
      rows.push({
        group: failed ? "decision" : done ? "done" : "moving",
        owner: names.get(routine.botId) ?? null,
        source: {
          id: `routine:${routine.id}`, kind: "routine", title: routine.name,
          detail: failed ? routine.warning ?? "Open the routine to review its last failure."
            : done ? "The last scheduled run completed."
            : next && Number.isFinite(next) ? `Next run ${new Date(next).toLocaleString()}.` : "Open the routine to view its schedule.",
          health: "ready", verifiedAt: input.routines.lastVerifiedAt, destination: { drawer: "routines", id: routine.id },
        },
      });
    }
  } else if (input.routines.state === "unavailable") {
    rows.push({ group: "decision", owner: null, source: {
      id: "routine:status", kind: "routine", title: "Routines unavailable",
      detail: "Open Routines to retry loading the schedule.", health: "unavailable",
      verifiedAt: input.routines.lastVerifiedAt, destination: { drawer: "routines" },
    } });
  }
  if (input.signals) {
    const scan = input.signals;
    const unavailable = scan.sources?.filter(source => !source.available) ?? [];
    const verifiedAt = scan.lastSuccessfulAt ?? (unavailable.length === 0 ? scan.scannedAt : undefined);
    const allFailed = Boolean(scan.sources?.length && unavailable.length === scan.sources.length);
    const health = scan.showingPrevious ? "stale" : allFailed ? "unavailable" : unavailable.length ? "partial"
      : validTime(verifiedAt, input.now) && input.now - verifiedAt <= DAY ? "ready" : validTime(verifiedAt, input.now) ? "stale" : "unknown";
    rows.push({ group: health === "ready" ? "done" : "decision", owner: null, source: {
      id: "signal:status", kind: "signal", title: "Signals scan", health, verifiedAt,
      detail: unavailable.length ? `${unavailable.map(source => source.name).join(", ")} unavailable.`
        : health === "ready" ? "The latest scan is ready to review." : "Open Signals to check the latest sources.",
      destination: { drawer: "radar" },
    } });
  }
  return rows;
}

export function freshnessLabel(source: Pick<ContextSource, "health" | "verifiedAt" | "updatedAt">, now: number): string {
  const { health, verifiedAt, updatedAt } = source;
  const stamp = validTime(verifiedAt, now) ? new Date(verifiedAt).toLocaleString() : null;
  const updated = validTime(updatedAt, now) ? new Date(updatedAt).toLocaleString() : null;
  if (health === "ready") {
    if (stamp) return `Verified ${stamp}`;
    if (updated) return `Updated ${updated} · Not verified`;
    return "Time unknown";
  }
  const state = { stale: "Stale", partial: "Partial results", unavailable: "Unavailable", unknown: "Time unknown" }[health];
  if (stamp) return `${state} · Last verified ${stamp}`;
  if (updated) return `${state} · Updated ${updated}`;
  return state;
}

export function contextSection(source: ContextSource): string {
  const title = bounded(source.title, TITLE_LIMIT);
  const detail = bounded(source.detail, TEXT_LIMIT);
  return `Attached ${source.kind}: ${title}${detail ? `\n${detail}` : ""}`;
}

export function contextPayload(text: string, source: ContextSource | null): string {
  return source ? `${text}\n\n${contextSection(source)}` : text;
}

export type Capture = { id: string; kind: "note" | "task"; text: string; at: number; completed: boolean };
type CaptureStorage = Pick<Storage, "getItem" | "setItem">;
const CAPTURE_KEY = "kerr.brainCaptures.v1";

export function readCaptures(storage: Pick<Storage, "getItem">): Capture[] {
  const raw: unknown = JSON.parse(storage.getItem(CAPTURE_KEY) ?? "[]");
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is Capture => item && typeof item.id === "string"
    && typeof item.text === "string" && Number.isFinite(item.at) && typeof item.completed === "boolean"
    && (item.kind === "task" || item.kind === "note"));
}

export function saveCapture(storage: CaptureStorage, kind: Capture["kind"], raw: string, now = Date.now()): Capture[] {
  const text = raw.trim();
  if (!text || text.length > 8000) throw new Error("Use between 1 and 8,000 characters.");
  const items = readCaptures(storage);
  const next: Capture[] = [{ id: crypto.randomUUID(), kind, text, at: now, completed: false }, ...items];
  storage.setItem(CAPTURE_KEY, JSON.stringify(next));
  return next;
}

export function setCaptureCompleted(storage: CaptureStorage, id: string, completed: boolean): Capture[] {
  const next = readCaptures(storage).map(item => item.id === id && item.kind === "task" ? { ...item, completed } : item);
  storage.setItem(CAPTURE_KEY, JSON.stringify(next));
  return next;
}

const DECISION_PRIORITY = (row: BriefRow): number => {
  if (row.group !== "decision") return 100;
  if (row.source.id.startsWith("failed-send:")) return 0;
  if (row.source.id.startsWith("regression:")) return 1;
  if (row.source.id.startsWith("ops-esc:")) return 2;
  if (row.source.id.startsWith("charter-gap:")) return 3;
  return 4;
};

/** Orders brief rows so the most important pending decision always surfaces first. */
export function prioritizeBriefRows(rows: readonly BriefRow[]): BriefRow[] {
  return [...rows].sort((a, b) => DECISION_PRIORITY(a) - DECISION_PRIORITY(b));
}

export function topPendingDecision(rows: readonly BriefRow[]): BriefRow | null {
  return prioritizeBriefRows(rows).find((row) => row.group === "decision") ?? null;
}
