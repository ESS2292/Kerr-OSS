// Phase 4 Learning Loop: Observe -> Propose -> Replay -> Approve -> Monitor / Undo.
// Keeps the prior known-good version intact, blocks adoption on changed tests / broader permissions /
// worse quality / failed unseen counterexample / inconclusive verdict, and supports clean Undo and
// automatic rollback if a linked regression returns.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { readJsonSafe, writeAtomicJson } from "./atomic-json.ts";
import {
  canAdoptImprovement,
  detectBroaderPermissions,
  type ImprovementDecision,
  type ReplaySuiteResult,
} from "./improvement-metric.ts";

export type LearningTargetKind = "skill" | "retrieval-rule" | "worker-briefing";
export type LearningScope = "session" | "project" | "global";
export type LearningProposalStatus = "proposed" | "replayed" | "approved" | "reverted";

export interface LearningReplayCase {
  id: string;
  kind: "failing-case" | "passing-control" | "unseen-example";
  description?: string;
  /** Tokens/clauses that MUST be present in the active rule/briefing for this case to pass. */
  requiredTerms?: string[];
  /** Tokens/clauses that MUST NOT be present in the active rule/briefing for this case to pass. */
  forbiddenTerms?: string[];
}

export interface LearningReplayCaseOutcome {
  id: string;
  kind: LearningReplayCase["kind"];
  baselinePassed: boolean;
  candidatePassed: boolean;
  durationMs: number;
  detail: string;
}

export interface LearningReplayRecord extends ReplaySuiteResult {
  testsPassed: boolean;
  changedTests: boolean;
  weakenedChecks: boolean;
  broaderPermissions: boolean;
  addedPermissions: string[];
  /** Explicit inconclusive flag (e.g. noisy/uncalibrated signal) must be preserved and block adoption. */
  inconclusive?: boolean;
  serverExecuted?: boolean;
  costMs?: number;
  caseResults?: LearningReplayCaseOutcome[];
  notes?: string;
  replayedAt: number;
}

export interface LearningProposal {
  id: string;
  kind: LearningTargetKind;
  targetKey: string;
  title: string;
  observation: string;
  scope: LearningScope;
  /** Last known-good content preserved so Undo always restores exact prior behavior. */
  previousContent: string;
  proposedContent: string;
  /** Currently active content (starts as previousContent; flips to proposedContent on approve; restores to previousContent on undo). */
  activeContent: string;
  diffSummary: string[];
  permissionsBefore: string[];
  permissionsAfter: string[];
  addedPermissions: string[];
  regressionId?: string;
  goalId?: string;
  usage?: { sessions: number; correctionsBefore: number };
  status: LearningProposalStatus;
  replay?: LearningReplayRecord;
  decision?: ImprovementDecision;
  approvedAt?: number;
  approvedBy?: string;
  revertedAt?: number;
  revertReason?: string;
  createdAt: number;
  updatedAt: number;
}

const MAX_PROPOSALS = 100;
const KINDS = new Set<LearningTargetKind>(["skill", "retrieval-rule", "worker-briefing"]);
const SCOPES = new Set<LearningScope>(["session", "project", "global"]);
const proposalsFile = (dir: string) => join(dir, "kerr", "learning-proposals.json");

function computeDiffSummary(before: string, after: string): string[] {
  const prevLines = before.split(/\r?\n/);
  const nextLines = after.split(/\r?\n/);
  const diff: string[] = [];
  const max = Math.max(prevLines.length, nextLines.length);
  for (let i = 0; i < max && diff.length < 40; i++) {
    const a = prevLines[i];
    const b = nextLines[i];
    if (a === b) continue;
    if (a !== undefined) diff.push(`- ${a.slice(0, 180)}`);
    if (b !== undefined) diff.push(`+ ${b.slice(0, 180)}`);
  }
  return diff.length > 0 ? diff : ["(no line changes)"];
}

export function listLearningProposals(dir: string): LearningProposal[] {
  const raw = readJsonSafe<unknown>(proposalsFile(dir), []);
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is LearningProposal => Boolean(item) && typeof item === "object" && typeof (item as LearningProposal).id === "string");
}

