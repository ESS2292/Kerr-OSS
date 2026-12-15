// Wave C3 Proposals 37, 38, 39, and 40 server persistence & safety guards:
// - 37: Per-screen-size data-only layouts with keyboard reset & preview-before-apply.
// - 38: Focus restoration stack across interruptions + quiet-mode notification batching.
// - 39: Opt-in session parking/hibernation ONLY for completed/idle, hidden, resumable sessions (excludes builds, previews, pending questions).
// - 40: Unmistakable desktop control with target, input owner, Stop shortcut, immediate pause on takeover or target change, and zero further input after takeover.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";
import {
  DEFAULT_LAYOUT,
  describeLayoutFromText,
  partitionWorkspaceNotifications,
  type FocusBookmark,
  type ScreenSizeBucket,
  type WorkspaceLayoutSpec,
  type WorkspaceNotification,
} from "../../shared/workspace-pilot.ts";

export { DEFAULT_LAYOUT, describeLayoutFromText, partitionWorkspaceNotifications };
export type { FocusBookmark, ScreenSizeBucket, WorkspaceLayoutSpec, WorkspaceNotification };

export interface SessionParkCandidate {
  sessionId: string;
  label: string;
  state: "running" | "idle" | "completed" | "failed";
  hidden: boolean;
  resumeSupported: boolean;
  runningProcesses: number;
  activePreview: boolean;
  pendingQuestions: number;
  estimatedMemoryMb: number;
  estimatedReopenMs: number;
}

export interface HostSessionInventoryEntry {
  sessionId: string;
  label: string;
  state: "running" | "idle" | "completed" | "failed";
  hidden: boolean;
  resumeSupported: boolean;
  runningProcesses: number;
  activePreview: boolean;
  pendingQuestions: number;
  /** Measured RSS in MB when available on host, or null if process isolation makes measurement impossible. */
  measuredMemoryMb: number | null;
  checkpointData?: Record<string, unknown>;
}

export interface ParkedSessionCheckpoint {
  sessionId: string;
  label: string;
  parkedAt: number;
  beforeMemoryMb: number | null;
  afterMemoryMb: number | null;
  savedMemoryMb: number | null;
  memoryUnknown: boolean;
  checkpointData?: Record<string, unknown>;
  resumedAt?: number;
  reopenMs?: number;
}

export interface SessionParkDecision {
  sessionId: string;
  label: string;
  eligible: boolean;
  excludedReasons: string[];
  /** Exact measured or evaluated MB saved; null when host cannot isolate per-session memory. */
  savedMemoryMb: number | null;
  memoryUnknown?: boolean;
  reopenMs: number;
}

export interface DesktopControlSession {
  id: string;
  targetWindow: string;
  inputOwner: string;
  stopShortcut: string;
  testWorkspace?: string;
  status: "active" | "paused" | "stopped";
  pauseReason?: string;
  takenOverByUser: boolean;
  targetChanged: boolean;
  blockedInputsAfterTakeover: number;
  startedAt: number;
  updatedAt: number;
}

export interface WorkspacePilotState {
  layouts: Partial<Record<ScreenSizeBucket, WorkspaceLayoutSpec>>;
  focusStack: FocusBookmark[];
  quietMode: boolean;
  parkedSessionIds: string[];
  parkedCheckpoints?: Record<string, ParkedSessionCheckpoint>;
  desktopControl: DesktopControlSession | null;
}

const storeFile = (dataDir: string) => join(dataDir, "kerr", "pilot", "workspace-state.json");

function emptyState(): WorkspacePilotState {
  return {
    layouts: {},
    focusStack: [],
    quietMode: false,
    parkedSessionIds: [],
    parkedCheckpoints: {},
    desktopControl: null,
  };
}

