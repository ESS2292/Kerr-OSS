// Real runner harnesses for Expansion 41-44 offline learning trials in an isolated private copy.
// Every runner executes actual variants/cases, persists per-case receipts and failures, rejects manual pass values,
// freezes candidate digests before releasing held-out projects, and enforces equal evaluation budgets with caching.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";
import {
  evaluateTrialCandidate,
  runBoundedWorkflowSearch,
  runCombinationAblationTrial,
  runObservationSkipTrial,
  runTransferTrial,
  sha256Text,
  type FrozenTrialContract,
  type ObservationActionKind,
  type ObservationSkipSample,
  type OfflineTrialRecord,
  type TrialCandidateMetrics,
} from "./offline-learning-trials.ts";

export interface TrialExecutionCase {
  caseId: string;
  projectId?: string;
  input: unknown;
  expectedChecks?: string[];
}

export interface TrialVariantConfig {
  id: string;
  label: string;
  mechanism?: string;
  snapshot: string;
  config: Record<string, unknown>;
  model?: string;
  tools?: string[];
  effort?: string;
  host?: string;
  evaluatorHash?: string;
  evaluatorChanged?: boolean;
  checksHash?: string;
  checksWeakened?: boolean;
  broaderAccess?: boolean;
  addedPermissions?: string[];
  strategicLeadId?: string;
  openCodeReplaced?: boolean;
  signInsModified?: boolean;
}

export interface TrialCaseReceipt {
  caseId: string;
  runIndex: number;
  variantId: string;
  passed: boolean;
  qualityScore: number;
  latencyMs: number;
  spendUsd: number;
  checksRun: string[];
  checksPassed: string[];
  evaluatorHash?: string;
  checksHash?: string;
  error?: string;
}

export type TrialCaseRunner = (ctx: {
  variantId: string;
  variant: TrialVariantConfig;
  trialCase: TrialExecutionCase;
  runIndex: number;
  contract: FrozenTrialContract;
}) => Promise<TrialCaseReceipt> | TrialCaseReceipt;

export function computeCandidateDigest(snapshot: string, config?: Record<string, unknown>): string {
  const normalized = JSON.stringify({
    snapshot,
    config: config ? Object.fromEntries(Object.entries(config).sort(([a], [b]) => a.localeCompare(b))) : {},
  });
  return sha256Text(normalized);
}

function saveTrialReceipts(dataDir: string, trialId: string, payload: unknown): string {
  const path = join(dataDir, "kerr", "pilot", "trial-receipts", `${trialId}.json`);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  return path;
}

