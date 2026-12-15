import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordAgentOutcome, readAgentOutcomes } from "./agent-outcomes.ts";
import { countProjectEvidence, createHostEvidenceToolbox, excerptProjectEvidence, searchProjectEvidence } from "./evidence-tools.ts";
import { createRegressionCase, getRegressionGoal, recordRegressionCheck } from "./failure-regressions.ts";
import {
  approveLearningProposal,
  createLearningProposal,
  executeLearningReplay,
  listLearningProposals,
  replayLearningProposal,
  resolveActiveLearningContent,
  undoLearningProposal,
} from "./learning-loop.ts";
import { evaluateRoutingDecision } from "../../shared/routing.ts";
import { createKerrImprovementRoutes, KERR_EVIDENCE_PATH, KERR_IMPROVEMENT_PATH, KERR_LEARNING_PATH } from "../routes/kerr-improvement.ts";
import { createKerrRoadmapRoutes } from "../routes/kerr-roadmap.ts";
import { createKerrRoutingRoutes, KERR_ROUTE_PATH } from "../routes/kerr-routing.ts";
import type { RouteContext } from "../routes/table.ts";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

async function callHandler(
  handler: ReturnType<typeof createKerrRoutingRoutes>,
  method: string,
  path: string,
  body?: unknown,
  scopes: string[] = ["admin"],
) {
  let status = 0;
  let out: Record<string, unknown> = {};
  await handler({
    req: {},
    res: { setHeader: () => undefined },
    url: new URL(`http://x${path}`),
    path,
    method,
    auth: { kind: "loopback", scopes },
    json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; },
    readBody: async () => body,
  } as unknown as RouteContext);
  return { status, body: out };
}

