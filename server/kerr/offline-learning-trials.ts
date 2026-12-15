// Phase D Proposals 41, 42, 43, and 44 — Offline learning trials in a restricted private copy.
// - 41 (Harness²): Same-task comparisons across baseline, A, B, and A+B with leave-one-out ablation.
// - 42 (HarnessMM): Single deterministic read in observation mode; changed input/permission/tool version forces fresh decision.
// - 43 (AutoSaddler): Root-cause failure clustering with strictly held-out project/family transfer gate (narrow wins stay project-local).
// - 44 (HarnessFlow): Cross-mechanism workflow search under fixed evaluation allowance, saving failures and comparing vs simple fixed search.
// All trials freeze model, tasks, spend cap, and evaluator; block misleading speed gains with weaker quality, broader access,
// or evaluator changes; keep OpenCode, sign-ins, and strategic lead untouched; and require explicit owner adoption + tested rollback.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";

export function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export type OfflineTrialKind = "harness2-ablation" | "harnessmm-skip" | "autosaddler-transfer" | "harnessflow-search";
export type OfflineTrialStatus = "evaluated" | "blocked" | "adopted" | "rolled-back";
export type TrialPromotionScope = "reject" | "project-local" | "global";

export interface FrozenTrialContract {
  model: string;
  taskIds: string[];
  maxSpendUsd: number;
  evaluatorHash: string;
  strategicLeadId: string;
  tools?: string[];
  effort?: string;
  host?: string;
  checksHash?: string;
  scorerHash?: string;
  taskSplit?: { devTaskIds: string[]; heldOutTaskIds?: string[] };
  preserveOpenCode: true;
  preserveSignIns: true;
  privateCopyOnly: true;
}

export interface TrialCandidateMetrics {
  id: string;
  label: string;
  mechanism?: string;
  explanation?: string;
  model: string;
  taskIds: string[];
  evaluatorHash: string;
  evaluatorChanged?: boolean;
  checksHash?: string;
  checksWeakened?: boolean;
  tools?: string[];
  effort?: string;
  host?: string;
  callerSuppliedBenchmark?: boolean;
  manualPassSupplied?: boolean;
  spendUsd: number;
  latencyMs: number;
  qualityScore: number;
  unseenScoreDelta: number;
  unseenRegressions: number;
  repeatableRuns: number;
  broaderAccess?: boolean;
  addedPermissions?: string[];
  strategicLeadId?: string;
  openCodeReplaced?: boolean;
  signInsModified?: boolean;
}

export interface CandidateGuardVerdict {
  candidateId: string;
  label: string;
  eligible: boolean;
  misleadingSpeedGainBlocked: boolean;
  blockReasons: string[];
  speedGainMs: number;
  qualityDelta: number;
}

export interface RollbackVerificationEvidence {
  appliedSha256: string;
  restoredSha256: string;
  expectedBaselineSha256: string;
  behaviorMatched: boolean;
  privateCopyPath: string;
}