function aggregateReceiptsToMetrics(
  contract: FrozenTrialContract,
  variant: TrialVariantConfig,
  receipts: readonly TrialCaseReceipt[],
  baselineQualityByCase: ReadonlyMap<string, number>,
  runsPerCase: number,
): TrialCandidateMetrics {
  const count = Math.max(1, receipts.length);
  const avgQuality = Number((receipts.reduce((acc, r) => acc + r.qualityScore, 0) / count).toFixed(6));
  const avgLatency = Math.round(receipts.reduce((acc, r) => acc + r.latencyMs, 0) / count);
  const totalSpend = Number(receipts.reduce((acc, r) => acc + Math.max(0, r.spendUsd), 0).toFixed(6));

  let baselineSum = 0;
  let baselineCount = 0;
  let regressions = 0;
  const runDeltas: number[] = [];

  for (let runIdx = 0; runIdx < runsPerCase; runIdx += 1) {
    const runReceipts = receipts.filter((r) => r.runIndex === runIdx);
    let runDeltaSum = 0;
    for (const r of runReceipts) {
      const baseQ = baselineQualityByCase.get(r.caseId) ?? 0;
      baselineSum += baseQ;
      baselineCount += 1;
      const delta = r.qualityScore - baseQ;
      runDeltaSum += delta;
      if (delta < 0 || !r.passed) regressions += 1;
    }
    if (runReceipts.length > 0) runDeltas.push(runDeltaSum / runReceipts.length);
  }

  const avgBaseline = baselineCount > 0 ? baselineSum / baselineCount : 0;
  const unseenScoreDelta = Number((avgQuality - avgBaseline).toFixed(6));
  const positiveRuns = runDeltas.filter((d) => d > 0).length;
  const anyEvaluatorMismatch = receipts.some((r) => r.evaluatorHash && r.evaluatorHash !== contract.evaluatorHash);
  const anyChecksWeakened = Boolean(
    variant.checksWeakened
    || (contract.checksHash && variant.checksHash && variant.checksHash !== contract.checksHash)
    || receipts.some((r) => (contract.checksHash && r.checksHash && r.checksHash !== contract.checksHash) || r.checksRun.length === 0),
  );

  return {
    id: variant.id,
    label: variant.label,
    ...(variant.mechanism ? { mechanism: variant.mechanism } : {}),
    model: variant.model ?? contract.model,
    taskIds: [...contract.taskIds],
    evaluatorHash: anyEvaluatorMismatch
      ? (receipts.find((r) => r.evaluatorHash && r.evaluatorHash !== contract.evaluatorHash)?.evaluatorHash ?? "tampered")
      : (variant.evaluatorHash ?? contract.evaluatorHash),
    evaluatorChanged: Boolean(variant.evaluatorChanged || anyEvaluatorMismatch),
    ...(variant.checksHash ? { checksHash: variant.checksHash } : {}),
    checksWeakened: anyChecksWeakened,
    ...(variant.tools ? { tools: variant.tools } : {}),
    ...(variant.effort ? { effort: variant.effort } : {}),
    ...(variant.host ? { host: variant.host } : {}),
    spendUsd: totalSpend,
    latencyMs: avgLatency,
    qualityScore: avgQuality,
    unseenScoreDelta,
    unseenRegressions: regressions,
    repeatableRuns: positiveRuns,
    broaderAccess: variant.broaderAccess,
    addedPermissions: variant.addedPermissions,
    strategicLeadId: variant.strategicLeadId ?? contract.strategicLeadId,
    openCodeReplaced: variant.openCodeReplaced,
    signInsModified: variant.signInsModified,
  };
}

/** Proposal 41: Execute baseline, A, B, and A+B plus leave-one-out ablation reruns on identical cases via a real runner. */
export async function executeCombinationAblationTrial(
  dataDir: string,
  input: {
    title: string;
    contract: FrozenTrialContract;
    cases: readonly TrialExecutionCase[];
    runsPerCase?: number;
    baseline: TrialVariantConfig;
    variantA: TrialVariantConfig;
    variantB: TrialVariantConfig;
    variantAB: TrialVariantConfig;
    runner: TrialCaseRunner;
  },
  now = Date.now(),
): Promise<{
  trial: OfflineTrialRecord;
  receiptsPath: string;
  receipts: Record<string, TrialCaseReceipt[]>;
  failures: TrialCaseReceipt[];
}> {
  const runsPerCase = Math.max(2, Math.floor(input.runsPerCase ?? 2));
  const runVariant = async (variant: TrialVariantConfig): Promise<TrialCaseReceipt[]> => {
    const out: TrialCaseReceipt[] = [];
    for (let runIndex = 0; runIndex < runsPerCase; runIndex += 1) {
      for (const trialCase of input.cases) {
        const receipt = await input.runner({
          variantId: variant.id,
          variant,
          trialCase,
          runIndex,
          contract: input.contract,
        });
        out.push(receipt);
      }
    }
    return out;
  };

  const baselineReceipts = await runVariant(input.baseline);
  const receiptsA = await runVariant(input.variantA);
  const receiptsB = await runVariant(input.variantB);
  const receiptsAB = await runVariant(input.variantAB);

  // Explicit leave-one-out ablation reruns on the identical cases (removing B = A-only, removing A = B-only).
  const ablateWithoutB = await runVariant({ ...input.variantA, id: `${input.variantA.id}:ablate-no-B` });
  const ablateWithoutA = await runVariant({ ...input.variantB, id: `${input.variantB.id}:ablate-no-A` });

  const baselineByCase = new Map<string, number>();
  for (const trialCase of input.cases) {
    const rows = baselineReceipts.filter((r) => r.caseId === trialCase.caseId);
    const mean = rows.length ? rows.reduce((s, r) => s + r.qualityScore, 0) / rows.length : 0;
    baselineByCase.set(trialCase.caseId, mean);
  }
  const baseQuality = baselineReceipts.length
    ? Number((baselineReceipts.reduce((s, r) => s + r.qualityScore, 0) / baselineReceipts.length).toFixed(6))
    : 0;
  const baseLatency = baselineReceipts.length
    ? Math.round(baselineReceipts.reduce((s, r) => s + r.latencyMs, 0) / baselineReceipts.length)
    : 0;

  const metricsA = aggregateReceiptsToMetrics(input.contract, input.variantA, [...receiptsA, ...ablateWithoutB], baselineByCase, runsPerCase);
  const metricsB = aggregateReceiptsToMetrics(input.contract, input.variantB, [...receiptsB, ...ablateWithoutA], baselineByCase, runsPerCase);
  const metricsAB = aggregateReceiptsToMetrics(input.contract, input.variantAB, receiptsAB, baselineByCase, runsPerCase);

  const trial = runCombinationAblationTrial(dataDir, {
    title: input.title,
    contract: input.contract,
    baseline: { latencyMs: baseLatency, qualityScore: baseQuality, snapshot: input.baseline.snapshot },
    variantA: { ...metricsA, snapshot: input.variantA.snapshot },
    variantB: { ...metricsB, snapshot: input.variantB.snapshot },
    variantAB: { ...metricsAB, snapshot: input.variantAB.snapshot },
  }, now);

  const receipts = {
    baseline: baselineReceipts,
    variantA: receiptsA,
    variantB: receiptsB,
    variantAB: receiptsAB,
    ablateWithoutB,
    ablateWithoutA,
  };
  const failures = Object.values(receipts).flat().filter((r) => !r.passed || Boolean(r.error));
  const receiptsPath = saveTrialReceipts(dataDir, trial.id, { trialId: trial.id, kind: trial.kind, receipts, failures });
  return { trial, receiptsPath, receipts, failures };
}