export function readWorkspacePilotState(dataDir: string): WorkspacePilotState {
  try {
    const parsed = JSON.parse(readFileSync(storeFile(dataDir), "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return emptyState();
    return { ...emptyState(), ...(parsed as Partial<WorkspacePilotState>) };
  } catch {
    return emptyState();
  }
}

function saveWorkspacePilotState(dataDir: string, state: WorkspacePilotState): void {
  const path = storeFile(dataDir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

/** Proposal 37: Saves an applied data-only layout per screen size, or resets to default. */
export function saveWorkspaceLayout(
  dataDir: string,
  layout: WorkspaceLayoutSpec,
): WorkspaceLayoutSpec {
  const state = readWorkspacePilotState(dataDir);
  const applied: WorkspaceLayoutSpec = { ...layout, executable: false, previewOnly: false };
  state.layouts[applied.screenSize] = applied;
  saveWorkspacePilotState(dataDir, state);
  return applied;
}

export function resetWorkspaceLayout(dataDir: string, screenSize: ScreenSizeBucket, now = Date.now()): WorkspaceLayoutSpec {
  return saveWorkspaceLayout(dataDir, DEFAULT_LAYOUT(screenSize, now));
}

/** Proposal 38: Saves and restores exact focus bookmark (control, text selection, scroll point) across screen changes or interruptions. */
export function pushFocusBookmark(dataDir: string, bookmark: Omit<FocusBookmark, "id" | "savedAt">, now = Date.now()): FocusBookmark {
  const state = readWorkspacePilotState(dataDir);
  const saved: FocusBookmark = { ...bookmark, id: `foc-${now.toString(36)}-${state.focusStack.length + 1}`, savedAt: now };
  state.focusStack = [...state.focusStack.slice(-19), saved];
  saveWorkspacePilotState(dataDir, state);
  return saved;
}

export function popFocusBookmark(dataDir: string): FocusBookmark | null {
  const state = readWorkspacePilotState(dataDir);
  const last = state.focusStack.pop() ?? null;
  saveWorkspacePilotState(dataDir, state);
  return last;
}

/**
 * Proposal 39: Evaluates opt-in session parking eligibility.
 * ONLY completed/idle, hidden sessions with proven resume support may park.
 * Strictly excludes running processes (e.g. builds), active previews, and unanswered pending questions.
 */
export function evaluateSessionParkEligibility(candidates: readonly SessionParkCandidate[]): SessionParkDecision[] {
  return candidates.map((c) => {
    const excludedReasons: string[] = [];
    if (c.state !== "idle" && c.state !== "completed") excludedReasons.push(`session state is "${c.state}"`);
    if (!c.hidden) excludedReasons.push("session is currently visible");
    if (!c.resumeSupported) excludedReasons.push("resume support not verified");
    if (c.runningProcesses > 0) excludedReasons.push(`${c.runningProcesses} running process(es) active`);
    if (c.activePreview) excludedReasons.push("active preview open");
    if (c.pendingQuestions > 0) excludedReasons.push(`${c.pendingQuestions} unanswered question(s) pending`);

    const eligible = excludedReasons.length === 0;
    return {
      sessionId: c.sessionId,
      label: c.label,
      eligible,
      excludedReasons,
      savedMemoryMb: eligible ? Math.max(0, Math.round(c.estimatedMemoryMb)) : 0,
      reopenMs: Math.max(0, Math.round(c.estimatedReopenMs)),
    };
  });
}

export function parkEligibleSessions(
  dataDir: string,
  candidates: readonly SessionParkCandidate[],
  options?: { hostInventory?: readonly HostSessionInventoryEntry[] },
): { decisions: SessionParkDecision[]; parkedIds: string[]; totalSavedMemoryMb: number | null; unknownMemoryCount: number } {
  // Proposal 39 (Baseline Failure #7 fix): When hostInventory is provided, NEVER park or credit MB
  // for a nonexistent candidate (e.g. a fabricated "idle-worker" claiming 185 MB)!
  const inventoryMap = options?.hostInventory
    ? new Map(options.hostInventory.map((item) => [item.sessionId, item]))
    : null;

  const decisions: SessionParkDecision[] = candidates.map((c) => {
    if (inventoryMap) {
      const hostItem = inventoryMap.get(c.sessionId);
      if (!hostItem) {
        return {
          sessionId: c.sessionId,
          label: c.label,
          eligible: false,
          excludedReasons: ["session does not exist in host inventory"],
          savedMemoryMb: 0,
          reopenMs: 0,
        };
      }
      // Evaluate using authoritative HOST state rather than caller-claimed fields!
      const [evaluated] = evaluateSessionParkEligibility([{
        sessionId: hostItem.sessionId,
        label: hostItem.label,
        state: hostItem.state,
        hidden: hostItem.hidden,
        resumeSupported: hostItem.resumeSupported,
        runningProcesses: hostItem.runningProcesses,
        activePreview: hostItem.activePreview,
        pendingQuestions: hostItem.pendingQuestions,
        estimatedMemoryMb: hostItem.measuredMemoryMb ?? 0,
        estimatedReopenMs: c.estimatedReopenMs,
      }]);
      const memUnknown = evaluated!.eligible && hostItem.measuredMemoryMb === null;
      return {
        ...evaluated!,
        savedMemoryMb: !evaluated!.eligible ? 0 : memUnknown ? null : Math.max(0, Math.round(hostItem.measuredMemoryMb!)),
        ...(memUnknown ? { memoryUnknown: true } : {}),
      };
    }
    return evaluateSessionParkEligibility([c])[0]!;
  });

  const parkedIds = decisions.filter((d) => d.eligible).map((d) => d.sessionId);
  const unknownMemoryCount = decisions.filter((d) => d.eligible && d.savedMemoryMb === null).length;
  const totalSavedMemoryMb = unknownMemoryCount > 0
    ? null
    : decisions.reduce((sum, d) => sum + (d.savedMemoryMb ?? 0), 0);
  const state = readWorkspacePilotState(dataDir);
  if (parkedIds.length > 0) {
    state.parkedSessionIds = [...new Set([...state.parkedSessionIds, ...parkedIds])];
    const checkpoints = state.parkedCheckpoints ?? (state.parkedCheckpoints = {});
    const now = Date.now();
    for (const d of decisions) {
      if (!d.eligible) continue;
      const hostItem = inventoryMap?.get(d.sessionId);
      checkpoints[d.sessionId] = {
        sessionId: d.sessionId,
        label: d.label,
        parkedAt: now,
        beforeMemoryMb: hostItem ? hostItem.measuredMemoryMb : d.savedMemoryMb,
        afterMemoryMb: hostItem ? (hostItem.measuredMemoryMb === null ? null : 0) : 0,
        savedMemoryMb: d.savedMemoryMb,
        memoryUnknown: d.savedMemoryMb === null,
        ...(hostItem?.checkpointData ? { checkpointData: hostItem.checkpointData } : {}),
      };
    }
    saveWorkspacePilotState(dataDir, state);
  }
  return { decisions, parkedIds, totalSavedMemoryMb, unknownMemoryCount };
}

/**
 * Proposal 39: Parks real host sessions with checkpoint persistence, actual resource release,
 * and before/after memory measurement (reporting null/"unknown" when isolation is impossible).
 */
export async function parkHostSessions(
  dataDir: string,
  hostInventory: readonly HostSessionInventoryEntry[],
  options: {
    requestedIds?: readonly string[];
    releaseSession: (sessionId: string) => Promise<{ released: boolean; beforeMemoryMb: number | null; afterMemoryMb: number | null }>;
    now?: number;
  },
): Promise<{
  decisions: SessionParkDecision[];
  parkedIds: string[];
  checkpoints: ParkedSessionCheckpoint[];
  totalSavedMemoryMb: number | null;
  memoryDisplay: string;
}> {
  const now = options.now ?? Date.now();
  const invMap = new Map(hostInventory.map((s) => [s.sessionId, s]));
  const idsToCheck = options.requestedIds?.length ? options.requestedIds : hostInventory.map((s) => s.sessionId);
  const decisions: SessionParkDecision[] = [];
  const parkedIds: string[] = [];
  const checkpoints: ParkedSessionCheckpoint[] = [];
  const state = readWorkspacePilotState(dataDir);
  const savedMap = state.parkedCheckpoints ?? (state.parkedCheckpoints = {});

  for (const id of idsToCheck) {
    const hostItem = invMap.get(id);
    if (!hostItem) {
      decisions.push({
        sessionId: id,
        label: id,
        eligible: false,
        excludedReasons: ["session does not exist in host inventory"],
        savedMemoryMb: 0,
        reopenMs: 0,
      });
      continue;
    }
    const [evalRes] = evaluateSessionParkEligibility([{
      ...hostItem,
      estimatedMemoryMb: hostItem.measuredMemoryMb ?? 0,
      estimatedReopenMs: 0,
    }]);
    if (!evalRes!.eligible) {
      decisions.push({ ...evalRes!, savedMemoryMb: 0 });
      continue;
    }
    const rel = await options.releaseSession(hostItem.sessionId);
    if (!rel.released) {
      decisions.push({
        sessionId: hostItem.sessionId,
        label: hostItem.label,
        eligible: false,
        excludedReasons: ["host failed to release session resources"],
        savedMemoryMb: 0,
        reopenMs: 0,
      });
      continue;
    }
    const measurable = typeof rel.beforeMemoryMb === "number" && Number.isFinite(rel.beforeMemoryMb)
      && typeof rel.afterMemoryMb === "number" && Number.isFinite(rel.afterMemoryMb);
    const savedMb = measurable ? Math.max(0, Math.round(rel.beforeMemoryMb! - rel.afterMemoryMb!)) : null;
    const cp: ParkedSessionCheckpoint = {
      sessionId: hostItem.sessionId,
      label: hostItem.label,
      parkedAt: now,
      beforeMemoryMb: rel.beforeMemoryMb,
      afterMemoryMb: rel.afterMemoryMb,
      savedMemoryMb: savedMb,
      memoryUnknown: !measurable,
      ...(hostItem.checkpointData ? { checkpointData: hostItem.checkpointData } : {}),
    };
    savedMap[hostItem.sessionId] = cp;
    checkpoints.push(cp);
    parkedIds.push(hostItem.sessionId);
    decisions.push({
      sessionId: hostItem.sessionId,
      label: hostItem.label,
      eligible: true,
      excludedReasons: [],
      savedMemoryMb: savedMb,
      ...(measurable ? {} : { memoryUnknown: true }),
      reopenMs: 0,
    });
  }

  if (parkedIds.length > 0) {
    state.parkedSessionIds = [...new Set([...state.parkedSessionIds, ...parkedIds])];
    saveWorkspacePilotState(dataDir, state);
  }
  const hasUnknown = checkpoints.some((c) => c.memoryUnknown);
  const totalSavedMemoryMb = hasUnknown
    ? null
    : checkpoints.reduce((sum, c) => sum + (c.savedMemoryMb ?? 0), 0);
  return {
    decisions,
    parkedIds,
    checkpoints,
    totalSavedMemoryMb,
    memoryDisplay: totalSavedMemoryMb === null ? "unknown" : `${totalSavedMemoryMb} MB`,
  };
}

/** Proposal 39: Resumes a parked session from its persisted checkpoint and measures actual reopen duration. */
export async function resumeParkedSession(
  dataDir: string,
  sessionId: string,
  restoreFn: (checkpoint: ParkedSessionCheckpoint) => Promise<void> | void,
  now = Date.now(),
): Promise<{ ok: true; checkpoint: ParkedSessionCheckpoint; reopenMs: number } | { ok: false; error: string }> {
  const state = readWorkspacePilotState(dataDir);
  const cp = state.parkedCheckpoints?.[sessionId];
  if (!cp) return { ok: false, error: `No parked checkpoint found for session "${sessionId}".` };
  const started = Date.now();
  await restoreFn(cp);
  const reopenMs = Math.max(0, Date.now() - started);
  cp.resumedAt = now;
  cp.reopenMs = reopenMs;
  state.parkedSessionIds = state.parkedSessionIds.filter((id) => id !== sessionId);
  saveWorkspacePilotState(dataDir, state);
  return { ok: true, checkpoint: cp, reopenMs };
}

/** Proposal 40: Starts a desktop control session showing target window, input owner, Stop shortcut, and optional test workspace. */
export function startDesktopControl(
  dataDir: string,
  input: { targetWindow: string; inputOwner: string; stopShortcut?: string; testWorkspace?: string },
  now = Date.now(),
): DesktopControlSession {
  const state = readWorkspacePilotState(dataDir);
  const session: DesktopControlSession = {
    id: `desk-${now.toString(36)}`,
    targetWindow: input.targetWindow.trim(),
    inputOwner: input.inputOwner.trim(),
    stopShortcut: input.stopShortcut?.trim() || "Ctrl+Alt+Esc",
    ...(input.testWorkspace?.trim() ? { testWorkspace: input.testWorkspace.trim() } : {}),
    status: "active",
    takenOverByUser: false,
    targetChanged: false,
    blockedInputsAfterTakeover: 0,
    startedAt: now,
    updatedAt: now,
  };
  state.desktopControl = session;
  saveWorkspacePilotState(dataDir, state);
  return session;
}

/** Proposal 40: Immediately pauses desktop control on user takeover or unexpected foreground target change. */
export function interruptDesktopControl(
  dataDir: string,
  reason: "user-takeover" | "target-changed" | "stop-shortcut",
  detail?: string,
  now = Date.now(),
): DesktopControlSession | null {
  const state = readWorkspacePilotState(dataDir);
  const desk = state.desktopControl;
  if (!desk) return null;
  desk.status = reason === "stop-shortcut" ? "stopped" : "paused";
  if (reason === "user-takeover") desk.takenOverByUser = true;
  if (reason === "target-changed") desk.targetChanged = true;
  desk.pauseReason = detail?.trim() || (
    reason === "user-takeover"
      ? "Paused immediately because the user took over mouse/keyboard input."
      : reason === "target-changed"
        ? "Paused immediately because the active target window changed."
        : "Stopped via Stop shortcut."
  );
  desk.updatedAt = now;
  saveWorkspacePilotState(dataDir, state);
  return desk;
}

/** Proposal 40: Strict input gate — allows zero further synthetic input after user takeover, target change, or stop. */
export function authorizeDesktopInput(
  dataDir: string,
  input: { activeWindow: string; action: string },
  now = Date.now(),
): { allowed: boolean; reason: string; session: DesktopControlSession | null } {
  const state = readWorkspacePilotState(dataDir);
  const desk = state.desktopControl;
  if (!desk) return { allowed: false, reason: "No active desktop control session.", session: null };
  if (desk.takenOverByUser || desk.status !== "active") {
    desk.blockedInputsAfterTakeover += 1;
    desk.updatedAt = now;
    saveWorkspacePilotState(dataDir, state);
    return {
      allowed: false,
      reason: desk.pauseReason || `Desktop control is ${desk.status}; no further input allowed.`,
      session: desk,
    };
  }
  if (input.activeWindow.trim().toLowerCase() !== desk.targetWindow.trim().toLowerCase()) {
    desk.status = "paused";
    desk.targetChanged = true;
    desk.pauseReason = `Target window changed from "${desk.targetWindow}" to "${input.activeWindow}"; input blocked.`;
    desk.blockedInputsAfterTakeover += 1;
    desk.updatedAt = now;
    saveWorkspacePilotState(dataDir, state);
    return { allowed: false, reason: desk.pauseReason, session: desk };
  }
  return { allowed: true, reason: `Authorized for ${desk.inputOwner} on "${desk.targetWindow}".`, session: desk };
}