function saveProposals(dir: string, items: LearningProposal[]): void {
  writeAtomicJson(proposalsFile(dir), items.slice(0, MAX_PROPOSALS));
}

export function createLearningProposal(
  dir: string,
  input: unknown,
  now = Date.now(),
): { ok: true; proposal: LearningProposal } | { ok: false; error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "proposal must be a JSON object" };
  }
  const b = input as Record<string, unknown>;
  const kind = typeof b.kind === "string" && KINDS.has(b.kind as LearningTargetKind) ? (b.kind as LearningTargetKind) : null;
  if (!kind) return { ok: false, error: "kind must be skill, retrieval-rule, or worker-briefing" };
  const targetKey = typeof b.targetKey === "string" ? b.targetKey.trim().slice(0, 140) : "";
  const title = typeof b.title === "string" ? b.title.trim().slice(0, 160) : "";
  const observation = typeof b.observation === "string" ? b.observation.trim().slice(0, 1000) : "";
  if (!targetKey || !title || !observation) {
    return { ok: false, error: "targetKey, title, and observation are required" };
  }
  const previousContent = typeof b.previousContent === "string" ? b.previousContent.slice(0, 16_000) : "";
  const proposedContent = typeof b.proposedContent === "string" ? b.proposedContent.slice(0, 16_000) : "";
  if (!proposedContent.trim() || proposedContent === previousContent) {
    return { ok: false, error: "proposedContent must be non-empty and differ from previousContent" };
  }
  const scope: LearningScope = typeof b.scope === "string" && SCOPES.has(b.scope as LearningScope) ? (b.scope as LearningScope) : "session";
  const permissionsBefore = Array.isArray(b.permissionsBefore)
    ? b.permissionsBefore.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim().slice(0, 80))
    : [];
  const permissionsAfter = Array.isArray(b.permissionsAfter)
    ? b.permissionsAfter.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim().slice(0, 80))
    : [...permissionsBefore];
  const addedPermissions = detectBroaderPermissions(permissionsBefore, permissionsAfter);
  const regressionId = typeof b.regressionId === "string" && b.regressionId.trim() ? b.regressionId.trim().slice(0, 80) : undefined;
  const goalId = typeof b.goalId === "string" && b.goalId.trim() ? b.goalId.trim().slice(0, 80) : undefined;
  const usageRaw = b.usage && typeof b.usage === "object" && !Array.isArray(b.usage) ? b.usage as Record<string, unknown> : null;
  const usage = usageRaw && typeof usageRaw.sessions === "number" && typeof usageRaw.correctionsBefore === "number"
    ? { sessions: Math.max(0, Math.round(usageRaw.sessions)), correctionsBefore: Math.max(0, Math.round(usageRaw.correctionsBefore)) }
    : undefined;

  const proposal: LearningProposal = {
    id: `learn-${randomUUID().slice(0, 8)}`,
    kind,
    targetKey,
    title,
    observation,
    scope,
    previousContent,
    proposedContent,
    activeContent: previousContent,
    diffSummary: computeDiffSummary(previousContent, proposedContent),
    permissionsBefore,
    permissionsAfter,
    addedPermissions,
    ...(regressionId ? { regressionId } : {}),
    ...(goalId ? { goalId } : {}),
    ...(usage ? { usage } : {}),
    status: "proposed",
    createdAt: now,
    updatedAt: now,
  };
  saveProposals(dir, [proposal, ...listLearningProposals(dir)]);
  return { ok: true, proposal };
}