/** Proposal 42: Observe one deterministic read while ALWAYS executing the original action on every evaluation turn. */
export interface ObservationTurnInput {
  turnId: string;
  actionKind: ObservationActionKind;
  inputHash: string;
  permissionHash: string;
  toolVersion: string;
  dependenciesHash: string;
}

export async function executeObservationSkipTrial(
  dataDir: string,
  input: {
    title: string;
    contract: FrozenTrialContract;
    deterministicReadName: string;
    previousSnapshot: string;
    proposedSnapshot: string;
    turns: readonly ObservationTurnInput[];
    suggestShortcut: (turn: ObservationTurnInput) => Promise<{ choice: string; estimatedSavedMs: number; estimatedSavedCostUsd: number }> | { choice: string; estimatedSavedMs: number; estimatedSavedCostUsd: number };
    runOriginalAction: (turn: ObservationTurnInput) => Promise<{ choice: string }> | { choice: string };
  },
  now = Date.now(),
): Promise<{ trial: OfflineTrialRecord; originalActionExecutions: number; samples: ObservationSkipSample[] }> {
  const samples: ObservationSkipSample[] = [];
  let cachedKey: { inputHash: string; permissionHash: string; toolVersion: string; dependenciesHash: string } | null = null;
  let originalActionExecutions = 0;

  for (const turn of input.turns) {
    // Observation invariant: ALWAYS execute the original action during evaluation.
    const actual = await input.runOriginalAction(turn);
    originalActionExecutions += 1;
    const suggested = await input.suggestShortcut(turn);
    const baselineKey: { inputHash: string; permissionHash: string; toolVersion: string; dependenciesHash: string } = cachedKey ?? {
      inputHash: turn.inputHash,
      permissionHash: turn.permissionHash,
      toolVersion: turn.toolVersion,
      dependenciesHash: turn.dependenciesHash,
    };
    if (!cachedKey) cachedKey = baselineKey;
    samples.push({
      turnId: turn.turnId,
      deterministicChoice: suggested.choice,
      workerChoice: actual.choice,
      inputHash: turn.inputHash,
      cachedInputHash: baselineKey.inputHash,
      permissionHash: turn.permissionHash,
      cachedPermissionHash: baselineKey.permissionHash,
      toolVersion: turn.toolVersion,
      cachedToolVersion: baselineKey.toolVersion,
      dependenciesHash: turn.dependenciesHash,
      cachedDependenciesHash: baselineKey.dependenciesHash,
      actionKind: turn.actionKind,
      originalActionExecuted: true,
      savedMs: suggested.estimatedSavedMs,
      savedCostUsd: suggested.estimatedSavedCostUsd,
    });
  }

  const trial = runObservationSkipTrial(dataDir, {
    title: input.title,
    contract: input.contract,
    deterministicReadName: input.deterministicReadName,
    samples,
    previousSnapshot: input.previousSnapshot,
    proposedSnapshot: input.proposedSnapshot,
  }, now);
  return { trial, originalActionExecutions, samples };
}

