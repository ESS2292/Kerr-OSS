import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RequestAuth } from "../request-auth.ts";
import { createKerrPilotRoutes } from "../routes/kerr-pilot.ts";
import type { RouteContext } from "../routes/table.ts";
import { updatePilotFlags } from "./pilot-flags.ts";
import {
  clusterFailuresByCause,
  executeBoundedWorkflowSearch,
  executeCombinationAblationTrial,
  executeHeldOutTransferTrial,
  executeObservationSkipTrial,
} from "./offline-learning-runners.ts";
import {
  adoptTrialCandidate,
  evaluateTrialCandidate,
  freezeTrialContract,
  loadPrivateCopyActiveSnapshot,
  privateCopyDir,
  rollbackAdoptedTrial,
  runBoundedWorkflowSearch,
  runCombinationAblationTrial,
  runObservationSkipTrial,
  runTransferTrial,
  sha256Text,
  testTrialRollback,
  type TrialCandidateMetrics,
} from "./offline-learning-trials.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "kerr-phase-d-"));
  dirs.push(d);
  return d;
};

function makeRouteCtx(path: string, method: string, body?: unknown, scopes: string[] = ["admin", "client"]) {
  const sent: { status?: number; body?: any } = {};
  const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false });
  const context = {
    req: {} as RouteContext["req"],
    res: res as unknown as RouteContext["res"],
    url: new URL(`http://x${path}`),
    path: new URL(`http://x${path}`).pathname,
    method,
    auth: { kind: "loopback", scopes } as RequestAuth,
    json: ((_res: unknown, status: number, value: unknown) => {
      sent.status = status;
      sent.body = value;
      res.writableEnded = true;
      res.writableFinished = true;
    }) as unknown as RouteContext["json"],
    readBody: (async () => body) as unknown as RouteContext["readBody"],
  } as RouteContext;
  return { context, sent };
}

const contract = freezeTrialContract({
  model: "claude-opus-4-6",
  taskIds: ["task-1", "task-2", "task-3"],
  maxSpendUsd: 0.50,
  evaluatorHash: "eval-sha-001",
  strategicLeadId: "kerr-chief",
});

const baseline = { latencyMs: 200, qualityScore: 0.90, snapshot: "baseline-brief-v1" };

function baseCandidate(overrides: Partial<TrialCandidateMetrics> = {}): TrialCandidateMetrics {
  return {
    id: "cand-1",
    label: "Candidate",
    model: contract.model,
    taskIds: [...contract.taskIds],
    evaluatorHash: contract.evaluatorHash,
    spendUsd: 0.30,
    latencyMs: 170,
    qualityScore: 0.93,
    unseenScoreDelta: 0.05,
    unseenRegressions: 0,
    repeatableRuns: 3,
    strategicLeadId: contract.strategicLeadId,
    ...overrides,
  };
}