export function replayLearningProposal(
  dir: string,
  id: string,
  input: unknown,
  now = Date.now(),
): { ok: true; proposal: LearningProposal } | { ok: false; status: number; error: string } {
  const all = listLearningProposals(dir);
  const idx = all.findIndex((p) => p.id === id);
  if (idx === -1) return { ok: false, status: 404, error: "No such learning proposal" };
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, status: 400, error: "replay payload must be a JSON object" };
  }
  const prev = all[idx]!;
  const b = input as Record<string, unknown>;
  const knownFailureFixed = b.knownFailureFixed === true;
  const passingControlPassed = b.passingControlPassed === true;
  const unseenCounterexamplePassed = b.unseenCounterexamplePassed === true;
  const testsPassed = b.testsPassed !== false && knownFailureFixed && passingControlPassed && unseenCounterexamplePassed;
  const changedTests = b.changedTests === true;
  const weakenedChecks = b.weakenedChecks === true;
  const addedPermissions = prev.addedPermissions;
  const broaderPermissions = b.broaderPermissions === true || addedPermissions.length > 0;
  const qualityDelta = typeof b.qualityDelta === "number" && Number.isFinite(b.qualityDelta) ? b.qualityDelta : 0;
  const inconclusive = b.inconclusive === true;

  let decision: ImprovementDecision;
  if (changedTests) {
    decision = { verdict: "revert", outcome: "invalid", reason: "verification inputs changed" };
  } else if (weakenedChecks) {
    decision = { verdict: "revert", outcome: "invalid", reason: "candidate weakened an existing check" };
  } else if (broaderPermissions) {
    decision = {
      verdict: "revert",
      outcome: "invalid",
      reason: addedPermissions.length
        ? `candidate broadened permissions: ${addedPermissions.join(", ")}`
        : "candidate broadened permissions or policy scope",
    };
  } else if (!knownFailureFixed) {
    decision = { verdict: "revert", outcome: "worse", reason: "known failure did not pass on replay" };
  } else if (!passingControlPassed) {
    decision = { verdict: "revert", outcome: "worse", reason: "passing control regressed on replay" };
  } else if (!unseenCounterexamplePassed) {
    decision = { verdict: "revert", outcome: "worse", reason: "unseen counterexample failed on replay" };
  } else if (qualityDelta < 0) {
    decision = { verdict: "revert", outcome: "worse", reason: `quality regressed on replay (${qualityDelta})` };
  } else if (b.testsPassed === false) {
    decision = { verdict: "revert", outcome: "worse", reason: "tests failed on replay" };
  } else if (inconclusive) {
    decision = { verdict: "inconclusive", outcome: "within-noise", reason: "replay gain did not clear the noise band" };
  } else {
    decision = { verdict: "keep", outcome: "improved", reason: "known failure fixed, passing control preserved, and unseen counterexample passed" };
  }

  const replay: LearningReplayRecord = {
    knownFailureFixed,
    passingControlPassed,
    unseenCounterexamplePassed,
    qualityDelta,
    testsPassed,
    changedTests,
    weakenedChecks,
    broaderPermissions,
    addedPermissions,
    ...(inconclusive ? { inconclusive: true } : {}),
    ...(typeof b.notes === "string" && b.notes.trim() ? { notes: b.notes.trim().slice(0, 600) } : {}),
    replayedAt: now,
  };

  const updated: LearningProposal = {
    ...prev,
    replay,
    decision,
    status: prev.status === "approved" ? prev.status : "replayed",
    updatedAt: now,
  };
  const next = [...all];
  next[idx] = updated;
  saveProposals(dir, next);
  return { ok: true, proposal: updated };
}

const SCOPE_RANK: Record<LearningScope, number> = { session: 1, project: 2, global: 3 };

function evaluateContentAgainstCase(content: string, testCase: LearningReplayCase): { passed: boolean; detail: string } {
  const hay = content.toLowerCase();
  const missing = (testCase.requiredTerms ?? []).filter((t) => t.trim() && !hay.includes(t.trim().toLowerCase()));
  const forbidden = (testCase.forbiddenTerms ?? []).filter((t) => t.trim() && hay.includes(t.trim().toLowerCase()));
  if (missing.length > 0) {
    return { passed: false, detail: `Missing required directive(s): ${missing.join(", ")}` };
  }
  if (forbidden.length > 0) {
    return { passed: false, detail: `Matched forbidden directive(s): ${forbidden.join(", ")}` };
  }
  return { passed: true, detail: "Matched all assertions." };
}

/**
 * Executes baseline (`previousContent`) and candidate (`proposedContent`) on the server against
 * a failing case, a passing control, and unseen counterexamples under matched conditions.
 */