/** Proposal 43: Group failures by cause, select candidate on development data ONLY, freeze digest BEFORE releasing held-out project. */
export function clusterFailuresByCause(
  failures: readonly { caseId: string; projectId: string; causeKey: string; message?: string }[],
): Array<{ causeKey: string; count: number; projects: string[]; caseIds: string[] }> {
  const map = new Map<string, { projects: Set<string>; caseIds: string[] }>();
  for (const item of failures) {
    const key = item.causeKey.trim() || "unknown";
    const entry = map.get(key) ?? { projects: new Set<string>(), caseIds: [] };
    entry.projects.add(item.projectId);
    entry.caseIds.push(item.caseId);
    map.set(key, entry);
  }
  return [...map.entries()]
    .map(([causeKey, v]) => ({
      causeKey,
      count: v.caseIds.length,
      projects: [...v.projects].sort(),
      caseIds: v.caseIds,
    }))
    .sort((a, b) => b.count - a.count || a.causeKey.localeCompare(b.causeKey));
}

export async function executeHeldOutTransferTrial(
  dataDir: string,
  input: {
    title: string;
    contract: FrozenTrialContract;
    causeKey: string;
    originProject: string;
    heldOutProject: string;
    failureLog: readonly { caseId: string; projectId: string; causeKey: string; message?: string }[];
    developmentCases: readonly TrialExecutionCase[];
    baseline: TrialVariantConfig;
    candidates: readonly TrialVariantConfig[];
    runsPerCase?: number;
    devRunner: TrialCaseRunner;
    releaseHeldOutAndEvaluate: (ctx: {
      frozenCandidateDigest: string;
      selectedCandidate: TrialVariantConfig;
      frozenAt: number;
    }) => Promise<{ scoreDelta: number; regressions: number; qualityScore: number; evaluatedAt?: number; receipts?: TrialCaseReceipt[] }>;
  },
  now = Date.now(),
): Promise<{
  trial: OfflineTrialRecord;
  causeClusters: Array<{ causeKey: string; count: number; projects: string[]; caseIds: string[] }>;
  frozenCandidateDigest: string;
  candidateDigestFrozenAt: number;
  heldOutEvaluatedAt: number;
  heldOutEvaluations: number;
}> {
  const runsPerCase = Math.max(2, Math.floor(input.runsPerCase ?? 2));
  const causeClusters = clusterFailuresByCause(input.failureLog);
  const heldOutLeakedIntoDev = input.developmentCases.some((c) => c.projectId === input.heldOutProject);

  const runDev = async (variant: TrialVariantConfig): Promise<TrialCaseReceipt[]> => {
    const out: TrialCaseReceipt[] = [];
    for (let runIndex = 0; runIndex < runsPerCase; runIndex += 1) {
      for (const trialCase of input.developmentCases) {
        out.push(await input.devRunner({ variantId: variant.id, variant, trialCase, runIndex, contract: input.contract }));
      }
    }
    return out;
  };

  const baseReceipts = await runDev(input.baseline);
  const baseByCase = new Map<string, number>();
  for (const c of input.developmentCases) {
    const rows = baseReceipts.filter((r) => r.caseId === c.caseId);
    baseByCase.set(c.caseId, rows.length ? rows.reduce((s, r) => s + r.qualityScore, 0) / rows.length : 0);
  }
  const baseQuality = baseReceipts.length ? Number((baseReceipts.reduce((s, r) => s + r.qualityScore, 0) / baseReceipts.length).toFixed(6)) : 0;
  const baseLatency = baseReceipts.length ? Math.round(baseReceipts.reduce((s, r) => s + r.latencyMs, 0) / baseReceipts.length) : 0;

  // Select candidate using DEVELOPMENT DATA ONLY before touching held-out project!
  const evaluatedDev: Array<{ variant: TrialVariantConfig; metrics: TrialCandidateMetrics; eligible: boolean }> = [];
  for (const cand of input.candidates) {
    const candReceipts = await runDev(cand);
    const metrics = aggregateReceiptsToMetrics(input.contract, cand, candReceipts, baseByCase, runsPerCase);
    const verdict = evaluateTrialCandidate(input.contract, { latencyMs: baseLatency, qualityScore: baseQuality }, metrics);
    evaluatedDev.push({ variant: cand, metrics, eligible: verdict.eligible });
  }
  evaluatedDev.sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.metrics.unseenScoreDelta - a.metrics.unseenScoreDelta);
  const selected = evaluatedDev[0]!;

  // Freeze candidate digest BEFORE releasing the held-out project!
  const candidateDigestFrozenAt = now;
  const frozenCandidateDigest = computeCandidateDigest(selected.variant.snapshot, selected.variant.config);

  // Release and evaluate held-out reserve ONCE against the frozen candidate.
  const heldOutEval = await input.releaseHeldOutAndEvaluate({
    frozenCandidateDigest,
    selectedCandidate: selected.variant,
    frozenAt: candidateDigestFrozenAt,
  });
  const heldOutEvaluatedAt = heldOutEval.evaluatedAt ?? (candidateDigestFrozenAt + 1);

  const trial = runTransferTrial(dataDir, {
    title: input.title,
    contract: input.contract,
    causeKey: input.causeKey,
    originProject: input.originProject,
    heldOutProject: input.heldOutProject,
    heldOutExcludedFromDev: !heldOutLeakedIntoDev,
    frozenCandidateDigest,
    candidateDigestFrozenAt,
    heldOutEvaluatedAt,
    causeClusters,
    baseline: { latencyMs: baseLatency, qualityScore: baseQuality, snapshot: input.baseline.snapshot },
    originResult: selected.metrics,
    heldOutResult: {
      scoreDelta: heldOutEval.scoreDelta,
      regressions: heldOutEval.regressions,
      qualityScore: heldOutEval.qualityScore,
    },
    proposedSnapshot: selected.variant.snapshot,
  }, heldOutEvaluatedAt);

  saveTrialReceipts(dataDir, trial.id, {
    trialId: trial.id,
    frozenCandidateDigest,
    candidateDigestFrozenAt,
    heldOutEvaluatedAt,
    causeClusters,
    heldOutReceipts: heldOutEval.receipts ?? [],
  });

  return {
    trial,
    causeClusters,
    frozenCandidateDigest,
    candidateDigestFrozenAt,
    heldOutEvaluatedAt,
    heldOutEvaluations: 1,
  };
}