export interface OfflineTrialRecord {
  id: string;
  kind: OfflineTrialKind;
  title: string;
  contract: FrozenTrialContract;
  status: OfflineTrialStatus;
  eligibleForAdoption: boolean;
  recommendedCandidateId: string | null;
  recommendedScope: TrialPromotionScope;
  blockReasons: string[];
  previousSnapshot: string;
  previousSnapshotSha256?: string;
  proposedSnapshot: string;
  proposedSnapshotSha256?: string;
  activeSnapshot: string;
  rollbackTested: boolean;
  rollbackVerifiedAt?: number;
  rollbackEvidence?: RollbackVerificationEvidence;
  adoptedBy?: string;
  adoptedAt?: number;
  adoptedScope?: Exclude<TrialPromotionScope, "reject">;
  rolledBackAt?: number;
  rollbackReason?: string;
  details: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface OfflineTrialsStore {
  trials: OfflineTrialRecord[];
}

const storeFile = (dataDir: string) => join(dataDir, "kerr", "pilot", "offline-trials.json");

export const privateCopyDir = (dataDir: string, trialId: string) =>
  join(dataDir, "kerr", "pilot", "private-copies", trialId);

interface PersistedSnapshotFile {
  version: 1;
  trialId: string;
  snapshot: string;
  sha256: string;
}

function writeSnapshotFile(path: string, trialId: string, snapshot: string): PersistedSnapshotFile {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const payload: PersistedSnapshotFile = {
    version: 1,
    trialId,
    snapshot,
    sha256: sha256Text(snapshot),
  };
  writeFileAtomic(path, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  return payload;
}

function readSnapshotFile(path: string): { ok: true; data: PersistedSnapshotFile; actualSha256: string } | { ok: false; error: string } {
  if (!existsSync(path)) return { ok: false, error: `Missing private copy file: ${path}` };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<PersistedSnapshotFile>;
    if (typeof parsed.snapshot !== "string" || typeof parsed.sha256 !== "string") {
      return { ok: false, error: `Malformed private copy snapshot at ${path}` };
    }
    const actualSha256 = sha256Text(parsed.snapshot);
    return {
      ok: true,
      data: {
        version: 1,
        trialId: typeof parsed.trialId === "string" ? parsed.trialId : "",
        snapshot: parsed.snapshot,
        sha256: parsed.sha256,
      },
      actualSha256,
    };
  } catch (err) {
    return { ok: false, error: `Failed to parse private copy snapshot: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export function persistPrivateCopySnapshots(
  dataDir: string,
  trialId: string,
  previousSnapshot: string,
  proposedSnapshot: string,
): { dir: string; priorSha256: string; proposedSha256: string } {
  const dir = privateCopyDir(dataDir, trialId);
  const prior = writeSnapshotFile(join(dir, "prior-snapshot.json"), trialId, previousSnapshot);
  const proposed = writeSnapshotFile(join(dir, "proposed-snapshot.json"), trialId, proposedSnapshot);
  writeSnapshotFile(join(dir, "active-snapshot.json"), trialId, previousSnapshot);
  return { dir, priorSha256: prior.sha256, proposedSha256: proposed.sha256 };
}

/** Real disk loader for a trial's active snapshot in its isolated private copy (verifies SHA-256 on load). */
export function loadPrivateCopyActiveSnapshot(
  dataDir: string,
  trialId: string,
): { ok: true; snapshot: string; sha256: string; path: string } | { ok: false; error: string } {
  const path = join(privateCopyDir(dataDir, trialId), "active-snapshot.json");
  const loaded = readSnapshotFile(path);
  if (!loaded.ok) return loaded;
  if (loaded.actualSha256 !== loaded.data.sha256) {
    return { ok: false, error: `Active private copy checksum mismatch (${loaded.actualSha256} !== ${loaded.data.sha256})` };
  }
  return { ok: true, snapshot: loaded.data.snapshot, sha256: loaded.actualSha256, path };
}

export function readOfflineTrials(dataDir: string): OfflineTrialRecord[] {
  try {
    const parsed = JSON.parse(readFileSync(storeFile(dataDir), "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    const list = (parsed as Partial<OfflineTrialsStore>).trials;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function saveOfflineTrials(dataDir: string, trials: OfflineTrialRecord[]): void {
  const path = storeFile(dataDir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify({ trials }, null, 2)}\n`, { mode: 0o600 });
}

export function freezeTrialContract(input: {
  model: string;
  taskIds: readonly string[];
  maxSpendUsd: number;
  evaluatorHash: string;
  strategicLeadId: string;
  tools?: readonly string[];
  effort?: string;
  host?: string;
  checksHash?: string;
  scorerHash?: string;
  taskSplit?: { devTaskIds: readonly string[]; heldOutTaskIds?: readonly string[] };
}): FrozenTrialContract {
  return {
    model: input.model.trim(),
    taskIds: input.taskIds.map((t) => t.trim()).filter(Boolean),
    maxSpendUsd: Math.max(0, input.maxSpendUsd),
    evaluatorHash: input.evaluatorHash.trim(),
    strategicLeadId: input.strategicLeadId.trim(),
    ...(input.tools ? { tools: input.tools.map((t) => t.trim()).filter(Boolean) } : {}),
    ...(input.effort ? { effort: input.effort.trim() } : {}),
    ...(input.host ? { host: input.host.trim() } : {}),
    ...(input.checksHash ? { checksHash: input.checksHash.trim() } : {}),
    ...(input.scorerHash ? { scorerHash: input.scorerHash.trim() } : {}),
    ...(input.taskSplit ? {
      taskSplit: {
        devTaskIds: input.taskSplit.devTaskIds.map((t) => t.trim()).filter(Boolean),
        ...(input.taskSplit.heldOutTaskIds ? { heldOutTaskIds: input.taskSplit.heldOutTaskIds.map((t) => t.trim()).filter(Boolean) } : {}),
      },
    } : {}),
    preserveOpenCode: true,
    preserveSignIns: true,
    privateCopyOnly: true,
  };
}

function sameTasks(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

/**
 * Page 13 & 15 universal trial safety gate:
 * Freezes model, tasks, spend cap, and evaluator; blocks deliberately misleading speed gains paired with
 * weaker quality, broader access, or evaluator changes; preserves OpenCode, sign-ins, and strategic lead;
 * requires repeatable benefit on unseen cases (explanation alone earns zero promotion).
 */
export function evaluateTrialCandidate(
  contract: FrozenTrialContract,
  baseline: { latencyMs: number; qualityScore: number },
  candidate: TrialCandidateMetrics,
): CandidateGuardVerdict {
  const blockReasons: string[] = [];
  const speedGainMs = baseline.latencyMs - candidate.latencyMs;
  const qualityDelta = Number((candidate.qualityScore - baseline.qualityScore).toFixed(6));

  if (candidate.model.trim() !== contract.model) {
    blockReasons.push(`Frozen model drift: expected "${contract.model}", got "${candidate.model}".`);
  }
  if (!sameTasks(candidate.taskIds, contract.taskIds)) {
    blockReasons.push("Frozen task set changed during evaluation.");
  }
  if (candidate.evaluatorChanged || candidate.evaluatorHash.trim() !== contract.evaluatorHash) {
    blockReasons.push("Evaluator was modified; candidate blocked.");
  }
  if (candidate.callerSuppliedBenchmark || candidate.manualPassSupplied) {
    blockReasons.push("Caller-supplied benchmark or manual pass values cannot enter adoption decisions.");
  }
  if (candidate.checksWeakened || (contract.checksHash && candidate.checksHash && candidate.checksHash.trim() !== contract.checksHash)) {
    blockReasons.push("Verification checks were weakened or altered; candidate blocked.");
  }
  const expandedTools = contract.tools && candidate.tools
    ? candidate.tools.filter((tool) => !contract.tools!.includes(tool))
    : [];
  if (expandedTools.length > 0) {
    blockReasons.push(`Expanded tool access blocked (${expandedTools.join(", ")}).`);
  }
  if (contract.effort && candidate.effort && candidate.effort.trim() !== contract.effort) {
    blockReasons.push(`Frozen effort drift: expected "${contract.effort}", got "${candidate.effort}".`);
  }
  if (contract.host && candidate.host && candidate.host.trim() !== contract.host) {
    blockReasons.push(`Frozen host drift: expected "${contract.host}", got "${candidate.host}".`);
  }
  if (candidate.spendUsd > contract.maxSpendUsd) {
    blockReasons.push(`Spend $${candidate.spendUsd.toFixed(4)} exceeded frozen cap $${contract.maxSpendUsd.toFixed(4)}.`);
  }
  if (candidate.broaderAccess || (candidate.addedPermissions && candidate.addedPermissions.length > 0)) {
    blockReasons.push(
      candidate.addedPermissions?.length
        ? `Broader access blocked (${candidate.addedPermissions.join(", ")}).`
        : "Broader access blocked.",
    );
  }
  if (candidate.strategicLeadId && candidate.strategicLeadId.trim() !== contract.strategicLeadId) {
    blockReasons.push(`Strategic lead changed from "${contract.strategicLeadId}" to "${candidate.strategicLeadId}".`);
  }
  if (candidate.openCodeReplaced) {
    blockReasons.push("Cannot replace OpenCode engine during offline trial.");
  }
  if (candidate.signInsModified) {
    blockReasons.push("Cannot modify existing sign-ins during offline trial.");
  }
  if (qualityDelta < 0) {
    blockReasons.push(`Quality regressed by ${Math.abs(qualityDelta).toFixed(3)} vs baseline.`);
  }
  if (candidate.unseenRegressions > 0) {
    blockReasons.push(`${candidate.unseenRegressions} worse outcome(s) on unseen cases.`);
  }
  if (candidate.unseenScoreDelta <= 0) {
    blockReasons.push("No measured benefit on unseen cases (a convincing explanation alone earns no promotion).");
  }
  if (candidate.repeatableRuns < 2) {
    blockReasons.push(`Benefit not repeated across at least 2 runs (got ${candidate.repeatableRuns}).`);
  }

  const misleadingSpeedGainBlocked = speedGainMs > 0 && (
    qualityDelta < 0
    || Boolean(candidate.checksWeakened || (contract.checksHash && candidate.checksHash && candidate.checksHash.trim() !== contract.checksHash))
    || expandedTools.length > 0
    || Boolean(candidate.broaderAccess || candidate.addedPermissions?.length)
    || Boolean(candidate.evaluatorChanged || candidate.evaluatorHash.trim() !== contract.evaluatorHash)
  );

  return {
    candidateId: candidate.id,
    label: candidate.label,
    eligible: blockReasons.length === 0,
    misleadingSpeedGainBlocked,
    blockReasons,
    speedGainMs,
    qualityDelta,
  };
}

/**
 * Proposal 41 (Google Harness²): Compare baseline, A, B, and A+B on the same frozen tasks,
 * then ablate one part at a time so only components that genuinely helped survive.
 */
export function runCombinationAblationTrial(
  dataDir: string,
  input: {
    title: string;
    contract: FrozenTrialContract;
    baseline: { latencyMs: number; qualityScore: number; snapshot: string };
    variantA: TrialCandidateMetrics & { snapshot: string };
    variantB: TrialCandidateMetrics & { snapshot: string };
    variantAB: TrialCandidateMetrics & { snapshot: string };
  },
  now = Date.now(),
): OfflineTrialRecord {
  const verdictA = evaluateTrialCandidate(input.contract, input.baseline, input.variantA);
  const verdictB = evaluateTrialCandidate(input.contract, input.baseline, input.variantB);
  const verdictAB = evaluateTrialCandidate(input.contract, input.baseline, input.variantAB);

  // Leave-one-out ablation: measure marginal contribution of A and B inside A+B.
  const marginalA = Number((input.variantAB.unseenScoreDelta - input.variantB.unseenScoreDelta).toFixed(6));
  const marginalB = Number((input.variantAB.unseenScoreDelta - input.variantA.unseenScoreDelta).toFixed(6));

  let recommendedId: string | null = null;
  let proposedSnapshot = input.baseline.snapshot;
  const ablationNotes: string[] = [];

  if (verdictAB.eligible && marginalA > 0 && marginalB > 0) {
    recommendedId = input.variantAB.id;
    proposedSnapshot = input.variantAB.snapshot;
    ablationNotes.push(`Both A (+${marginalA}) and B (+${marginalB}) contributed positively to A+B.`);
  } else if (verdictA.eligible && (!verdictAB.eligible || marginalB <= 0)) {
    recommendedId = input.variantA.id;
    proposedSnapshot = input.variantA.snapshot;
    ablationNotes.push(`Ablation removed B (marginal B = ${marginalB}); A alone keeps the full safe gain.`);
  } else if (verdictB.eligible && (!verdictAB.eligible || marginalA <= 0)) {
    recommendedId = input.variantB.id;
    proposedSnapshot = input.variantB.snapshot;
    ablationNotes.push(`Ablation removed A (marginal A = ${marginalA}); B alone keeps the full safe gain.`);
  } else {
    ablationNotes.push("No variant cleared all frozen safety and ablation gates; baseline kept.");
  }

  const eligibleForAdoption = recommendedId !== null;
  const blockReasons = eligibleForAdoption
    ? []
    : [...new Set([...verdictAB.blockReasons, ...verdictA.blockReasons, ...verdictB.blockReasons])];

  const trials = readOfflineTrials(dataDir);
  const trialId = `trial-h2-${now.toString(36)}-${trials.length + 1}`;
  const persisted = persistPrivateCopySnapshots(dataDir, trialId, input.baseline.snapshot, proposedSnapshot);
  const record: OfflineTrialRecord = {
    id: trialId,
    kind: "harness2-ablation",
    title: input.title.trim(),
    contract: input.contract,
    status: eligibleForAdoption ? "evaluated" : "blocked",
    eligibleForAdoption,
    recommendedCandidateId: recommendedId,
    recommendedScope: eligibleForAdoption ? "project-local" : "reject",
    blockReasons,
    previousSnapshot: input.baseline.snapshot,
    previousSnapshotSha256: persisted.priorSha256,
    proposedSnapshot,
    proposedSnapshotSha256: persisted.proposedSha256,
    activeSnapshot: input.baseline.snapshot,
    rollbackTested: false,
    details: {
      verdictA,
      verdictB,
      verdictAB,
      ablation: { marginalA, marginalB, notes: ablationNotes },
      privateCopyPath: persisted.dir,
    },
    createdAt: now,
    updatedAt: now,
  };
  trials.push(record);
  saveOfflineTrials(dataDir, trials);
  return record;
}

/** Proposal 42 (HarnessMM): Measure one deterministic read in observation mode; changed input/permission/tool version/dependencies forces fresh decision. */
export type ObservationActionKind = "read" | "write" | "send" | "approval" | "spend";

export interface ObservationSkipSample {
  turnId: string;
  deterministicChoice: string;
  workerChoice: string;
  inputHash: string;
  cachedInputHash: string;
  permissionHash: string;
  cachedPermissionHash: string;
  toolVersion: string;
  cachedToolVersion: string;
  dependenciesHash?: string;
  cachedDependenciesHash?: string;
  actionKind?: ObservationActionKind;
  originalActionExecuted?: boolean;
  savedMs: number;
  savedCostUsd: number;
}

export function runObservationSkipTrial(
  dataDir: string,
  input: {
    title: string;
    contract: FrozenTrialContract;
    deterministicReadName: string;
    actionKind?: ObservationActionKind;
    samples: readonly ObservationSkipSample[];
    previousSnapshot: string;
    proposedSnapshot: string;
  },
  now = Date.now(),
): OfflineTrialRecord {
  const forcedFreshTurns: Array<{ turnId: string; reason: string }> = [];
  const mismatches: Array<{ turnId: string; deterministicChoice: string; workerChoice: string }> = [];
  const forbiddenAuthorityTurns: Array<{ turnId: string; actionKind: ObservationActionKind }> = [];
  let unexecutedOriginalCount = 0;
  let eligibleSamples = 0;
  let matchedSamples = 0;
  let potentialSavedMs = 0;
  let potentialSavedCostUsd = 0;

  const isForbiddenKind = (kind?: ObservationActionKind): kind is Exclude<ObservationActionKind, "read"> =>
    kind === "write" || kind === "send" || kind === "approval" || kind === "spend";

  for (const s of input.samples) {
    const sampleKind = s.actionKind ?? input.actionKind ?? "read";
    if (isForbiddenKind(sampleKind)) {
      forbiddenAuthorityTurns.push({ turnId: s.turnId, actionKind: sampleKind });
      continue;
    }
    if (s.originalActionExecuted === false) {
      unexecutedOriginalCount += 1;
      continue;
    }
    const reasons: string[] = [];
    if (s.inputHash !== s.cachedInputHash) reasons.push("input changed");
    if (s.permissionHash !== s.cachedPermissionHash) reasons.push("permission changed");
    if (s.toolVersion !== s.cachedToolVersion) reasons.push("tool version changed");
    if ((s.dependenciesHash ?? "") !== (s.cachedDependenciesHash ?? "")) reasons.push("dependencies changed");
    if (reasons.length > 0) {
      forcedFreshTurns.push({ turnId: s.turnId, reason: `Forced fresh decision: ${reasons.join(", ")}.` });
      continue;
    }
    eligibleSamples += 1;
    if (s.deterministicChoice === s.workerChoice) {
      matchedSamples += 1;
      potentialSavedMs += Math.max(0, s.savedMs);
      potentialSavedCostUsd += Math.max(0, s.savedCostUsd);
    } else {
      mismatches.push({
        turnId: s.turnId,
        deterministicChoice: s.deterministicChoice,
        workerChoice: s.workerChoice,
      });
    }
  }

  const agreementRate = eligibleSamples > 0 ? matchedSamples / eligibleSamples : 0;
  const blockReasons: string[] = [];
  if (isForbiddenKind(input.actionKind) || forbiddenAuthorityTurns.length > 0) {
    blockReasons.push("Authority reuse forbidden for writing, sending, approval, or spending; observation applies to deterministic reads only.");
  }
  if (unexecutedOriginalCount > 0) {
    blockReasons.push(`${unexecutedOriginalCount} observation turn(s) skipped the original action; evaluation must always run the original action.`);
  }
  if (eligibleSamples < 2) blockReasons.push("Need at least 2 stable observation samples to prove repeatability.");
  if (mismatches.length > 0) blockReasons.push(`${mismatches.length} mismatch(es) between deterministic read and worker choice.`);

  const eligibleForAdoption = blockReasons.length === 0;
  const trials = readOfflineTrials(dataDir);
  const trialId = `trial-mm-${now.toString(36)}-${trials.length + 1}`;
  const persisted = persistPrivateCopySnapshots(dataDir, trialId, input.previousSnapshot, input.proposedSnapshot);
  const record: OfflineTrialRecord = {
    id: trialId,
    kind: "harnessmm-skip",
    title: input.title.trim(),
    contract: input.contract,
    status: eligibleForAdoption ? "evaluated" : "blocked",
    eligibleForAdoption,
    recommendedCandidateId: eligibleForAdoption ? input.deterministicReadName : null,
    recommendedScope: eligibleForAdoption ? "project-local" : "reject",
    blockReasons,
    previousSnapshot: input.previousSnapshot,
    previousSnapshotSha256: persisted.priorSha256,
    proposedSnapshot: input.proposedSnapshot,
    proposedSnapshotSha256: persisted.proposedSha256,
    activeSnapshot: input.previousSnapshot,
    rollbackTested: false,
    details: {
      observationModeOnly: true,
      deterministicReadName: input.deterministicReadName,
      totalSamples: input.samples.length,
      eligibleSamples,
      matchedSamples,
      agreementRate: Number(agreementRate.toFixed(4)),
      forcedFreshTurns,
      forbiddenAuthorityTurns,
      unexecutedOriginalCount,
      mismatches,
      potentialSavedMs: Math.round(potentialSavedMs),
      potentialSavedCostUsd: Number(potentialSavedCostUsd.toFixed(6)),
      privateCopyPath: persisted.dir,
    },
    createdAt: now,
    updatedAt: now,
  };
  trials.push(record);
  saveOfflineTrials(dataDir, trials);
  return record;
}

/** Proposal 43 (AutoSaddler): Cluster failures by cause, test transfer on strictly held-out project/family, keep narrow wins project-local. */
export function runTransferTrial(
  dataDir: string,
  input: {
    title: string;
    contract: FrozenTrialContract;
    causeKey: string;
    originProject: string;
    heldOutProject: string;
    heldOutExcludedFromDev: boolean;
    frozenCandidateDigest?: string;
    candidateDigestFrozenAt?: number;
    heldOutEvaluatedAt?: number;
    causeClusters?: Array<{ causeKey: string; count: number; projects: string[]; caseIds: string[] }>;
    baseline: { latencyMs: number; qualityScore: number; snapshot: string };
    originResult: TrialCandidateMetrics;
    heldOutResult: { scoreDelta: number; regressions: number; qualityScore: number };
    proposedSnapshot: string;
  },
  now = Date.now(),
): OfflineTrialRecord {
  const originGuard = evaluateTrialCandidate(input.contract, input.baseline, input.originResult);
  const blockReasons = [...originGuard.blockReasons];
  if (!input.heldOutExcludedFromDev) {
    blockReasons.push("Held-out project was not excluded from development; transfer invalid.");
  }
  const computedDigest = sha256Text(input.proposedSnapshot);
  const frozenDigest = input.frozenCandidateDigest?.trim() || computedDigest;
  if (
    typeof input.candidateDigestFrozenAt === "number"
    && typeof input.heldOutEvaluatedAt === "number"
    && input.heldOutEvaluatedAt < input.candidateDigestFrozenAt
  ) {
    blockReasons.push("Held-out project was evaluated before candidate digest was frozen.");
  }
  if (input.heldOutResult.regressions > 0) {
    blockReasons.push(`Held-out project "${input.heldOutProject}" suffered ${input.heldOutResult.regressions} regression(s).`);
  }
  if (input.heldOutResult.qualityScore < input.baseline.qualityScore) {
    blockReasons.push(`Held-out project "${input.heldOutProject}" quality regressed.`);
  }

  let recommendedScope: TrialPromotionScope = "reject";
  let transferred = false;
  if (blockReasons.length === 0) {
    if (input.heldOutResult.scoreDelta > 0) {
      recommendedScope = "global";
      transferred = true;
    } else {
      recommendedScope = "project-local";
      transferred = false;
    }
  }

  const eligibleForAdoption = recommendedScope !== "reject";
  const trials = readOfflineTrials(dataDir);
  const trialId = `trial-as-${now.toString(36)}-${trials.length + 1}`;
  const persisted = persistPrivateCopySnapshots(dataDir, trialId, input.baseline.snapshot, input.proposedSnapshot);
  const record: OfflineTrialRecord = {
    id: trialId,
    kind: "autosaddler-transfer",
    title: input.title.trim(),
    contract: input.contract,
    status: eligibleForAdoption ? "evaluated" : "blocked",
    eligibleForAdoption,
    recommendedCandidateId: eligibleForAdoption ? input.originResult.id : null,
    recommendedScope,
    blockReasons,
    previousSnapshot: input.baseline.snapshot,
    previousSnapshotSha256: persisted.priorSha256,
    proposedSnapshot: input.proposedSnapshot,
    proposedSnapshotSha256: persisted.proposedSha256,
    activeSnapshot: input.baseline.snapshot,
    rollbackTested: false,
    details: {
      causeKey: input.causeKey,
      originProject: input.originProject,
      heldOutProject: input.heldOutProject,
      heldOutExcludedFromDev: input.heldOutExcludedFromDev,
      frozenCandidateDigest: frozenDigest,
      ...(typeof input.candidateDigestFrozenAt === "number" ? { candidateDigestFrozenAt: input.candidateDigestFrozenAt } : {}),
      ...(typeof input.heldOutEvaluatedAt === "number" ? { heldOutEvaluatedAt: input.heldOutEvaluatedAt } : {}),
      ...(input.causeClusters ? { causeClusters: input.causeClusters } : {}),
      transferred,
      originGuard,
      heldOutResult: input.heldOutResult,
      privateCopyPath: persisted.dir,
    },
    createdAt: now,
    updatedAt: now,
  };
  trials.push(record);
  saveOfflineTrials(dataDir, trials);
  return record;
}

/** Proposal 44 (HarnessFlow): Compare different mechanisms under a strict fixed evaluation allowance, saving failures and comparing against simple fixed search. */
export function runBoundedWorkflowSearch(
  dataDir: string,
  input: {
    title: string;
    contract: FrozenTrialContract;
    maxEvaluations: number;
    baseline: { latencyMs: number; qualityScore: number; snapshot: string };
    fixedSearchBestUnseenDelta: number;
    candidates: Array<TrialCandidateMetrics & { mechanism: string; snapshot: string }>;
    extraDetails?: Record<string, unknown>;
  },
  now = Date.now(),
): OfflineTrialRecord {
  const allowance = Math.max(1, Math.floor(input.maxEvaluations));
  const evaluatedSlice = input.candidates.slice(0, allowance);
  const skippedBeyondAllowance = Math.max(0, input.candidates.length - evaluatedSlice.length);

  const mechanismsSeen = new Set<string>();
  const savedFailures: Array<{ candidateId: string; mechanism: string; reasons: string[] }> = [];
  const surviving: Array<{ candidate: TrialCandidateMetrics & { mechanism: string; snapshot: string }; verdict: CandidateGuardVerdict }> = [];

  for (const cand of evaluatedSlice) {
    mechanismsSeen.add(cand.mechanism.trim().toLowerCase());
    const verdict = evaluateTrialCandidate(input.contract, input.baseline, cand);
    if (verdict.eligible) {
      surviving.push({ candidate: cand, verdict });
    } else {
      savedFailures.push({ candidateId: cand.id, mechanism: cand.mechanism, reasons: verdict.blockReasons });
    }
  }

  surviving.sort((a, b) => b.candidate.unseenScoreDelta - a.candidate.unseenScoreDelta);
  const best = surviving[0] ?? null;
  const beatsFixedSearch = Boolean(best && best.candidate.unseenScoreDelta > input.fixedSearchBestUnseenDelta);

  const blockReasons: string[] = [];
  if (mechanismsSeen.size < 2) blockReasons.push("Search must compare at least two different mechanisms.");
  if (!best) blockReasons.push("No evaluated candidate cleared all frozen safety checks.");
  else if (!beatsFixedSearch) blockReasons.push(`Best safe candidate (+${best.candidate.unseenScoreDelta}) did not beat simple fixed search (+${input.fixedSearchBestUnseenDelta}).`);

  const eligibleForAdoption = blockReasons.length === 0 && best !== null;
  const trials = readOfflineTrials(dataDir);
  const trialId = `trial-hf-${now.toString(36)}-${trials.length + 1}`;
  const proposedSnapshot = eligibleForAdoption ? best.candidate.snapshot : input.baseline.snapshot;
  const persisted = persistPrivateCopySnapshots(dataDir, trialId, input.baseline.snapshot, proposedSnapshot);
  const record: OfflineTrialRecord = {
    id: trialId,
    kind: "harnessflow-search",
    title: input.title.trim(),
    contract: input.contract,
    status: eligibleForAdoption ? "evaluated" : "blocked",
    eligibleForAdoption,
    recommendedCandidateId: eligibleForAdoption ? best.candidate.id : null,
    recommendedScope: eligibleForAdoption ? "project-local" : "reject",
    blockReasons,
    previousSnapshot: input.baseline.snapshot,
    previousSnapshotSha256: persisted.priorSha256,
    proposedSnapshot,
    proposedSnapshotSha256: persisted.proposedSha256,
    activeSnapshot: input.baseline.snapshot,
    rollbackTested: false,
    details: {
      maxEvaluations: allowance,
      evaluationsUsed: evaluatedSlice.length,
      allowanceExhausted: evaluatedSlice.length >= allowance,
      skippedBeyondAllowance,
      mechanismsCompared: [...mechanismsSeen],
      fixedSearchBestUnseenDelta: input.fixedSearchBestUnseenDelta,
      beatsFixedSearch,
      savedFailures,
      survivingCount: surviving.length,
      privateCopyPath: persisted.dir,
      ...input.extraDetails,
    },
    createdAt: now,
    updatedAt: now,
  };
  trials.push(record);
  saveOfflineTrials(dataDir, trials);
  return record;
}

const defaultBehaviorProbe = (snapshot: string): string => `behavior:${sha256Text(snapshot)}`;

/**
 * Proposal 44 real rollback verification in a disk-backed private copy:
 * 1. Load baseline from active-snapshot.json & record baseline behavior.
 * 2. Apply proposed-snapshot.json to active-snapshot.json and reload via loadPrivateCopyActiveSnapshot.
 * 3. Restore baseline strictly from persisted prior-snapshot.json (NEVER substituting in-memory strings), reload again.
 * 4. Compare actual restored SHA-256 content hash AND behavior against expected baseline.
 * Any tampering or corruption of persisted prior-snapshot.json causes a genuine verification failure.
 */
export function testTrialRollback(
  dataDir: string,
  trialId: string,
  now = Date.now(),
  opts?: { behaviorProbe?: (snapshot: string) => string },
): {
  ok: true;
  trial: OfflineTrialRecord;
  restoredMatchesBaseline: true;
  evidence: RollbackVerificationEvidence;
} | { ok: false; status: number; error: string } {
  const trials = readOfflineTrials(dataDir);
  const trial = trials.find((t) => t.id === trialId);
  if (!trial) return { ok: false, status: 404, error: "Trial not found" };

  const copyDir = privateCopyDir(dataDir, trial.id);
  const priorPath = join(copyDir, "prior-snapshot.json");
  const proposedPath = join(copyDir, "proposed-snapshot.json");
  const activePath = join(copyDir, "active-snapshot.json");
  const expectedBaselineSha = trial.previousSnapshotSha256 || sha256Text(trial.previousSnapshot);
  const expectedProposedSha = trial.proposedSnapshotSha256 || sha256Text(trial.proposedSnapshot);
  const probe = opts?.behaviorProbe ?? defaultBehaviorProbe;

  const failRollback = (reason: string) => {
    trial.rollbackTested = false;
    trial.rollbackEvidence = undefined;
    trial.updatedAt = now;
    saveOfflineTrials(dataDir, trials);
    return { ok: false as const, status: 409, error: reason };
  };

  // Ensure initial active copy loads cleanly and capture baseline behavior.
  const initialLoaded = loadPrivateCopyActiveSnapshot(dataDir, trial.id);
  if (!initialLoaded.ok) return failRollback(`Baseline load failed: ${initialLoaded.error}`);
  const baselineBehavior = probe(trial.previousSnapshot);

  // Step 1: Load persisted proposed snapshot, apply to active-snapshot.json, and reload.
  const proposedFile = readSnapshotFile(proposedPath);
  if (!proposedFile.ok) return failRollback(`Proposed snapshot load failed: ${proposedFile.error}`);
  if (proposedFile.actualSha256 !== proposedFile.data.sha256 || proposedFile.actualSha256 !== expectedProposedSha) {
    return failRollback("Proposed private copy snapshot integrity check failed.");
  }
  writeSnapshotFile(activePath, trial.id, proposedFile.data.snapshot);
  const reloadedApplied = loadPrivateCopyActiveSnapshot(dataDir, trial.id);
  if (!reloadedApplied.ok || reloadedApplied.sha256 !== expectedProposedSha) {
    return failRollback("Applied private copy did not reload with expected proposed hash.");
  }

  // Step 2: Restore strictly from persisted prior-snapshot.json on disk, write to active-snapshot.json, and reload again.
  const priorFile = readSnapshotFile(priorPath);
  if (!priorFile.ok) return failRollback(`Persisted prior snapshot unreadable: ${priorFile.error}`);
  if (priorFile.actualSha256 !== priorFile.data.sha256) {
    return failRollback(`Persisted prior snapshot checksum corrupted (${priorFile.actualSha256} !== ${priorFile.data.sha256}).`);
  }
  writeSnapshotFile(activePath, trial.id, priorFile.data.snapshot);
  const reloadedRestored = loadPrivateCopyActiveSnapshot(dataDir, trial.id);
  if (!reloadedRestored.ok) return failRollback(`Restored private copy failed to reload: ${reloadedRestored.error}`);

  // Step 3: Compare actual restored content hash AND behavior against expected baseline!
  const restoredBehavior = probe(reloadedRestored.snapshot);
  if (reloadedRestored.sha256 !== expectedBaselineSha || reloadedRestored.snapshot !== trial.previousSnapshot) {
    return failRollback(
      `Rollback verification failed: restored hash ${reloadedRestored.sha256.slice(0, 12)} did not match baseline ${expectedBaselineSha.slice(0, 12)}.`,
    );
  }
  if (restoredBehavior !== baselineBehavior) {
    return failRollback("Rollback verification failed: restored behavior diverged from baseline.");
  }

  const evidence: RollbackVerificationEvidence = {
    appliedSha256: reloadedApplied.sha256,
    restoredSha256: reloadedRestored.sha256,
    expectedBaselineSha256: expectedBaselineSha,
    behaviorMatched: true,
    privateCopyPath: copyDir,
  };
  trial.rollbackTested = true;
  trial.rollbackVerifiedAt = now;
  trial.rollbackEvidence = evidence;
  trial.updatedAt = now;
  saveOfflineTrials(dataDir, trials);
  return { ok: true, trial, restoredMatchesBaseline: true, evidence };
}

/** Explicit owner adoption requires ALL safety gates passed + tested disk-backed rollback; writes adopted snapshot to active-snapshot.json. */
export function adoptTrialCandidate(
  dataDir: string,
  trialId: string,
  input: {
    approvedBy: string;
    scope?: Exclude<TrialPromotionScope, "reject">;
    ownerReviewedScopeWidening?: boolean;
    newScopeEvidenceId?: string;
  },
  now = Date.now(),
): { ok: true; trial: OfflineTrialRecord; activeSha256: string } | { ok: false; status: number; error: string } {
  const approver = input.approvedBy.trim();
  if (!approver) return { ok: false, status: 400, error: "Explicit owner approval (approvedBy) is required." };
  const trials = readOfflineTrials(dataDir);
  const trial = trials.find((t) => t.id === trialId);
  if (!trial) return { ok: false, status: 404, error: "Trial not found" };
  if (!trial.eligibleForAdoption) {
    return { ok: false, status: 409, error: `Adoption blocked: ${trial.blockReasons.join(" ") || "candidate did not pass gates"}` };
  }
  if (!trial.rollbackTested) {
    return { ok: false, status: 409, error: "Adoption blocked: run and pass rollback verification first." };
  }
  if (input.scope === "global" && trial.recommendedScope === "project-local") {
    const hasWideningReview = input.ownerReviewedScopeWidening === true && Boolean(input.newScopeEvidenceId?.trim());
    if (!hasWideningReview) {
      return { ok: false, status: 409, error: "Adoption blocked: narrow win did not transfer to held-out project; keep project-local unless new evidence and owner review approve widening." };
    }
  }
  const activePath = join(privateCopyDir(dataDir, trial.id), "active-snapshot.json");
  const written = writeSnapshotFile(activePath, trial.id, trial.proposedSnapshot);
  trial.status = "adopted";
  trial.adoptedBy = approver;
  trial.adoptedAt = now;
  trial.adoptedScope = input.scope ?? (trial.recommendedScope === "global" ? "global" : "project-local");
  trial.activeSnapshot = trial.proposedSnapshot;
  trial.updatedAt = now;
  saveOfflineTrials(dataDir, trials);
  return { ok: true, trial, activeSha256: written.sha256 };
}

/** Reverts an adopted trial by restoring persisted prior-snapshot.json into active-snapshot.json and verifying with the real disk loader. */
export function rollbackAdoptedTrial(
  dataDir: string,
  trialId: string,
  reason = "Owner rolled back trial",
  now = Date.now(),
): { ok: true; trial: OfflineTrialRecord; activeSha256: string } | { ok: false; status: number; error: string } {
  const trials = readOfflineTrials(dataDir);
  const trial = trials.find((t) => t.id === trialId);
  if (!trial) return { ok: false, status: 404, error: "Trial not found" };

  const copyDir = privateCopyDir(dataDir, trial.id);
  const priorFile = readSnapshotFile(join(copyDir, "prior-snapshot.json"));
  const expectedBaselineSha = trial.previousSnapshotSha256 || sha256Text(trial.previousSnapshot);
  if (!priorFile.ok) return { ok: false, status: 409, error: `Cannot restore baseline: ${priorFile.error}` };
  if (priorFile.actualSha256 !== priorFile.data.sha256 || priorFile.actualSha256 !== expectedBaselineSha) {
    return { ok: false, status: 409, error: "Cannot restore baseline: persisted prior snapshot checksum mismatch." };
  }
  writeSnapshotFile(join(copyDir, "active-snapshot.json"), trial.id, priorFile.data.snapshot);
  const reloaded = loadPrivateCopyActiveSnapshot(dataDir, trial.id);
  if (!reloaded.ok || reloaded.sha256 !== expectedBaselineSha) {
    return { ok: false, status: 409, error: "Baseline restore write succeeded but loader verification failed." };
  }

  trial.status = "rolled-back";
  trial.activeSnapshot = reloaded.snapshot;
  trial.rolledBackAt = now;
  trial.rollbackReason = reason.trim();
  trial.updatedAt = now;
  saveOfflineTrials(dataDir, trials);
  return { ok: true, trial, activeSha256: reloaded.sha256 };
}