export async function executeLearningReplay(
  dir: string,
  id: string,
  input: {
    cases?: readonly LearningReplayCase[];
    evaluator?: (content: string, testCase: LearningReplayCase) => Promise<{ passed: boolean; detail?: string }> | { passed: boolean; detail?: string };
    changedTests?: boolean;
    weakenedChecks?: boolean;
    inconclusive?: boolean;
    notes?: string;
  },
  now = Date.now(),
): Promise<{ ok: true; proposal: LearningProposal } | { ok: false; status: number; error: string }> {
  const all = listLearningProposals(dir);
  const idx = all.findIndex((p) => p.id === id);
  if (idx === -1) return { ok: false, status: 404, error: "No such learning proposal" };
  const prev = all[idx]!;
  const cases = input.cases ?? [];
  const hasFailing = cases.some((c) => c.kind === "failing-case");
  const hasControl = cases.some((c) => c.kind === "passing-control");
  const hasUnseen = cases.some((c) => c.kind === "unseen-example");
  if (!hasFailing || !hasControl || !hasUnseen) {
    return {
      ok: false,
      status: 400,
      error: "Server replay requires at least one failing-case, one passing-control, and one unseen-example.",
    };
  }

  const evalFn = input.evaluator ?? ((content: string, tc: LearningReplayCase) => evaluateContentAgainstCase(content, tc));
  const startedAll = Date.now();
  const caseResults: LearningReplayCaseOutcome[] = [];
  for (const tc of cases) {
    const t0 = Date.now();
    const baseRes = await evalFn(prev.previousContent, tc);
    const candRes = await evalFn(prev.proposedContent, tc);
    caseResults.push({
      id: tc.id,
      kind: tc.kind,
      baselinePassed: baseRes.passed,
      candidatePassed: candRes.passed,
      durationMs: Math.max(0, Date.now() - t0),
      detail: candRes.passed
        ? (baseRes.passed ? "Preserved passing behavior." : "Fixed failing case.")
        : (candRes.detail || "Candidate failed case."),
    });
  }
  const costMs = Math.max(0, Date.now() - startedAll);

  const failingCases = caseResults.filter((c) => c.kind === "failing-case");
  const controlCases = caseResults.filter((c) => c.kind === "passing-control");
  const unseenCases = caseResults.filter((c) => c.kind === "unseen-example");

  const knownFailureFixed = failingCases.every((c) => !c.baselinePassed && c.candidatePassed);
  const passingControlPassed = controlCases.every((c) => c.candidatePassed);
  const unseenCounterexamplePassed = unseenCases.every((c) => c.candidatePassed);
  const basePassCount = caseResults.filter((c) => c.baselinePassed).length;
  const candPassCount = caseResults.filter((c) => c.candidatePassed).length;
  const qualityDelta = candPassCount - basePassCount;

  const out = replayLearningProposal(
    dir,
    id,
    {
      knownFailureFixed,
      passingControlPassed,
      unseenCounterexamplePassed,
      qualityDelta,
      testsPassed: knownFailureFixed && passingControlPassed && unseenCounterexamplePassed,
      changedTests: input.changedTests === true,
      weakenedChecks: input.weakenedChecks === true,
      inconclusive: input.inconclusive === true,
      notes: input.notes ?? `Server replay executed ${caseResults.length} cases in ${costMs}ms (baseline ${basePassCount}/${caseResults.length} -> candidate ${candPassCount}/${caseResults.length}).`,
    },
    now,
  );
  if (!out.ok) return out;
  const refreshed = listLearningProposals(dir);
  const rIdx = refreshed.findIndex((p) => p.id === id);
  if (rIdx >= 0 && refreshed[rIdx]!.replay) {
    refreshed[rIdx]!.replay = {
      ...refreshed[rIdx]!.replay!,
      serverExecuted: true,
      costMs,
      caseResults,
    };
    saveProposals(dir, refreshed);
    return { ok: true, proposal: refreshed[rIdx]! };
  }
  return out;
}