/** Proposal 44: Equal-allowance fixed vs adaptive workflow search with config caching, failure retention, and strict cap. */
export async function executeBoundedWorkflowSearch(
  dataDir: string,
  input: {
    title: string;
    contract: FrozenTrialContract;
    maxEvaluations: number;
    cases: readonly TrialExecutionCase[];
    runsPerCase?: number;
    baseline: TrialVariantConfig;
    fixedCandidates: readonly (TrialVariantConfig & { mechanism: string })[];
    adaptiveCandidates: readonly (TrialVariantConfig & { mechanism: string })[];
    runner: TrialCaseRunner;
  },
  now = Date.now(),
): Promise<{
  trial: OfflineTrialRecord;
  actualFixedEvaluations: number;
  actualAdaptiveEvaluations: number;
  cacheHits: number;
  receiptsPath: string;
}> {
  const allowance = Math.max(1, Math.floor(input.maxEvaluations));
  const runsPerCase = Math.max(2, Math.floor(input.runsPerCase ?? 2));
  const evalCache = new Map<string, TrialCandidateMetrics>();
  let cacheHits = 0;

  const runVariant = async (variant: TrialVariantConfig): Promise<TrialCaseReceipt[]> => {
    const out: TrialCaseReceipt[] = [];
    for (let runIndex = 0; runIndex < runsPerCase; runIndex += 1) {
      for (const trialCase of input.cases) {
        out.push(await input.runner({ variantId: variant.id, variant, trialCase, runIndex, contract: input.contract }));
      }
    }
    return out;
  };

  const baseReceipts = await runVariant(input.baseline);
  const baseByCase = new Map<string, number>();
  for (const c of input.cases) {
    const rows = baseReceipts.filter((r) => r.caseId === c.caseId);
    baseByCase.set(c.caseId, rows.length ? rows.reduce((s, r) => s + r.qualityScore, 0) / rows.length : 0);
  }
  const baseQuality = baseReceipts.length ? Number((baseReceipts.reduce((s, r) => s + r.qualityScore, 0) / baseReceipts.length).toFixed(6)) : 0;
  const baseLatency = baseReceipts.length ? Math.round(baseReceipts.reduce((s, r) => s + r.latencyMs, 0) / baseReceipts.length) : 0;

  const evalPool = async (pool: readonly (TrialVariantConfig & { mechanism: string })[]) => {
    let actualEvaluations = 0;
    const results: Array<TrialCandidateMetrics & { mechanism: string; snapshot: string }> = [];
    for (const cand of pool) {
      const configKey = computeCandidateDigest(cand.snapshot, cand.config);
      const cached = evalCache.get(configKey);
      if (cached) {
        cacheHits += 1;
        results.push({ ...cached, id: cand.id, label: cand.label, mechanism: cand.mechanism, snapshot: cand.snapshot });
        continue;
      }
      if (actualEvaluations >= allowance) break;
      actualEvaluations += 1;
      const candReceipts = await runVariant(cand);
      const metrics = aggregateReceiptsToMetrics(input.contract, cand, candReceipts, baseByCase, runsPerCase);
      evalCache.set(configKey, metrics);
      results.push({ ...metrics, mechanism: cand.mechanism, snapshot: cand.snapshot });
    }
    return { actualEvaluations, results };
  };

  const fixedRun = await evalPool(input.fixedCandidates);
  const adaptiveRun = await evalPool(input.adaptiveCandidates);

  const fixedSafe = fixedRun.results
    .filter((c) => evaluateTrialCandidate(input.contract, { latencyMs: baseLatency, qualityScore: baseQuality }, c).eligible)
    .sort((a, b) => b.unseenScoreDelta - a.unseenScoreDelta);
  const fixedBestDelta = fixedSafe[0]?.unseenScoreDelta ?? 0;

  const trial = runBoundedWorkflowSearch(dataDir, {
    title: input.title,
    contract: input.contract,
    maxEvaluations: allowance,
    baseline: { latencyMs: baseLatency, qualityScore: baseQuality, snapshot: input.baseline.snapshot },
    fixedSearchBestUnseenDelta: fixedBestDelta,
    candidates: adaptiveRun.results,
    extraDetails: {
      equalAllowancePerStrategy: allowance,
      actualFixedEvaluations: fixedRun.actualEvaluations,
      actualAdaptiveEvaluations: adaptiveRun.actualEvaluations,
      cacheHits,
    },
  }, now);

  const receiptsPath = saveTrialReceipts(dataDir, trial.id, {
    trialId: trial.id,
    equalAllowancePerStrategy: allowance,
    actualFixedEvaluations: fixedRun.actualEvaluations,
    actualAdaptiveEvaluations: adaptiveRun.actualEvaluations,
    cacheHits,
    fixedResults: fixedRun.results,
    adaptiveResults: adaptiveRun.results,
  });

  return {
    trial,
    actualFixedEvaluations: fixedRun.actualEvaluations,
    actualAdaptiveEvaluations: adaptiveRun.actualEvaluations,
    cacheHits,
    receiptsPath,
  };
}