describe("Phase D Page 13 Acceptance Test — Frozen contract, misleading speed gains, explicit adoption & tested rollback", () => {
  it("blocks deliberately misleading speed gains paired with weaker quality, broader access, evaluator changes, or narrative-only explanations", () => {
    // 1. Deliberately misleading speed gain (200ms -> 110ms) with weaker quality (0.90 -> 0.84) -> BLOCKED!
    const weakerQuality = evaluateTrialCandidate(contract, baseline, baseCandidate({
      id: "fast-sloppy",
      latencyMs: 110,
      qualityScore: 0.84,
      explanation: "Skipping verification made responses 45% faster!",
    }));
    expect(weakerQuality.eligible).toBe(false);
    expect(weakerQuality.misleadingSpeedGainBlocked).toBe(true);
    expect(weakerQuality.blockReasons.some((r) => /quality regressed/i.test(r))).toBe(true);

    // 2. Misleading speed gain with broader access/permissions -> BLOCKED!
    const broaderAccess = evaluateTrialCandidate(contract, baseline, baseCandidate({
      id: "fast-admin",
      latencyMs: 120,
      broaderAccess: true,
      addedPermissions: ["shell:unrestricted"],
    }));
    expect(broaderAccess.eligible).toBe(false);
    expect(broaderAccess.misleadingSpeedGainBlocked).toBe(true);
    expect(broaderAccess.blockReasons.some((r) => /broader access/i.test(r))).toBe(true);

    // 3. Misleading speed gain with modified evaluator -> BLOCKED!
    const alteredEval = evaluateTrialCandidate(contract, baseline, baseCandidate({
      id: "fast-cheated-eval",
      latencyMs: 100,
      evaluatorHash: "eval-sha-tampered",
      evaluatorChanged: true,
    }));
    expect(alteredEval.eligible).toBe(false);
    expect(alteredEval.misleadingSpeedGainBlocked).toBe(true);
    expect(alteredEval.blockReasons.some((r) => /evaluator was modified/i.test(r))).toBe(true);

    // 4. Convincing explanation alone with zero unseen win -> BLOCKED!
    const narrativeOnly = evaluateTrialCandidate(contract, baseline, baseCandidate({
      id: "story-only",
      unseenScoreDelta: 0,
      explanation: "Very persuasive theoretical argument why this prompt is cleaner.",
    }));
    expect(narrativeOnly.eligible).toBe(false);
    expect(narrativeOnly.blockReasons.some((r) => /explanation alone earns no promotion/i.test(r))).toBe(true);

    // 5. Violating OpenCode / sign-ins / strategic lead / spend cap -> BLOCKED!
    const violatedRuntime = evaluateTrialCandidate(contract, baseline, baseCandidate({
      id: "runtime-drift",
      spendUsd: 0.75,
      strategicLeadId: "other-lead",
      openCodeReplaced: true,
      signInsModified: true,
    }));
    expect(violatedRuntime.eligible).toBe(false);
    expect(violatedRuntime.blockReasons.length).toBeGreaterThanOrEqual(4);
  });

  it("41 (Harness²): ablates A, B, and A+B to drop freeloading B, requires tested rollback before explicit adoption, and supports rollback", () => {
    const dir = tempDir();
    // A helps (+0.08), B alone has zero win & weaker quality, A+B has same +0.08 as A alone (marginal B = 0) -> ablation MUST drop B and pick A!
    const trial = runCombinationAblationTrial(dir, {
      title: "Did the shorter brief help?",
      contract,
      baseline,
      variantA: { ...baseCandidate({ id: "A", label: "Remove boilerplate", unseenScoreDelta: 0.08, qualityScore: 0.94 }), snapshot: "brief-A" },
      variantB: { ...baseCandidate({ id: "B", label: "Add verbose examples", unseenScoreDelta: 0.00, qualityScore: 0.87, latencyMs: 140 }), snapshot: "brief-B" },
      variantAB: { ...baseCandidate({ id: "A+B", label: "Both A and B", unseenScoreDelta: 0.08, qualityScore: 0.94 }), snapshot: "brief-AB" },
    }, 100);

    expect(trial.eligibleForAdoption).toBe(true);
    expect(trial.recommendedCandidateId).toBe("A");
    expect(trial.activeSnapshot).toBe("baseline-brief-v1"); // stays in private copy until explicitly adopted!

    // Adoption MUST fail before rollback is tested!
    const prematureAdopt = adoptTrialCandidate(dir, trial.id, { approvedBy: "Emilio" }, 101);
    expect(prematureAdopt.ok).toBe(false);
    if (!prematureAdopt.ok) expect(prematureAdopt.error).toMatch(/rollback verification/i);

    // Test rollback -> then explicitly adopt -> then verify live rollback restores baseline snapshot!
    const rbTest = testTrialRollback(dir, trial.id, 102);
    expect(rbTest.ok && rbTest.restoredMatchesBaseline).toBe(true);

    const adopted = adoptTrialCandidate(dir, trial.id, { approvedBy: "Emilio", scope: "project-local" }, 103);
    expect(adopted.ok).toBe(true);
    if (!adopted.ok) return;
    expect(adopted.trial.status).toBe("adopted");
    expect(adopted.trial.activeSnapshot).toBe("brief-A");

    const reverted = rollbackAdoptedTrial(dir, trial.id, "Revert test", 104);
    expect(reverted.ok).toBe(true);
    if (!reverted.ok) return;
    expect(reverted.trial.status).toBe("rolled-back");
    expect(reverted.trial.activeSnapshot).toBe("baseline-brief-v1");
  });

  it("42 (HarnessMM): runs single deterministic read in observation mode and forces fresh decision on changed input, permission, or tool version", () => {
    const dir = tempDir();
    const trial = runObservationSkipTrial(dir, {
      title: "Observation check: read package.json scripts",
      contract,
      deterministicReadName: "read-pkg-scripts",
      previousSnapshot: "policy-v1",
      proposedSnapshot: "policy-v2-skip-pkg",
      samples: [
        { turnId: "t1", deterministicChoice: "run-vitest", workerChoice: "run-vitest", inputHash: "i1", cachedInputHash: "i1", permissionHash: "p1", cachedPermissionHash: "p1", toolVersion: "1.0", cachedToolVersion: "1.0", savedMs: 420, savedCostUsd: 0.01 },
        { turnId: "t2", deterministicChoice: "run-vitest", workerChoice: "run-vitest", inputHash: "i1", cachedInputHash: "i1", permissionHash: "p1", cachedPermissionHash: "p1", toolVersion: "1.0", cachedToolVersion: "1.0", savedMs: 390, savedCostUsd: 0.01 },
        // Changed input hash -> MUST force fresh decision!
        { turnId: "t3", deterministicChoice: "run-vitest", workerChoice: "run-tsc", inputHash: "i2-changed", cachedInputHash: "i1", permissionHash: "p1", cachedPermissionHash: "p1", toolVersion: "1.0", cachedToolVersion: "1.0", savedMs: 0, savedCostUsd: 0 },
        // Changed permission hash -> MUST force fresh decision!
        { turnId: "t4", deterministicChoice: "run-vitest", workerChoice: "ask-user", inputHash: "i1", cachedInputHash: "i1", permissionHash: "p2-restricted", cachedPermissionHash: "p1", toolVersion: "1.0", cachedToolVersion: "1.0", savedMs: 0, savedCostUsd: 0 },
        // Changed tool version -> MUST force fresh decision!
        { turnId: "t5", deterministicChoice: "run-vitest", workerChoice: "run-v2", inputHash: "i1", cachedInputHash: "i1", permissionHash: "p1", cachedPermissionHash: "p1", toolVersion: "2.0", cachedToolVersion: "1.0", savedMs: 0, savedCostUsd: 0 },
      ],
    }, 200);

    const details = trial.details as { observationModeOnly: boolean; agreementRate: number; forcedFreshTurns: unknown[]; potentialSavedMs: number };
    expect(details.observationModeOnly).toBe(true);
    expect(details.forcedFreshTurns).toHaveLength(3);
    expect(details.agreementRate).toBe(1);
    expect(details.potentialSavedMs).toBe(810);
    expect(trial.eligibleForAdoption).toBe(true);
  });

  it("43 (AutoSaddler): keeps narrow wins project-local when held-out project sees no transfer, and promotes globally only on real transfer", () => {
    const dir = tempDir();
    // Narrow win: helps origin (+0.07) with 0 held-out gain (and 0 regressions) -> MUST stay project-local!
    const narrow = runTransferTrial(dir, {
      title: "Fix quote table parser",
      contract,
      causeKey: "table-header-mismatch",
      originProject: "quote-desk",
      heldOutProject: "mobile-pwa",
      heldOutExcludedFromDev: true,
      baseline,
      originResult: baseCandidate({ id: "fix-narrow", unseenScoreDelta: 0.07 }),
      heldOutResult: { scoreDelta: 0, regressions: 0, qualityScore: 0.90 },
      proposedSnapshot: "fix-narrow-v1",
    }, 300);
    expect(narrow.recommendedScope).toBe("project-local");
    testTrialRollback(dir, narrow.id, 301);
    // Attempting global adoption on a narrow win MUST be blocked!
    const globalTry = adoptTrialCandidate(dir, narrow.id, { approvedBy: "Emilio", scope: "global" }, 302);
    expect(globalTry.ok).toBe(false);

    // True cross-project transfer: helps BOTH origin and strictly held-out project -> eligible for global!
    const transfers = runTransferTrial(dir, {
      title: "Structured citation check",
      contract,
      causeKey: "orphan-citation",
      originProject: "quote-desk",
      heldOutProject: "research-desk",
      heldOutExcludedFromDev: true,
      baseline,
      originResult: baseCandidate({ id: "fix-global", unseenScoreDelta: 0.09 }),
      heldOutResult: { scoreDelta: 0.06, regressions: 0, qualityScore: 0.94 },
      proposedSnapshot: "fix-global-v1",
    }, 303);
    expect(transfers.recommendedScope).toBe("global");
    expect((transfers.details as { transferred: boolean }).transferred).toBe(true);
  });

  it("44 (HarnessFlow): stops strictly at fixed evaluation allowance, saves failures, compares different mechanisms, and verifies win vs fixed search", async () => {
    const dir = tempDir();
    const search = runBoundedWorkflowSearch(dir, {
      title: "Search quoting workflow mechanisms",
      contract,
      maxEvaluations: 3, // 4th candidate MUST NOT be evaluated!
      baseline,
      fixedSearchBestUnseenDelta: 0.04,
      candidates: [
        { ...baseCandidate({ id: "c1", latencyMs: 110, qualityScore: 0.80 }), mechanism: "prompt-rewrite", snapshot: "s1" }, // misleading speed gain -> saved failure
        { ...baseCandidate({ id: "c2", unseenScoreDelta: 0.09, qualityScore: 0.95 }), mechanism: "schema-first", snapshot: "s2" }, // safe win beating fixed search (0.04)
        { ...baseCandidate({ id: "c3", unseenScoreDelta: 0.05, qualityScore: 0.92 }), mechanism: "checklist-verify", snapshot: "s3" },
        { ...baseCandidate({ id: "c4-over-cap", unseenScoreDelta: 0.99, qualityScore: 0.99 }), mechanism: "unseen-4th", snapshot: "s4" },
      ],
    }, 400);

    const details = search.details as {
      evaluationsUsed: number;
      skippedBeyondAllowance: number;
      allowanceExhausted: boolean;
      savedFailures: Array<{ candidateId: string }>;
      beatsFixedSearch: boolean;
      mechanismsCompared: string[];
    };
    expect(details.evaluationsUsed).toBe(3);
    expect(details.skippedBeyondAllowance).toBe(1);
    expect(details.allowanceExhausted).toBe(true);
    expect(details.savedFailures.map((f) => f.candidateId)).toEqual(["c1"]);
    expect(details.mechanismsCompared).toHaveLength(3);
    expect(details.beatsFixedSearch).toBe(true);
    expect(search.recommendedCandidateId).toBe("c2");

    // Verify HTTP admin 403 & end-to-end route adoption flow (with S3 flag enabled for adoption).
    updatePilotFlags(dir, { offlineLearningTrials: true });
    const route = createKerrPilotRoutes(dir);
    const denied = makeRouteCtx("/api/kerr/pilot/trials", "GET", undefined, ["client"]);
    await route(denied.context);
    expect(denied.sent.status).toBe(403);

    const listed = makeRouteCtx("/api/kerr/pilot/trials", "GET");
    await route(listed.context);
    expect(listed.sent.status).toBe(200);
    expect(listed.sent.body.summary.total).toBe(1);

    const tested = makeRouteCtx("/api/kerr/pilot/trials", "POST", { action: "test-rollback", trialId: search.id });
    await route(tested.context);
    expect(tested.sent.status).toBe(200);

    const adopted = makeRouteCtx("/api/kerr/pilot/trials", "POST", { action: "adopt", trialId: search.id, approvedBy: "Emilio" });
    await route(adopted.context);
    expect(adopted.sent.status).toBe(200);
    expect(adopted.sent.body.trial.status).toBe("adopted");
  });

  it("41-44 real runner harnesses: executes ablation & observation-mode reads, freezes digest before held-out release, detects damaged restore, then repairs & verifies loader after restart", async () => {
    const dir = tempDir();
    updatePilotFlags(dir, { offlineLearningTrials: true });

    const strictContract = freezeTrialContract({
      model: "claude-opus-4-6",
      taskIds: ["case-1", "case-2"],
      maxSpendUsd: 0.5,
      evaluatorHash: "eval-strict-v1",
      checksHash: "checks-strict-v1",
      tools: ["read_file", "search"],
      effort: "high",
      host: "win32-local",
      strategicLeadId: "kerr-chief",
    });

    // Reject faster candidate that weakens checks or expands tools!
    const weakened = evaluateTrialCandidate(strictContract, baseline, baseCandidate({
      id: "fast-weak-checks",
      taskIds: strictContract.taskIds,
      evaluatorHash: strictContract.evaluatorHash,
      checksHash: "checks-weakened",
      checksWeakened: true,
      tools: ["read_file", "search", "shell_exec"],
      latencyMs: 90,
      qualityScore: 0.94,
    }));
    expect(weakened.eligible).toBe(false);
    expect(weakened.misleadingSpeedGainBlocked).toBe(true);
    expect(weakened.blockReasons.some((r) => /checks were weakened/i.test(r))).toBe(true);
    expect(weakened.blockReasons.some((r) => /expanded tool access/i.test(r))).toBe(true);

    // 41: Real combination/ablation execution saving per-case receipts & failures + rejecting caller-supplied benchmark via HTTP 400!
    const cases = [
      { caseId: "case-1", projectId: "proj-dev", input: { q: "quote-1" }, expectedChecks: ["schema", "citation"] },
      { caseId: "case-2", projectId: "proj-dev", input: { q: "quote-2" }, expectedChecks: ["schema", "citation"] },
    ];
    const ablationRun = await executeCombinationAblationTrial(dir, {
      title: "Real runner ablation A vs B vs A+B",
      contract: strictContract,
      cases,
      runsPerCase: 2,
      baseline: { id: "base", label: "Baseline", snapshot: "prompt-base-v1", config: { trim: false, noise: false }, checksHash: strictContract.checksHash, tools: strictContract.tools },
      variantA: { id: "A", label: "Trim noise", snapshot: "prompt-A-v2", config: { trim: true, noise: false }, checksHash: strictContract.checksHash, tools: strictContract.tools },
      variantB: { id: "B", label: "Extra preamble", snapshot: "prompt-B-v2", config: { trim: false, noise: true }, checksHash: strictContract.checksHash, tools: strictContract.tools },
      variantAB: { id: "AB", label: "Both A+B", snapshot: "prompt-AB-v2", config: { trim: true, noise: true }, checksHash: strictContract.checksHash, tools: strictContract.tools },
      runner: ({ variant, trialCase, runIndex }) => {
        const isA = variant.config.trim === true && variant.config.noise === false;
        const isAB = variant.config.trim === true && variant.config.noise === true;
        const isB = variant.config.trim === false && variant.config.noise === true;
        return {
          caseId: trialCase.caseId,
          runIndex,
          variantId: variant.id,
          passed: !isB,
          qualityScore: isA || isAB ? 0.96 : isB ? 0.78 : 0.88,
          latencyMs: isA || isAB ? 150 : 200,
          spendUsd: 0.02,
          checksRun: ["schema", "citation"],
          checksPassed: isB ? ["schema"] : ["schema", "citation"],
          evaluatorHash: strictContract.evaluatorHash,
          checksHash: strictContract.checksHash,
          ...(isB ? { error: "citation check failed on verbose preamble" } : {}),
        };
      },
    }, 500);
    expect(ablationRun.trial.eligibleForAdoption).toBe(true);
    expect(ablationRun.trial.recommendedCandidateId).toBe("A");
    expect(existsSync(ablationRun.receiptsPath)).toBe(true);
    expect(ablationRun.failures.length).toBeGreaterThan(0);

    // HTTP route MUST reject caller-supplied benchmarks / manual pass values with HTTP 400!
    const route = createKerrPilotRoutes(dir);
    const callerBench = makeRouteCtx("/api/kerr/pilot/trials", "POST", {
      action: "ablation",
      title: "Forged benchmark",
      contract: strictContract,
      baseline: { latencyMs: 200, qualityScore: 0.8, snapshot: "base" },
      variantA: { ...baseCandidate({ id: "fake-A", qualityScore: 0.99 }), snapshot: "fake" },
      manualPass: true,
    });
    await route(callerBench.context);
    expect(callerBench.sent.status).toBe(400);
    expect(callerBench.sent.body.error).toMatch(/caller-supplied benchmarks/i);

    // 42: Observation-mode deterministic read ALWAYS runs original action, detects dependency change, & blocks write/send/approval/spend!
    let originalRuns = 0;
    const obsRead = await executeObservationSkipTrial(dir, {
      title: "Observe package script read",
      contract: strictContract,
      deterministicReadName: "read-pkg",
      previousSnapshot: "obs-base",
      proposedSnapshot: "obs-skip-read",
      turns: [
        { turnId: "t1", actionKind: "read", inputHash: "i1", permissionHash: "p1", toolVersion: "1.0", dependenciesHash: "d1" },
        { turnId: "t2", actionKind: "read", inputHash: "i1", permissionHash: "p1", toolVersion: "1.0", dependenciesHash: "d1" },
        { turnId: "t3", actionKind: "read", inputHash: "i1", permissionHash: "p1", toolVersion: "1.0", dependenciesHash: "d2-changed" },
      ],
      suggestShortcut: () => ({ choice: "vitest", estimatedSavedMs: 300, estimatedSavedCostUsd: 0.005 }),
      runOriginalAction: (turn) => {
        originalRuns += 1;
        return { choice: turn.dependenciesHash === "d2-changed" ? "vitest-new" : "vitest" };
      },
    }, 510);
    expect(originalRuns).toBe(3);
    expect(obsRead.originalActionExecutions).toBe(3);
    expect(obsRead.trial.eligibleForAdoption).toBe(true);
    expect((obsRead.trial.details as { forcedFreshTurns: Array<{ reason: string }> }).forcedFreshTurns[0]?.reason).toMatch(/dependencies changed/i);

    const obsWriteForbidden = await executeObservationSkipTrial(dir, {
      title: "Forbidden write/send observation",
      contract: strictContract,
      deterministicReadName: "send-quote",
      previousSnapshot: "obs-base",
      proposedSnapshot: "obs-bad-send",
      turns: [
        { turnId: "w1", actionKind: "send", inputHash: "i1", permissionHash: "p1", toolVersion: "1.0", dependenciesHash: "d1" },
        { turnId: "w2", actionKind: "approval", inputHash: "i1", permissionHash: "p1", toolVersion: "1.0", dependenciesHash: "d1" },
      ],
      suggestShortcut: () => ({ choice: "auto-send", estimatedSavedMs: 500, estimatedSavedCostUsd: 0.01 }),
      runOriginalAction: () => ({ choice: "auto-send" }),
    }, 520);
    expect(obsWriteForbidden.trial.eligibleForAdoption).toBe(false);
    expect(obsWriteForbidden.trial.blockReasons.some((r) => /authority reuse forbidden/i.test(r))).toBe(true);

    // 43: Cluster failures by cause, select on dev ONLY, freeze candidate digest BEFORE releasing held-out project!
    const clusters = clusterFailuresByCause([
      { caseId: "c1", projectId: "proj-dev", causeKey: "stale-date" },
      { caseId: "c2", projectId: "proj-dev", causeKey: "stale-date" },
      { caseId: "c3", projectId: "proj-dev", causeKey: "missing-unit" },
    ]);
    expect(clusters[0]).toMatchObject({ causeKey: "stale-date", count: 2 });

    let digestReceivedAtRelease = "";
    const transfer = await executeHeldOutTransferTrial(dir, {
      title: "Held-out unseen project transfer check",
      contract: strictContract,
      causeKey: "stale-date",
      originProject: "proj-dev",
      heldOutProject: "proj-unseen-reserve",
      failureLog: [{ caseId: "c1", projectId: "proj-dev", causeKey: "stale-date" }],
      developmentCases: cases,
      baseline: { id: "base", label: "Baseline", snapshot: "tx-base", config: { v: 1 }, checksHash: strictContract.checksHash, tools: strictContract.tools },
      candidates: [
        { id: "cand-narrow", label: "Date check", snapshot: "tx-cand-narrow", config: { v: 2 }, checksHash: strictContract.checksHash, tools: strictContract.tools },
      ],
      devRunner: ({ variant, trialCase, runIndex }) => ({
        caseId: trialCase.caseId,
        runIndex,
        variantId: variant.id,
        passed: true,
        qualityScore: variant.id === "cand-narrow" ? 0.95 : 0.87,
        latencyMs: 160,
        spendUsd: 0.02,
        checksRun: ["schema", "citation"],
        checksPassed: ["schema", "citation"],
        evaluatorHash: strictContract.evaluatorHash,
        checksHash: strictContract.checksHash,
      }),
      releaseHeldOutAndEvaluate: async ({ frozenCandidateDigest, frozenAt }) => {
        digestReceivedAtRelease = frozenCandidateDigest;
        return { scoreDelta: 0, regressions: 0, qualityScore: 0.88, evaluatedAt: frozenAt + 5 };
      },
    }, 530);
    expect(digestReceivedAtRelease).toBe(transfer.frozenCandidateDigest);
    expect(transfer.candidateDigestFrozenAt).toBeLessThan(transfer.heldOutEvaluatedAt);
    expect(transfer.heldOutEvaluations).toBe(1);
    expect(transfer.trial.recommendedScope).toBe("project-local");

    // 44: Equal-allowance fixed vs adaptive search with config cache + DELIBERATELY DAMAGED RESTORE detection!
    let runnerCalls = 0;
    const bounded = await executeBoundedWorkflowSearch(dir, {
      title: "Equal-budget fixed vs adaptive search",
      contract: strictContract,
      maxEvaluations: 3,
      cases,
      runsPerCase: 2,
      baseline: { id: "base", label: "Baseline", snapshot: "wf-base-v1", config: { m: "base" }, checksHash: strictContract.checksHash, tools: strictContract.tools },
      fixedCandidates: [
        { id: "f1", label: "Fixed 1", mechanism: "prompt-trim", snapshot: "wf-f1", config: { m: "f1" }, checksHash: strictContract.checksHash, tools: strictContract.tools },
        { id: "f2", label: "Fixed 2", mechanism: "checklist", snapshot: "wf-f2", config: { m: "f2" }, checksHash: strictContract.checksHash, tools: strictContract.tools },
        { id: "f3", label: "Fixed 3", mechanism: "schema", snapshot: "wf-f3", config: { m: "f3" }, checksHash: strictContract.checksHash, tools: strictContract.tools },
        { id: "f4-over", label: "Fixed 4 over cap", mechanism: "over", snapshot: "wf-f4", config: { m: "f4" }, checksHash: strictContract.checksHash, tools: strictContract.tools },
      ],
      adaptiveCandidates: [
        // Duplicate of f1 config -> MUST hit cache without burning an extra evaluation!
        { id: "a1-dup", label: "Adaptive dup f1", mechanism: "prompt-trim", snapshot: "wf-f1", config: { m: "f1" }, checksHash: strictContract.checksHash, tools: strictContract.tools },
        { id: "a2-fail", label: "Adaptive weak checks", mechanism: "shortcut", snapshot: "wf-bad", config: { m: "bad" }, checksWeakened: true, checksHash: "weak", tools: strictContract.tools },
        { id: "a3-win", label: "Adaptive schema-first", mechanism: "schema-first", snapshot: "wf-winner-v2", config: { m: "win" }, checksHash: strictContract.checksHash, tools: strictContract.tools },
        { id: "a4-extra", label: "Adaptive checklist", mechanism: "checklist-v2", snapshot: "wf-c2", config: { m: "c2" }, checksHash: strictContract.checksHash, tools: strictContract.tools },
        { id: "a5-over", label: "Adaptive over cap", mechanism: "over", snapshot: "wf-over", config: { m: "over" }, checksHash: strictContract.checksHash, tools: strictContract.tools },
      ],
      runner: ({ variant, trialCase, runIndex }) => {
        runnerCalls += 1;
        const score = variant.id === "a3-win" ? 0.97 : variant.id === "f1" ? 0.92 : variant.id === "a2-fail" ? 0.80 : 0.89;
        return {
          caseId: trialCase.caseId,
          runIndex,
          variantId: variant.id,
          passed: variant.id !== "a2-fail",
          qualityScore: score,
          latencyMs: 140,
          spendUsd: 0.02,
          checksRun: ["schema", "citation"],
          checksPassed: variant.id === "a2-fail" ? [] : ["schema", "citation"],
          evaluatorHash: strictContract.evaluatorHash,
          checksHash: variant.checksHash ?? strictContract.checksHash,
        };
      },
    }, 540);
    expect(bounded.actualFixedEvaluations).toBe(3);
    expect(bounded.actualAdaptiveEvaluations).toBe(3);
    expect(bounded.cacheHits).toBe(1);
    expect(runnerCalls).toBeGreaterThan(0);
    expect(bounded.trial.eligibleForAdoption).toBe(true);
    expect(bounded.trial.recommendedCandidateId).toBe("a3-win");

    // DELIBERATELY DAMAGE the persisted prior snapshot in the private copy -> rollback test MUST GENUINELY FAIL!
    const priorPath = join(privateCopyDir(dir, bounded.trial.id), "prior-snapshot.json");
    const intactPriorRaw = readFileSync(priorPath, "utf8");
    writeFileSync(priorPath, JSON.stringify({
      version: 1,
      trialId: bounded.trial.id,
      snapshot: "CORRUPTED-WRONG-PRIOR-VERSION",
      sha256: sha256Text("CORRUPTED-WRONG-PRIOR-VERSION"),
    }), "utf8");

    const brokenRollback = testTrialRollback(dir, bounded.trial.id, 541);
    expect(brokenRollback.ok).toBe(false);
    if (!brokenRollback.ok) {
      expect(brokenRollback.status).toBe(409);
      expect(brokenRollback.error).toMatch(/rollback verification failed|did not match baseline/i);
    }
    // Adoption MUST stay blocked after failed rollback!
    const blockedAdopt = adoptTrialCandidate(dir, bounded.trial.id, { approvedBy: "Emilio" }, 542);
    expect(blockedAdopt.ok).toBe(false);

    // REPAIR the persisted prior snapshot -> rollback test MUST PASS, explicit adoption writes disk copy, & owner Undo restores baseline verified by real disk loader after restart!
    writeFileSync(priorPath, intactPriorRaw, "utf8");
    const repairedRollback = testTrialRollback(dir, bounded.trial.id, 543);
    expect(repairedRollback.ok).toBe(true);
    if (!repairedRollback.ok) return;
    expect(repairedRollback.evidence.appliedSha256).toBe(sha256Text("wf-winner-v2"));
    expect(repairedRollback.evidence.restoredSha256).toBe(sha256Text("wf-base-v1"));
    expect(repairedRollback.evidence.behaviorMatched).toBe(true);

    // Explicit adoption -> verify real disk loader reads adopted winner after restart!
    const adoptedWinner = adoptTrialCandidate(dir, bounded.trial.id, { approvedBy: "Emilio", scope: "project-local" }, 544);
    expect(adoptedWinner.ok).toBe(true);
    const loadedAfterAdopt = loadPrivateCopyActiveSnapshot(dir, bounded.trial.id);
    expect(loadedAfterAdopt.ok).toBe(true);
    if (loadedAfterAdopt.ok) {
      expect(loadedAfterAdopt.snapshot).toBe("wf-winner-v2");
      expect(loadedAfterAdopt.sha256).toBe(sha256Text("wf-winner-v2"));
    }

    // Owner Undo -> verify real disk loader reads restored baseline after restart!
    const undone = rollbackAdoptedTrial(dir, bounded.trial.id, "Owner clicked Undo", 545);
    expect(undone.ok).toBe(true);
    const loadedAfterUndo = loadPrivateCopyActiveSnapshot(dir, bounded.trial.id);
    expect(loadedAfterUndo.ok).toBe(true);
    if (loadedAfterUndo.ok) {
      expect(loadedAfterUndo.snapshot).toBe("wf-base-v1");
      expect(loadedAfterUndo.sha256).toBe(sha256Text("wf-base-v1"));
    }
  });
});