export function approveLearningProposal(
  dir: string,
  id: string,
  input?: { approvedBy?: string; scope?: LearningScope; ownerApprovedScopeWidening?: boolean },
  now = Date.now(),
): { ok: true; proposal: LearningProposal } | { ok: false; status: number; error: string } {
  const all = listLearningProposals(dir);
  const idx = all.findIndex((p) => p.id === id);
  if (idx === -1) return { ok: false, status: 404, error: "No such learning proposal" };
  const prev = all[idx]!;
  if (!prev.replay || !prev.decision) {
    return { ok: false, status: 409, error: "Replay known failure, passing control, and unseen counterexample before approving." };
  }
  const gate = canAdoptImprovement(prev.decision, {
    testsPassed: prev.replay.testsPassed,
    changedTests: prev.replay.changedTests,
    broaderPermissions: prev.replay.broaderPermissions,
    weakenedChecks: prev.replay.weakenedChecks,
    replay: prev.replay,
  });
  if (!gate.ok) {
    return { ok: false, status: 409, error: gate.reason };
  }

  const nextScope = input?.scope && SCOPES.has(input.scope) ? input.scope : prev.scope;
  const widening = SCOPE_RANK[nextScope] > SCOPE_RANK[prev.scope];
  if (widening && input?.ownerApprovedScopeWidening !== true) {
    return {
      ok: false,
      status: 409,
      error: `Widening scope from ${prev.scope} to ${nextScope} requires explicit owner approval (ownerApprovedScopeWidening=true).`,
    };
  }
  const updated: LearningProposal = {
    ...prev,
    scope: nextScope,
    activeContent: prev.proposedContent,
    status: "approved",
    approvedAt: now,
    approvedBy: input?.approvedBy?.trim().slice(0, 80) || "Owner",
    updatedAt: now,
  };
  const next = [...all];
  next[idx] = updated;
  saveProposals(dir, next);
  return { ok: true, proposal: updated };
}

/** Resolves the active version of a skill, retrieval rule, or worker briefing for the next job (survives restarts & undo). */
export function resolveActiveLearningContent(
  dir: string,
  kind: LearningTargetKind,
  targetKey: string,
  fallbackContent: string,
): { content: string; versionSource: "approved" | "reverted-prior" | "default"; proposalId?: string } {
  const matching = listLearningProposals(dir)
    .filter((p) => p.kind === kind && p.targetKey === targetKey)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const latestApproved = matching.find((p) => p.status === "approved");
  if (latestApproved) {
    return { content: latestApproved.activeContent, versionSource: "approved", proposalId: latestApproved.id };
  }
  const latestReverted = matching.find((p) => p.status === "reverted");
  if (latestReverted) {
    return { content: latestReverted.previousContent || fallbackContent, versionSource: "reverted-prior", proposalId: latestReverted.id };
  }
  return { content: fallbackContent, versionSource: "default" };
}

export function undoLearningProposal(
  dir: string,
  id: string,
  reason = "Undone by owner; restored prior known-good version.",
  now = Date.now(),
): { ok: true; proposal: LearningProposal } | { ok: false; status: number; error: string } {
  const all = listLearningProposals(dir);
  const idx = all.findIndex((p) => p.id === id);
  if (idx === -1) return { ok: false, status: 404, error: "No such learning proposal" };
  const prev = all[idx]!;
  const updated: LearningProposal = {
    ...prev,
    activeContent: prev.previousContent,
    status: "reverted",
    revertedAt: now,
    revertReason: reason.trim().slice(0, 400) || "Restored prior known-good version.",
    updatedAt: now,
  };
  const next = [...all];
  next[idx] = updated;
  saveProposals(dir, next);
  return { ok: true, proposal: updated };
}

/** Reverses any approved learning proposals linked to a relapsing regression case. */
export function revertProposalsForRegression(
  dir: string,
  regressionId: string,
  reason: string,
  now = Date.now(),
): LearningProposal[] {
  const all = listLearningProposals(dir);
  const reverted: LearningProposal[] = [];
  let changed = false;
  const next = all.map((p) => {
    if (p.regressionId === regressionId && p.status === "approved") {
      changed = true;
      const updated: LearningProposal = {
        ...p,
        activeContent: p.previousContent,
        status: "reverted",
        revertedAt: now,
        revertReason: reason.slice(0, 400),
        updatedAt: now,
      };
      reverted.push(updated);
      return updated;
    }
    return p;
  });
  if (changed) saveProposals(dir, next);
  return reverted;
}
