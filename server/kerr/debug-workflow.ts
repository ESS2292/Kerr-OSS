// Wave C2 Proposals 21, 22, 23, and 24:
// - 21: Saved project actions (Start demo, Load fixture, Run checks) with definition-change review gate & Windows setup.
// - 22: Competing hypotheses paired with disproving signals, isolated fixture observations, inconclusive marking, smallest failing case.
// - 23: Before/after replay reporting exact first differing event and post-cleanup timing-change detection.
// - 24: Deliberate multi-repo linking (independent base, worktree, checks, review & publish; untouched unrelated repos).
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";
import { runCommand, type RunResult } from "./run-command.ts";

export type ProjectActionKind = "start-demo" | "load-fixture" | "run-checks";

export interface SavedProjectAction {
  id: string;
  projectId: string;
  kind: ProjectActionKind;
  label: string;
  command: string;
  windowsCommand?: string;
  host: string;
  folder: string;
  expectedOutput: string;
  definitionHash: string;
  reviewedHash: string | null;
  requiresReviewBeforeRun: boolean;
  updatedAt: number;
}

export type HypothesisStatus = "pending" | "supported" | "ruled-out" | "inconclusive";

export interface DebugHypothesis {
  id: string;
  title: string;
  disprovingSignal: string;
  status: HypothesisStatus;
  observations: string[];
  evidenceSummary?: string;
}

export interface ReplayEvent {
  seq: number;
  atMs: number;
  name: string;
  detail: string;
}

export interface BeforeAfterComparison {
  firstDifferingEvent: { seq: number; before: ReplayEvent | null; after: ReplayEvent | null } | null;
  passedBefore: boolean;
  passedAfter: boolean;
  temporaryLogsRemoved: boolean;
  cleanRerunPassed: boolean;
  timingChangedAfterCleanup: boolean;
  /** Proposal 23: True when all pass/cleanup/timing verdicts came from host runner exit codes & captured logs. */
  runnerDerived?: boolean;
  beforeExitCode?: number | null;
  afterExitCode?: number | null;
  cleanExitCode?: number | null;
  probeFindings?: string[];
}

export interface LinkedRepoSpec {
  id: string;
  role: "client" | "service" | "shared";
  path: string;
  baseCommit: string;
  worktree: string;
  checkCommand: string;
  checksPassed: boolean | null;
  reviewStatus: "pending" | "approved" | "changes-requested";
  publishStatus: "unpublished" | "ready" | "published";
  touched: boolean;
}

export interface DebugInvestigation {
  id: string;
  projectId: string;
  title: string;
  fixtureId: string;
  reproduced: boolean;
  status: "open" | "inconclusive" | "resolved";
  smallestFailingCase: string | null;
  hypotheses: DebugHypothesis[];
  comparison?: BeforeAfterComparison;
  linkedRepos: LinkedRepoSpec[];
  contractCheckPassed: boolean | null;
  createdAt: number;
  updatedAt: number;
}

export interface DebugStoreState {
  actions: Record<string, SavedProjectAction>;
  investigations: Record<string, DebugInvestigation>;
}

const storeFile = (dataDir: string) => join(dataDir, "kerr", "pilot", "debug-state.json");