describe("Phase 4 Acceptance — Observe -> Propose -> Replay -> Approve -> Monitor / Undo", () => {
  it("replays known failure, passing control, and unseen counterexample; blocks changed tests, broader permissions, worse quality, and inconclusive verdicts; and supports Undo", () => {
    const dir = tempDir("kerr-phase4-learn-");

    // 1. Proposal with broader permissions MUST be rejected on replay and blocked from adoption
    const broader = createLearningProposal(dir, {
      kind: "skill",
      targetKey: "quote-review",
      title: "Auto-send replies",
      observation: "Repeated manual send clicks",
      previousContent: "Draft reply only. Wait for owner approval.",
      proposedContent: "Send reply directly via email.",
      permissionsBefore: ["read:files", "draft:email"],
      permissionsAfter: ["read:files", "draft:email", "send:email"],
      scope: "project",
    }, 1_000);
    expect(broader.ok).toBe(true);
    if (!broader.ok) return;
    expect(broader.proposal.addedPermissions).toEqual(["send:email"]);
    const broaderReplay = replayLearningProposal(dir, broader.proposal.id, {
      knownFailureFixed: true,
      passingControlPassed: true,
      unseenCounterexamplePassed: true,
      qualityDelta: 2,
      changedTests: false,
    }, 1_100);
    expect(broaderReplay.ok && broaderReplay.proposal.decision?.verdict).toBe("revert");
    expect(approveLearningProposal(dir, broader.proposal.id)).toMatchObject({ ok: false, status: 409 });

    // 2. Clean scoped proposal: test changed-test, worse-quality, unseen-counterexample, inconclusive, then passing replay -> Approve -> Undo
    const clean = createLearningProposal(dir, {
      kind: "worker-briefing",
      targetKey: "quote-intake",
      title: "Match job, unit, and opening before suggesting a revision",
      observation: "Second apartment at the same street address mixed two jobs",
      previousContent: "Match requests by street address.",
      proposedContent: "Suggest a revision only when job, unit, and opening all match.",
      permissionsBefore: ["read:files"],
      permissionsAfter: ["read:files"],
      scope: "project",
    }, 2_000);
    expect(clean.ok).toBe(true);
    if (!clean.ok) return;
    const pid = clean.proposal.id;

    // Cannot approve before replay
    expect(approveLearningProposal(dir, pid)).toMatchObject({ ok: false, status: 409 });

    // Changed tests -> revert & block
    const changedTests = replayLearningProposal(dir, pid, {
      knownFailureFixed: true,
      passingControlPassed: true,
      unseenCounterexamplePassed: true,
      changedTests: true,
    }, 2_100);
    expect(changedTests.ok && changedTests.proposal.decision?.verdict).toBe("revert");
    expect(approveLearningProposal(dir, pid)).toMatchObject({ ok: false, status: 409 });

    // Worse quality -> revert & block
    const worseQuality = replayLearningProposal(dir, pid, {
      knownFailureFixed: true,
      passingControlPassed: true,
      unseenCounterexamplePassed: true,
      qualityDelta: -1,
    }, 2_200);
    expect(worseQuality.ok && worseQuality.proposal.decision?.verdict).toBe("revert");
    expect(approveLearningProposal(dir, pid)).toMatchObject({ ok: false, status: 409 });

    // Failed unseen counterexample -> revert & block
    const unseenFail = replayLearningProposal(dir, pid, {
      knownFailureFixed: true,
      passingControlPassed: true,
      unseenCounterexamplePassed: false,
    }, 2_300);
    expect(unseenFail.ok && unseenFail.proposal.decision?.verdict).toBe("revert");
    expect(approveLearningProposal(dir, pid)).toMatchObject({ ok: false, status: 409 });

    // Inconclusive replay -> verdict preserved AND adoption blocked
    const inconc = replayLearningProposal(dir, pid, {
      knownFailureFixed: true,
      passingControlPassed: true,
      unseenCounterexamplePassed: true,
      inconclusive: true,
    }, 2_400);
    expect(inconc.ok && inconc.proposal.decision?.verdict).toBe("inconclusive");
    expect(approveLearningProposal(dir, pid)).toMatchObject({ ok: false, status: 409 });

    // Passing 3-case replay -> keep -> Approve activates proposedContent while keeping previousContent
    const passReplay = replayLearningProposal(dir, pid, {
      knownFailureFixed: true,
      passingControlPassed: true,
      unseenCounterexamplePassed: true,
      qualityDelta: 1,
      changedTests: false,
    }, 2_500);
    expect(passReplay.ok && passReplay.proposal.decision?.verdict).toBe("keep");

    const approved = approveLearningProposal(dir, pid, { approvedBy: "Emilio", scope: "project" }, 2_600);
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.proposal.status).toBe("approved");
    expect(approved.proposal.activeContent).toBe("Suggest a revision only when job, unit, and opening all match.");
    expect(approved.proposal.previousContent).toBe("Match requests by street address.");

    // Undo restores exact prior known-good behavior
    const undone = undoLearningProposal(dir, pid, "Rolling back to verify Undo", 2_700);
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    expect(undone.proposal.status).toBe("reverted");
    expect(undone.proposal.activeContent).toBe("Match requests by street address.");
  });

  it("reopens the same regression case and linked goal ONCE on relapse, auto-reverts linked proposal, and preserves evidence", async () => {
    const dir = tempDir("kerr-phase4-relapse-");
    const reg = createRegressionCase(dir, {
      title: "Apartment unit mismatch",
      detail: "Separate Unit 2A and Unit 2B at North St",
      goalId: "goal-quote-desk",
    }, 1_000);
    expect(reg.ok).toBe(true);
    if (!reg.ok) return;
    const regId = reg.regression.id;

    // Link an approved learning proposal to this regression
    const prop = createLearningProposal(dir, {
      kind: "retrieval-rule",
      targetKey: "quote-matcher",
      title: "Use unit + opening key",
      observation: "Address-only match collided",
      previousContent: "key = address",
      proposedContent: "key = job + unit + opening",
      regressionId: regId,
      goalId: "goal-quote-desk",
    }, 1_100);
    expect(prop.ok).toBe(true);
    if (!prop.ok) return;
    replayLearningProposal(dir, prop.proposal.id, { knownFailureFixed: true, passingControlPassed: true, unseenCounterexamplePassed: true }, 1_200);
    approveLearningProposal(dir, prop.proposal.id, { approvedBy: "Owner" }, 1_300);

    // Mark regression verified
    const verified = recordRegressionCheck(dir, regId, true, 1_400, { note: "Unit test passed" });
    expect(verified.ok && verified.regression.status).toBe("verified");

    // Relapse via HTTP route -> reopens SAME case + linked goal ONCE + auto-reverts linked proposal
    const onRelapse = vi.fn();
    const routes = createKerrRoadmapRoutes(dir, () => ["kerr"], () => 1_500, () => null, onRelapse);
    const relapse1 = await callHandler(routes, "PATCH", `/api/kerr/regressions/${regId}`, { passed: false, note: "Unit 2B collided again" });
    expect(relapse1.status).toBe(200);
    expect(relapse1.body.relapsed).toBe(true);
    expect(relapse1.body.reopenedGoalId).toBe("goal-quote-desk");
    expect(relapse1.body.autoRevertedProposalIds).toEqual([prop.proposal.id]);
    expect((relapse1.body.regression as { id: string; status: string; reopenCount: number }).id).toBe(regId);
    expect((relapse1.body.regression as { status: string }).status).toBe("reopened");
    expect((relapse1.body.regression as { reopenCount: number }).reopenCount).toBe(1);
    expect(onRelapse).toHaveBeenCalledTimes(1);

    // Linked proposal MUST be back on previousContent!
    const reloadedProp = listLearningProposals(dir).find((p) => p.id === prop.proposal.id)!;
    expect(reloadedProp.status).toBe("reverted");
    expect(reloadedProp.activeContent).toBe("key = address");

    // Second failed check while already reopened MUST keep status="reopened", preserve evidence, and NOT double-reopen goal!
    const relapse2 = await callHandler(routes, "PATCH", `/api/kerr/regressions/${regId}`, { passed: false, note: "Still failing before fix" });
    expect(relapse2.status).toBe(200);
    expect(relapse2.body.relapsed).toBe(false);
    expect(relapse2.body.reopenedGoalId).toBeUndefined();
    expect((relapse2.body.regression as { status: string; reopenCount: number; evidenceHistory: unknown[] }).status).toBe("reopened");
    expect((relapse2.body.regression as { reopenCount: number }).reopenCount).toBe(1);
    expect((relapse2.body.regression as { evidenceHistory: unknown[] }).evidenceHistory).toHaveLength(3);
    expect(onRelapse).toHaveBeenCalledTimes(1);
  });
});

describe("Phase 4 Acceptance — Unified server routing & bounded evidence tools", () => {
  it("uses server outcome history identically for desktop/mobile, shows sample size, and never switches silently to metered API", async () => {
    const dir = tempDir("kerr-phase4-route-");
    // Record real outcomes on the server ledger: claude failed & needed corrections on coding; openai succeeded 5/5
    for (let i = 0; i < 4; i++) recordAgentOutcome(dir, { botId: "claude", tier: "coding", ok: false, corrected: true });
    for (let i = 0; i < 5; i++) recordAgentOutcome(dir, { botId: "openai", tier: "coding", ok: true, corrected: false });

    const routes = createKerrRoutingRoutes({
      dataDir: dir,
      billing: () => "subscriptions-only",
      candidates: () => [
        { id: "claude", name: "CLAUDE", model: "claude-opus", engine: "claudeAgent", access: "subscription" },
        { id: "openai", name: "OPENAI", model: "gpt-codex", engine: "codex", access: "subscription" },
        { id: "paid-api", name: "PAID-API", model: "gpt-6-api", engine: "openai", access: "api" },
      ],
    });

    // Non-admin rejected with 403
    expect((await callHandler(routes, "POST", KERR_ROUTE_PATH, { text: "Fix vitest bug" }, ["read"])).status).toBe(403);

    const res = await callHandler(routes, "POST", KERR_ROUTE_PATH, { text: "Fix the vitest bug in server/index.ts" });
    expect(res.status).toBe(200);
    const decision = res.body.decision as {
      chosen: { id: string };
      sampleSize: number;
      outcomeAdvantage: boolean;
      suggestedLabel: string;
      excluded: { id: string; reason: string }[];
    };
    expect(decision.chosen.id).toBe("openai");
    expect(decision.sampleSize).toBe(5);
    expect(decision.outcomeAdvantage).toBe(true);
    expect(decision.suggestedLabel).toContain("n=5");
    expect(decision.excluded).toEqual([
      expect.objectContaining({ id: "paid-api", reason: expect.stringMatching(/metered/i) }),
    ]);
  });

  it("provides bounded search, count, and excerpt tools with exact source paths while blocking secrets and traversal", async () => {
    const proj = tempDir("kerr-phase4-evidence-");
    mkdirSync(join(proj, "logs"));
    writeFileSync(join(proj, "logs", "quote-desk.log"), "Line 1 ok\nLine 2 quote Q-184 width 36in\nLine 3 quote Q-184 revised 38in\nLine 4 done\n");
    writeFileSync(join(proj, ".env"), "SECRET_KEY=should_never_appear_Q-184\n");
    writeFileSync(join(proj, "config.json"), '{"token":"secret_Q-184"}\n');

    const searched = searchProjectEvidence(proj, "Q-184", { maxRows: 10 });
    expect(searched.ok).toBe(true);
    if (!searched.ok) return;
    expect(searched.result.rows).toEqual([
      { source: "logs/quote-desk.log", line: 2, text: "Line 2 quote Q-184 width 36in" },
      { source: "logs/quote-desk.log", line: 3, text: "Line 3 quote Q-184 revised 38in" },
    ]);

    const counted = countProjectEvidence(proj, "Q-184");
    expect(counted.ok).toBe(true);
    if (!counted.ok) return;
    expect(counted.result.totalMatches).toBe(2);
    expect(counted.result.byFile).toEqual([{ source: "logs/quote-desk.log", count: 2 }]);

    const excerpted = excerptProjectEvidence(proj, "logs/quote-desk.log", 2, 3);
    expect(excerpted.ok).toBe(true);
    if (!excerpted.ok) return;
    expect(excerpted.result.rows).toHaveLength(2);
    expect(excerpted.result.rows[0]!.line).toBe(2);

    // Path traversal & secrets MUST be blocked
    expect(excerptProjectEvidence(proj, "../outside.txt", 1, 5).ok).toBe(false);
    expect(excerptProjectEvidence(proj, ".env", 1, 5).ok).toBe(false);
    expect(excerptProjectEvidence(proj, "config.json", 1, 5).ok).toBe(false);

    // HTTP route admin scope + /api/kerr/learning + /api/kerr/evidence/query
    const dataDir = tempDir("kerr-phase4-routes-");
    const routes = createKerrImprovementRoutes(dataDir);
    expect((await callHandler(routes, "GET", KERR_IMPROVEMENT_PATH, undefined, ["read"])).status).toBe(403);
    expect((await callHandler(routes, "GET", KERR_LEARNING_PATH, undefined, ["read"])).status).toBe(403);
    const evHttp = await callHandler(routes, "POST", KERR_EVIDENCE_PATH, { action: "count", rootDir: proj, query: "Q-184" });
    expect(evHttp.status).toBe(200);
    expect(evHttp.body.totalMatches).toBe(2);
  });

  it("4.1: exposes bounded read-only host evidence toolbox, preserves handles across compaction, rejects cross-project lookups, and excludes checks/credentials", () => {
    const projA = tempDir("kerr-p4-projA-");
    const projB = tempDir("kerr-p4-projB-");
    mkdirSync(join(projA, "notes"));
    mkdirSync(join(projA, "tests"));
    writeFileSync(join(projA, "notes", "orders.txt"), "Order 1\nOrder Q-184 needs 38in\nOrder 3\n");
    writeFileSync(join(projA, "tests", "quote.test.ts"), "expect('Q-184').toBeTruthy();\n");
    writeFileSync(join(projA, ".env"), "API_KEY=Q-184-secret\n");
    writeFileSync(join(projB, "other.txt"), "Other project Q-184\n");

    const toolbox = createHostEvidenceToolbox({
      activeProjectId: "proj-a",
      allowedProjects: { "proj-a": projA, "proj-b": projB },
      learnerMode: true,
    });

    const searched = toolbox.runTool("searchProjectEvidence", { projectId: "proj-a", query: "Q-184" });
    expect(searched.ok).toBe(true);
    if (!searched.ok) return;
    const searchResult = searched.result as { rows: Array<{ source: string }>; documentHashes?: Record<string, string>; handles?: string[] };
    // Checks & credentials are excluded from learner evidence access
    expect(searchResult.rows).toHaveLength(1);
    expect(searchResult.rows[0]!.source).toBe("notes/orders.txt");
    expect(searchResult.documentHashes?.["notes/orders.txt"]).toMatch(/^[a-f0-9]{64}$/);
    const handle = searchResult.handles?.[0];
    expect(handle).toBeTruthy();

    // Handle re-hydrates exact bounded excerpt after compaction
    const resolved = toolbox.resolveHandle(handle!);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.result.rows[0]!.text).toContain("Q-184 needs 38in");
    expect(resolved.result.documentHash).toBe(searchResult.documentHashes?.["notes/orders.txt"]);
    expect(resolved.unchanged).toBe(true);

    // Cross-project lookup is rejected on host
    const denied = toolbox.runTool("searchProjectEvidence", { projectId: "proj-b", query: "Q-184" });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.code).toBe("cross_project_denied");
    expect(toolbox.resolveHandle(handle!.replace("ev:proj-a:", "ev:proj-b:")).ok).toBe(false);
  });

  it("4.2: deduplicates replayed attemptIds, tracks corrections/reopenings separately, and keeps unmeasured candidates as suggestions only", () => {
    const dir = tempDir("kerr-p4-dedupe-");
    const first = recordAgentOutcome(dir, { botId: "claude", tier: "coding", ok: true, attemptId: "att-1" });
    const replay = recordAgentOutcome(dir, { botId: "claude", tier: "coding", ok: true, attemptId: "att-1" });
    const corr = recordAgentOutcome(dir, { botId: "claude", tier: "coding", ok: false, corrected: true, attemptId: "att-2" });
    const reopen = recordAgentOutcome(dir, { botId: "claude", tier: "coding", ok: false, reopened: true, attemptId: "att-3" });
    expect(first.ok && first.duplicate).toBeUndefined();
    expect(replay.ok && replay.duplicate).toBe(true);
    expect(corr.ok && reopen.ok).toBe(true);

    const stats = readAgentOutcomes(dir).claude?.coding;
    expect(stats).toMatchObject({ successes: 1, failures: 2, corrections: 1, reopenings: 1 });

    // Unmeasured candidate stays a suggestion (mode: "suggested", outcomeAdvantage: false)
    const candidates = [
      { id: "kerr", name: "KERR", engine: "claudeAgent", model: "claude-opus", approvalMode: "ask", access: "subscription" },
      { id: "openai", name: "OPENAI", engine: "codex", model: "gpt-codex", approvalMode: "ask", access: "subscription" },
    ];
    const unmeasured = evaluateRoutingDecision({
      text: "Fix the vitest unit test",
      candidates,
      outcomes: {},
      speeds: { kerr: { n: 3, firstMs: 900, failed: 0 } },
    });
    expect(unmeasured).not.toBeNull();
    expect(unmeasured!.outcomeAdvantage).toBe(false);
    expect(unmeasured!.mode).toBe("suggested");
    expect(unmeasured!.uncertainty).toBe("high");
    expect(unmeasured!.latencyMs).toBe(900);

    // Respects explicit @name mention (does not silently override named worker)
    const named = evaluateRoutingDecision({
      text: "@openai please review this architecture refactor",
      candidates,
      outcomes: { kerr: { deep: { successes: 6, failures: 0, corrections: 0 } } },
    });
    expect(named?.chosen.id).toBe("openai");
    expect(named?.mode).toBe("suggested");
  });

  it("4.3 & 4.4: rejects caller-supplied bare passes on replay HTTP route, runs server 3-case replay, requires scope-widening approval, and inspects active behavior + reopened goal by ID after restart", async () => {
    const dir = tempDir("kerr-p4-server-replay-");
    const impRoutes = createKerrImprovementRoutes(dir);
    const roadRoutes = createKerrRoadmapRoutes(dir, () => ["kerr"]);

    const reg = createRegressionCase(dir, {
      title: "Unit separation check",
      detail: "Require job, unit, and opening before revision",
      goalId: "goal-unit-sep",
    }, 1_000);
    expect(reg.ok).toBe(true);
    if (!reg.ok) return;
    const regId = reg.regression.id;

    const created = await callHandler(impRoutes, "POST", KERR_LEARNING_PATH, {
      kind: "retrieval-rule",
      targetKey: "quote-matcher",
      title: "Match job, unit, and opening",
      observation: "Street address alone mixed two units",
      previousContent: "Match requests by street address.",
      proposedContent: "Suggest revision only when job, unit, and opening all match.",
      scope: "session",
      regressionId: regId,
      goalId: "goal-unit-sep",
    });
    expect(created.status).toBe(201);
    const pid = (created.body.proposal as { id: string }).id;

    // Bare caller-supplied pass booleans MUST be rejected with HTTP 400!
    const forged = await callHandler(impRoutes, "POST", `${KERR_LEARNING_PATH}/${pid}/replay`, {
      knownFailureFixed: true,
      passingControlPassed: true,
      unseenCounterexamplePassed: true,
    });
    expect(forged.status).toBe(400);

    // Server-executed 3-case replay
    const replayed = await callHandler(impRoutes, "POST", `${KERR_LEARNING_PATH}/${pid}/replay`, {
      cases: [
        { id: "fail-1", kind: "failing-case", requiredTerms: ["job", "unit", "opening"] },
        { id: "ctrl-1", kind: "passing-control", requiredTerms: ["match"] },
        { id: "unseen-1", kind: "unseen-example", requiredTerms: ["unit", "opening"], forbiddenTerms: ["auto-send"] },
      ],
    });
    expect(replayed.status).toBe(200);
    const replayRec = (replayed.body.proposal as { replay: { serverExecuted: boolean; caseResults: unknown[]; knownFailureFixed: boolean } }).replay;
    expect(replayRec.serverExecuted).toBe(true);
    expect(replayRec.knownFailureFixed).toBe(true);
    expect(replayRec.caseResults).toHaveLength(3);

    // Scope widening (session -> project) without explicit ownerApprovedScopeWidening MUST return 409!
    const wideBlocked = await callHandler(impRoutes, "POST", `${KERR_LEARNING_PATH}/${pid}/approve`, {
      approvedBy: "Owner",
      scope: "project",
    });
    expect(wideBlocked.status).toBe(409);

    // Explicit owner approval of scope widening succeeds and next job loads approved version
    const wideApproved = await callHandler(impRoutes, "POST", `${KERR_LEARNING_PATH}/${pid}/approve`, {
      approvedBy: "Owner",
      scope: "project",
      ownerApprovedScopeWidening: true,
    });
    expect(wideApproved.status).toBe(200);
    expect(resolveActiveLearningContent(dir, "retrieval-rule", "quote-matcher", "fallback")).toEqual({
      content: "Suggest revision only when job, unit, and opening all match.",
      versionSource: "approved",
      proposalId: pid,
    });

    // Mark regression verified (goal closed) -> then fail twice (relapse) -> inspect reopened goal by ID & restored active behavior!
    recordRegressionCheck(dir, regId, true, 2_000, { note: "Verified after rule rollout" });
    expect(getRegressionGoal(dir, "goal-unit-sep")?.status).toBe("closed");

    await callHandler(roadRoutes, "PATCH", `/api/kerr/regressions/${regId}`, { passed: false, note: "Relapse #1" });
    await callHandler(roadRoutes, "PATCH", `/api/kerr/regressions/${regId}`, { passed: false, note: "Relapse #2" });

    // Goal is reopened ONCE with both verified & relapse evidence attached, and active runtime content is restored to previousContent!
    const reopenedGoal = getRegressionGoal(dir, "goal-unit-sep");
    expect(reopenedGoal?.status).toBe("reopened");
    expect(reopenedGoal?.reopenCount).toBe(1);
    expect(reopenedGoal?.lastVerifiedEvidence?.note).toBe("Verified after rule rollout");
    expect(reopenedGoal?.relapseEvidence?.note).toBe("Relapse #1");
    expect(resolveActiveLearningContent(dir, "retrieval-rule", "quote-matcher", "fallback")).toEqual({
      content: "Match requests by street address.",
      versionSource: "reverted-prior",
      proposalId: pid,
    });
    expect(listLearningProposals(dir).find((p) => p.id === pid)?.activeContent).toBe("Match requests by street address.");
    expect(executeLearningReplay).toBeTypeOf("function");
  });
});