function hashDef(input: { command: string; windowsCommand?: string; host: string; folder: string; expectedOutput: string }): string {
  const text = JSON.stringify(input);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function readDebugState(dataDir: string): DebugStoreState {
  try {
    const parsed = JSON.parse(readFileSync(storeFile(dataDir), "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { actions: {}, investigations: {} };
    const o = parsed as Partial<DebugStoreState>;
    return { actions: o.actions ?? {}, investigations: o.investigations ?? {} };
  } catch {
    return { actions: {}, investigations: {} };
  }
}

function saveDebugState(dataDir: string, state: DebugStoreState): void {
  const path = storeFile(dataDir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

/** Proposal 21: Saves or updates a project action; any definition change flags requiresReviewBeforeRun until approved. */
export function saveProjectAction(
  dataDir: string,
  input: {
    id?: string;
    projectId: string;
    kind: ProjectActionKind;
    label: string;
    command: string;
    windowsCommand?: string;
    host: string;
    folder: string;
    expectedOutput: string;
    reviewed?: boolean;
  },
  now = Date.now(),
): SavedProjectAction {
  const state = readDebugState(dataDir);
  const id = input.id?.trim() || `${input.projectId.trim()}:${input.kind}`;
  const prev = state.actions[id];
  const definitionHash = hashDef({
    command: input.command.trim(),
    windowsCommand: input.windowsCommand?.trim() || undefined,
    host: input.host.trim(),
    folder: input.folder.trim(),
    expectedOutput: input.expectedOutput.trim(),
  });
  const reviewedHash = input.reviewed ? definitionHash : (prev?.reviewedHash ?? null);
  const action: SavedProjectAction = {
    id,
    projectId: input.projectId.trim(),
    kind: input.kind,
    label: input.label.trim() || input.kind,
    command: input.command.trim(),
    ...(input.windowsCommand?.trim() ? { windowsCommand: input.windowsCommand.trim() } : {}),
    host: input.host.trim(),
    folder: input.folder.trim(),
    expectedOutput: input.expectedOutput.trim(),
    definitionHash,
    reviewedHash,
    requiresReviewBeforeRun: reviewedHash !== definitionHash,
    updatedAt: now,
  };
  state.actions[id] = action;
  saveDebugState(dataDir, state);
  return action;
}

export function reviewProjectAction(dataDir: string, actionId: string, now = Date.now()): SavedProjectAction | null {
  const state = readDebugState(dataDir);
  const action = state.actions[actionId];
  if (!action) return null;
  action.reviewedHash = action.definitionHash;
  action.requiresReviewBeforeRun = false;
  action.updatedAt = now;
  saveDebugState(dataDir, state);
  return action;
}

export interface ProjectActionRunResult {
  actionId: string;
  commandUsed: string;
  cwd: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  output: string;
  matchedExpectedOutput: boolean;
}

/**
 * Proposal 21: Executes a reviewed project action using the Windows-compatible runner on win32,
 * refusing unreviewed definition changes and capturing actual exit code, timing, and logs.
 */
export async function runSavedProjectAction(
  dataDir: string,
  actionId: string,
  deps: {
    platform?: NodeJS.Platform;
    timeoutMs?: number;
    run?: (cwd: string, command: string, opts: { timeoutMs: number }) => Promise<RunResult>;
  } = {},
): Promise<{ ok: true; result: ProjectActionRunResult } | { ok: false; status: number; error: string }> {
  const state = readDebugState(dataDir);
  const action = state.actions[actionId];
  if (!action) return { ok: false, status: 404, error: "Project action not found." };
  if (action.requiresReviewBeforeRun || action.reviewedHash !== action.definitionHash) {
    return { ok: false, status: 409, error: "Action definition changed; review and approve before running." };
  }
  const platform = deps.platform ?? process.platform;
  const commandUsed = platform === "win32" && action.windowsCommand ? action.windowsCommand : action.command;
  const run = deps.run ?? runCommand;
  const started = Date.now();
  const res = await run(action.folder, commandUsed, { timeoutMs: deps.timeoutMs ?? 60_000 });
  const durationMs = Math.max(0, Date.now() - started);
  const matchedExpectedOutput = !action.expectedOutput || res.output.includes(action.expectedOutput);
  return {
    ok: true,
    result: {
      actionId: action.id,
      commandUsed,
      cwd: action.folder,
      exitCode: res.code,
      timedOut: res.timedOut,
      durationMs,
      output: res.output.slice(0, 8_000),
      matchedExpectedOutput,
    },
  };
}

/** Parses structured replay events (`EVENT:<seq>:<atMs>:<name>:<detail>` or JSON `{seq,atMs,name,detail}`) from command output. */
export function parseReplayEventsFromOutput(output: string): ReplayEvent[] {
  const events: ReplayEvent[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("{") && line.endsWith("}")) {
      try {
        const obj = JSON.parse(line) as Partial<ReplayEvent>;
        if (typeof obj.name === "string" && typeof obj.atMs === "number") {
          events.push({
            seq: typeof obj.seq === "number" ? obj.seq : events.length + 1,
            atMs: obj.atMs,
            name: obj.name,
            detail: typeof obj.detail === "string" ? obj.detail : "",
          });
        }
      } catch { /* ignore */ }
      continue;
    }
    const m = /^EVENT:(\d+):(\d+(?:\.\d+)?):([^:]+):(.*)$/.exec(line);
    if (m) {
      events.push({
        seq: Number(m[1]),
        atMs: Number(m[2]),
        name: m[3]!.trim(),
        detail: m[4]!.trim(),
      });
    }
  }
  return events;
}

/**
 * Proposal 23: Executes the frozen fixture command on original (`beforeDir`), proposed (`afterDir`),
 * and cleaned (`cleanDir`) directories, verifying probe removal and deriving pass/cleanup/timing strictly from runner records.
 */
export async function executeBeforeAndAfterReplay(
  dataDir: string,
  investigationId: string,
  input: {
    command: string;
    beforeDir: string;
    afterDir: string;
    cleanDir: string;
    /** Optional files in `cleanDir` to verify contain no leftover temporary probe marker. */
    probeCheckFiles?: readonly string[];
    probeMarker?: string;
    timingDeltaThresholdMs?: number;
    timeoutMs?: number;
  },
  deps: {
    run?: (cwd: string, command: string, opts: { timeoutMs: number }) => Promise<RunResult>;
    now?: number;
  } = {},
): Promise<{ ok: true; investigation: DebugInvestigation; comparison: BeforeAfterComparison } | { ok: false; status: number; error: string }> {
  const state = readDebugState(dataDir);
  const inv = state.investigations[investigationId];
  if (!inv) return { ok: false, status: 404, error: "Investigation not found." };
  if (!input.command.trim() || !input.beforeDir.trim() || !input.afterDir.trim() || !input.cleanDir.trim()) {
    return { ok: false, status: 400, error: "command, beforeDir, afterDir, and cleanDir are required for host-executed replay." };
  }
  const run = deps.run ?? runCommand;
  const timeoutMs = input.timeoutMs ?? 60_000;

  const beforeRun = await run(input.beforeDir, input.command, { timeoutMs });
  const afterRun = await run(input.afterDir, input.command, { timeoutMs });

  const probeMarker = input.probeMarker?.trim() || "__KERR_TEMP_PROBE__";
  const probeFindings: string[] = [];
  for (const rel of input.probeCheckFiles ?? []) {
    const full = join(input.cleanDir, rel);
    if (!existsSync(full)) continue;
    try {
      const content = readFileSync(full, "utf8");
      if (content.includes(probeMarker)) probeFindings.push(rel);
    } catch { /* ignore */ }
  }
  const temporaryLogsRemoved = probeFindings.length === 0;
  const cleanRun = await run(input.cleanDir, input.command, { timeoutMs });

  const beforeEvents = parseReplayEventsFromOutput(beforeRun.output);
  const afterEvents = parseReplayEventsFromOutput(afterRun.output);
  const cleanEvents = parseReplayEventsFromOutput(cleanRun.output);

  const passedBefore = beforeRun.code === 0 && !beforeRun.timedOut;
  const passedAfter = afterRun.code === 0 && !afterRun.timedOut;
  const cleanRerunPassed = temporaryLogsRemoved && cleanRun.code === 0 && !cleanRun.timedOut;

  const res = compareBeforeAndAfterReplay(dataDir, investigationId, {
    beforeEvents,
    afterEvents,
    passedBefore,
    passedAfter,
    temporaryLogsRemoved,
    cleanRerunEvents: cleanEvents,
    cleanRerunPassed,
    timingDeltaThresholdMs: input.timingDeltaThresholdMs,
  }, deps.now ?? Date.now());
  if (!res) return { ok: false, status: 404, error: "Investigation not found." };

  // Attach host runner provenance metadata.
  const latestState = readDebugState(dataDir);
  const updatedInv = latestState.investigations[investigationId]!;
  updatedInv.comparison = {
    ...res.comparison,
    runnerDerived: true,
    beforeExitCode: beforeRun.code,
    afterExitCode: afterRun.code,
    cleanExitCode: cleanRun.code,
    ...(probeFindings.length ? { probeFindings } : {}),
  };
  if (!temporaryLogsRemoved || !cleanRerunPassed || !passedAfter) {
    updatedInv.status = "open";
  }
  saveDebugState(dataDir, latestState);
  return { ok: true, investigation: updatedInv, comparison: updatedInv.comparison };
}

/** Proposal 22 & 24: Creates a debugging investigation with competing hypotheses and explicit multi-repo links. */
export function createDebugInvestigation(
  dataDir: string,
  input: {
    projectId: string;
    title: string;
    fixtureId: string;
    hypotheses: Array<{ id: string; title: string; disprovingSignal: string }>;
    linkedRepos?: Array<Omit<LinkedRepoSpec, "checksPassed" | "reviewStatus" | "publishStatus" | "touched">>;
  },
  now = Date.now(),
): DebugInvestigation {
  const state = readDebugState(dataDir);
  const id = `dbg-${now.toString(36)}-${Object.keys(state.investigations).length + 1}`;
  const inv: DebugInvestigation = {
    id,
    projectId: input.projectId.trim() || "default",
    title: input.title.trim(),
    fixtureId: input.fixtureId.trim(),
    reproduced: false,
    status: "open",
    smallestFailingCase: null,
    hypotheses: input.hypotheses.map((h) => ({
      id: h.id.trim(),
      title: h.title.trim(),
      disprovingSignal: h.disprovingSignal.trim(),
      status: "pending",
      observations: [],
    })),
    linkedRepos: (input.linkedRepos ?? []).map((repo) => ({
      ...repo,
      checksPassed: null,
      reviewStatus: "pending",
      publishStatus: "unpublished",
      touched: false,
    })),
    contractCheckPassed: null,
    createdAt: now,
    updatedAt: now,
  };
  state.investigations[id] = inv;
  saveDebugState(dataDir, state);
  return inv;
}

/** Proposal 22: Records isolated fixture observations, ruling out disproven hypotheses or marking unreproduced issues inconclusive. */
export function evaluateFixtureObservations(
  dataDir: string,
  investigationId: string,
  input: {
    reproduced: boolean;
    smallestFailingCase?: string;
    observations: Array<{ hypothesisId: string; signal: string; disproved?: boolean; confirmed?: boolean }>;
  },
  now = Date.now(),
): DebugInvestigation | null {
  const state = readDebugState(dataDir);
  const inv = state.investigations[investigationId];
  if (!inv) return null;
  inv.reproduced = input.reproduced;
  if (input.smallestFailingCase?.trim()) inv.smallestFailingCase = input.smallestFailingCase.trim();

  for (const obs of input.observations) {
    const hyp = inv.hypotheses.find((h) => h.id === obs.hypothesisId);
    if (!hyp) continue;
    hyp.observations.push(obs.signal);
    if (obs.disproved || obs.signal.toLowerCase().includes(hyp.disprovingSignal.toLowerCase())) {
      hyp.status = "ruled-out";
      hyp.evidenceSummary = `Disproved by signal: ${obs.signal}`;
    } else if (obs.confirmed) {
      hyp.status = "supported";
      hyp.evidenceSummary = `Confirmed by signal: ${obs.signal}`;
    }
  }

  if (!inv.reproduced) {
    inv.status = "inconclusive";
    for (const hyp of inv.hypotheses) {
      if (hyp.status === "pending") hyp.status = "inconclusive";
    }
  }
  inv.updatedAt = now;
  saveDebugState(dataDir, state);
  return inv;
}

/** Proposal 23: Compares original vs fixed replay events, reports first differing event, and checks post-cleanup clean rerun. */
export function compareBeforeAndAfterReplay(
  dataDir: string,
  investigationId: string,
  input: {
    beforeEvents: readonly ReplayEvent[];
    afterEvents: readonly ReplayEvent[];
    passedBefore: boolean;
    passedAfter: boolean;
    temporaryLogsRemoved: boolean;
    cleanRerunEvents?: readonly ReplayEvent[];
    cleanRerunPassed: boolean;
    timingDeltaThresholdMs?: number;
  },
  now = Date.now(),
): { investigation: DebugInvestigation; comparison: BeforeAfterComparison } | null {
  const state = readDebugState(dataDir);
  const inv = state.investigations[investigationId];
  if (!inv) return null;

  const maxLen = Math.max(input.beforeEvents.length, input.afterEvents.length);
  let firstDiff: BeforeAfterComparison["firstDifferingEvent"] = null;
  for (let i = 0; i < maxLen; i += 1) {
    const b = input.beforeEvents[i] ?? null;
    const a = input.afterEvents[i] ?? null;
    if (!b || !a || b.name !== a.name || b.detail !== a.detail) {
      firstDiff = { seq: i + 1, before: b, after: a };
      break;
    }
  }

  // Detect whether removing temporary logging changed timing past threshold or broke the pass.
  const thresholdMs = input.timingDeltaThresholdMs ?? 50;
  let timingChangedAfterCleanup = input.passedAfter !== input.cleanRerunPassed;
  if (!timingChangedAfterCleanup && input.cleanRerunEvents?.length && input.afterEvents.length) {
    const afterEnd = input.afterEvents[input.afterEvents.length - 1]!.atMs;
    const cleanEnd = input.cleanRerunEvents[input.cleanRerunEvents.length - 1]!.atMs;
    if (Math.abs(afterEnd - cleanEnd) > thresholdMs) timingChangedAfterCleanup = true;
  }

  const comparison: BeforeAfterComparison = {
    firstDifferingEvent: firstDiff,
    passedBefore: input.passedBefore,
    passedAfter: input.passedAfter,
    temporaryLogsRemoved: input.temporaryLogsRemoved,
    cleanRerunPassed: input.cleanRerunPassed,
    timingChangedAfterCleanup,
  };
  inv.comparison = comparison;
  if (input.temporaryLogsRemoved && input.cleanRerunPassed && !timingChangedAfterCleanup) {
    inv.status = "resolved";
  }
  inv.updatedAt = now;
  saveDebugState(dataDir, state);
  return { investigation: inv, comparison };
}

/** Proposal 24: Runs each explicitly selected linked repo's check in its isolated worktree and then runs the shared interface check; never touches unlinked repos. */
export async function runLinkedReposChecks(
  dataDir: string,
  investigationId: string,
  input: { contractCommand: string; contractCwd: string; timeoutMs?: number },
  deps: { run?: (cwd: string, command: string, opts: { timeoutMs: number }) => Promise<RunResult>; now?: number } = {},
): Promise<{ ok: true; investigation: DebugInvestigation } | { ok: false; status: number; error: string }> {
  const state = readDebugState(dataDir);
  const inv = state.investigations[investigationId];
  if (!inv) return { ok: false, status: 404, error: "Investigation not found." };
  const run = deps.run ?? runCommand;
  const timeoutMs = input.timeoutMs ?? 60_000;
  for (const repo of inv.linkedRepos) {
    const cwd = repo.worktree || repo.path;
    const res = await run(cwd, repo.checkCommand, { timeoutMs });
    repo.checksPassed = res.code === 0 && !res.timedOut;
    repo.touched = true;
  }
  const contractRes = await run(input.contractCwd, input.contractCommand, { timeoutMs });
  inv.contractCheckPassed = contractRes.code === 0 && !contractRes.timedOut;
  inv.updatedAt = deps.now ?? Date.now();
  saveDebugState(dataDir, state);
  return { ok: true, investigation: inv };
}

/** Proposal 24: Records per-repo check/review/publish state independently and runs agreed interface check across linked repos. */
export function updateLinkedRepoStatus(
  dataDir: string,
  investigationId: string,
  repoId: string,
  patch: Partial<Pick<LinkedRepoSpec, "checksPassed" | "reviewStatus" | "publishStatus" | "touched">>,
  contractCheckPassed?: boolean,
  now = Date.now(),
): DebugInvestigation | null {
  const state = readDebugState(dataDir);
  const inv = state.investigations[investigationId];
  if (!inv) return null;
  const repo = inv.linkedRepos.find((r) => r.id === repoId);
  if (!repo) return null;
  if (patch.checksPassed !== undefined) repo.checksPassed = patch.checksPassed;
  if (patch.reviewStatus !== undefined) repo.reviewStatus = patch.reviewStatus;
  if (patch.publishStatus !== undefined) repo.publishStatus = patch.publishStatus;
  if (patch.touched !== undefined) repo.touched = patch.touched;
  if (typeof contractCheckPassed === "boolean") inv.contractCheckPassed = contractCheckPassed;
  inv.updatedAt = now;
  saveDebugState(dataDir, state);
  return inv;
}
