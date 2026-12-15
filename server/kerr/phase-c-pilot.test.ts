import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildPreDispatchManifest, explainBlockedChoices, resolveConditionalGuidance } from "../../shared/context-pilot.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createKerrPilotRoutes } from "../routes/kerr-pilot.ts";
import type { RouteContext } from "../routes/table.ts";
import {
  cancelWindowCapture,
  commitWindowCaptureToDraft,
  createDictationInstruction,
  draftKey,
  editWindowCapturePreview,
  readCaptureState,
  setMicState,
  stageWindowsShare,
  startWindowCapturePreview,
  switchCaptureProject,
  upsertQuestionDraft,
} from "./capture-workflow.ts";
import {
  compareBeforeAndAfterReplay,
  createDebugInvestigation,
  evaluateFixtureObservations,
  executeBeforeAndAfterReplay,
  reviewProjectAction,
  runLinkedReposChecks,
  runSavedProjectAction,
  saveProjectAction,
  updateLinkedRepoStatus,
} from "./debug-workflow.ts";
import {
  answerDirectWorkerQuestion,
  askWorkerDirectly,
  dispatchAdvisorOpinion,
  dispatchDirectWorkerQuestion,
  evaluateReservedHandoffBudget,
  readDelegationState,
  recordDiscoveryProposal,
  requestAdvisorOpinion,
  setWorkerConnection,
} from "./delegation-workflow.ts";
import { folderBriefPromptWithFieldGuide } from "./folder-brief.ts";
import { createManagerQueueStore } from "./manager-queue.ts";
import { deliverPacket, diffPackets, previousPacket, readPackets } from "./handoff-packets.ts";
import { evaluateAaSelfCheck, summarizeImprovementCost } from "./improvement-metric.ts";
import {
  acknowledgeThreadDecision,
  buildWorkerIntentContext,
  checkCancelledAction,
  compressContextSafely,
  detectDecisionConflicts,
  recordExplicitDecision,
  replaceThreadDecision,
  syncThreadDecisions,
} from "./intent-ledger.ts";
import { readPilotFlags, updatePilotFlags } from "./pilot-flags.ts";
import {
  advanceCampaign,
  createCampaign,
  editCampaignFinding,
  refreshDependentFindings,
  setCampaignBoundary,
  withdrawCampaignSource,
} from "./research-campaign.ts";
import {
  applySafeUndo,
  applySelectionDecisions,
  claimQueuedInstruction,
  createMultiSelectionEdit,
  createReviewDraft,
  enqueueInstruction,
  forkCommentChain,
  insertParagraphAt,
  manualEditParagraph,
  mergeCommentFork,
  nextUnreadQueuedJob,
  previewSafeUndo,
  readReviewState,
  recallOrCorrectLastInstruction,
} from "./review-workflow.ts";
import {
  activateRehearsedRoutineRule,
  executeQuietRoutineWithAdapter,
  previewRoutineOnPastEvents,
  readRoutinesPilotStore,
  runQuietRoutineCheck,
  syncProjectFieldGuide,
  updateRoutineScheduleDestination,
} from "./routines-pilot.ts";
import {
  authorizeDesktopInput,
  describeLayoutFromText,
  interruptDesktopControl,
  parkEligibleSessions,
  parkHostSessions,
  partitionWorkspaceNotifications,
  popFocusBookmark,
  pushFocusBookmark,
  resetWorkspaceLayout,
  resumeParkedSession,
  saveWorkspaceLayout,
  startDesktopControl,
} from "./workspace-pilot.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "kerr-phase-c-"));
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

describe("Phase C Wave C1: Context, sources, cost, and rule controls (03-05, 08, 11-12, 14-16)", () => {
  it("03 & 04: pauses ranking on warm-cache/order-flipped A/A copies and separates cost buckets", () => {
    const flipped = evaluateAaSelfCheck({
      orderAB: { copyA: 210, copyB: 190 }, // second run (B) faster due to warm cache
      orderBA: { copyA: 190, copyB: 210 }, // swapped: second run (A) faster -> winner flipped!
      direction: "lower",
      tolerance: 3,
    });
    expect(flipped.stable).toBe(false);
    expect(flipped.rankingPaused).toBe(true);
    expect(flipped.orderFlipped).toBe(true);
    expect(flipped.warmCacheBias).toBe(true);

    const stable = evaluateAaSelfCheck({
      orderAB: { copyA: 200, copyB: 201 },
      orderBA: { copyA: 200.5, copyB: 200 },
      direction: "lower",
      tolerance: 3,
    });
    expect(stable.stable).toBe(true);
    expect(stable.rankingPaused).toBe(false);

    const cost = summarizeImprovementCost({
      lead: { localTimeMs: 400, quotaUnits: 1.5, billedUsd: 0 },
      worker: { localTimeMs: 9_200, quotaUnits: 0, billedUsd: 0 },
      reviewer: { localTimeMs: 0, quotaUnits: 0, billedUsd: 0.042 },
      retries: 2,
      humanMinutes: 4.5,
    });
    expect(cost.totals.localTimeMs).toBe(9_600);
    expect(cost.totals.quotaUnits).toBe(1.5);
    expect(cost.totals.billedUsd).toBeCloseTo(0.042, 6);
    expect(cost.retries).toBe(2);
    expect(cost.humanMinutes).toBe(4.5);
  });

  it("05 & 08: enforces Only-these-sources boundaries, protects owner edits, and refreshes only dependent claims", () => {
    let c = createCampaign({ id: "c-bound", question: "Confirm delivery", now: 1 });
    c = setCampaignBoundary(c, { mode: "only", allowedSources: ["supplier-b.pdf"] }, 2);
    expect(c.boundary?.scopeVersion).toBe(1);
    expect(c.unansweredByBoundary).toBe(true);

    // Disallowed source is filtered out and boundary remains unanswered.
    c = advanceCampaign(c, {
      addQuestions: [],
      sources: [{ url: "https://random.blog/rumor", title: "Random blog" }],
      findings: [],
    }, 3);
    expect(c.sources).toHaveLength(0);
    expect(c.excludedByBoundary).toContain("https://random.blog/rumor");
    expect(c.unansweredByBoundary).toBe(true);

    // Updating boundary saves a new scope version (v2).
    c = setCampaignBoundary(c, { mode: "only", allowedSources: ["price.pdf", "delivery.pdf"] }, 4);
    expect(c.boundary?.scopeVersion).toBe(2);

    c = advanceCampaign(c, {
      addQuestions: [],
      sources: [
        { url: "https://vendor.test/price.pdf", title: "Price sheet", version: "v1" },
        { url: "https://vendor.test/delivery.pdf", title: "Delivery sheet", version: "v1" },
      ],
      findings: [],
      claims: [
        { text: "Price is $120", sourceUrls: ["https://vendor.test/price.pdf"], kind: "direct" },
        { text: "Delivery is Friday", sourceUrls: ["https://vendor.test/delivery.pdf"], kind: "direct" },
      ],
    }, 5);
    expect(c.unansweredByBoundary).toBe(false);

    // Owner edits the Price finding; refreshing Delivery (W2) leaves Price untouched and protects owner edits if W1 refreshes.
    c = editCampaignFinding(c, 0, "Price is $120 net (owner verified)", 6);
    expect(c.findings[0]?.ownerEdited).toBe(true);
    expect(c.findings[0]?.previousVersions).toHaveLength(1);

    const refW2 = refreshDependentFindings(c, "W2", "Delivery is Monday", 7);
    expect(refW2.updatedCount).toBe(1);
    expect(refW2.untouchedCount).toBe(1);
    expect(refW2.campaign.findings[0]?.text).toBe("Price is $120 net (owner verified)");
    expect(refW2.campaign.findings[1]?.text).toBe("Delivery is Monday");
    expect(refW2.campaign.findings[1]?.previousVersions?.[0]?.text).toBe("Delivery is Friday");

    // Attempting to refresh W1 MUST NOT overwrite the owner's edit!
    const refW1 = refreshDependentFindings(refW2.campaign, "W1", "Price is $125", 8);
    expect(refW1.protectedOwnerEdits).toBe(1);
    expect(refW1.campaign.findings[0]?.text).toBe("Price is $120 net (owner verified)");
    expect(refW1.campaign.findings[0]?.suggestedUpdate).toBe("Price is $125");
  });

  it("11 & 12: archives large successful outputs first, restores host essentials, retires rules selectively, and detects conflicts", () => {
    const dir = tempDir();
    const t = "t-c1";
    const r1 = recordExplicitDecision(dir, t, { kind: "constraint", text: "Use revision A for window schedule." }, 1);
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;

    const replaced = replaceThreadDecision(dir, t, {
      replacesId: r1.record.id,
      kind: "constraint",
      text: "Use revision B for window schedule.",
      affectedWorkers: ["builder", "qa"],
      dependentSteps: ["update-schedule"],
      allSteps: ["update-schedule", "format-intro"],
    }, 2);
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    expect(replaced.retired.active).toBe(false);
    expect(replaced.replacement.replacesId).toBe(r1.record.id);
    expect(replaced.heldSteps).toEqual(["update-schedule"]);
    expect(replaced.continuingSteps).toEqual(["format-intro"]);

    const acked = acknowledgeThreadDecision(dir, t, replaced.replacement.id, "qa");
    expect(acked?.acknowledgedBy).toEqual(["qa"]);

    // Add a conflicting active rule -> conflict detector surfaces it for the owner!
    recordExplicitDecision(dir, t, { kind: "constraint", text: "Leave draft unsent." }, 3);
    recordExplicitDecision(dir, t, { kind: "constraint", text: "Always send draft automatically." }, 4);
    const conflicts = detectDecisionConflicts(buildWorkerIntentContext(dir, t).records);
    expect(conflicts.length).toBeGreaterThanOrEqual(1);

    // Proposal 11 safe compression: archive large ok output first, keep error & recent intact, restore host essentials.
    const compressed = compressContextSafely({
      items: [
        { id: "out-big", kind: "tool-output", ok: true, text: "x".repeat(1200), at: 1 },
        { id: "err-1", kind: "error", ok: false, text: "Import failed: stale cache row", at: 2 },
        { id: "recent-1", kind: "message", ok: true, text: "Check revision B", at: 3 },
      ],
      hostState: {
        latestRequest: "Update draft to Monday and leave unsent",
        taskStates: [{ id: "job-1", label: "Quote update", status: "running" }],
        outstandingDecisions: buildWorkerIntentContext(dir, t).active,
        authorizedEvidenceRefs: [{ id: "W2", label: "supplier-b.pdf", version: "v2", location: "row 18" }],
      },
      largeOutputThresholdChars: 500,
      keepRecentCount: 1,
    });
    expect(compressed.archivedOutputs).toHaveLength(1);
    expect(compressed.archivedOutputs[0]?.id).toBe("out-big");
    expect(compressed.keptItems.find((i) => i.id === "err-1")?.text).toContain("stale cache row");
    expect(compressed.restoredFromHost.latestRequest).toContain("leave unsent");
    expect(compressed.restoredFromHost.authorizedEvidenceRefs).toHaveLength(1);
  });

  it("14, 15, 16: loads guidance by file/task, shows honest pre-dispatch manifest, and enforces layered policy limits", () => {
    const rules = [
      { id: "a11y", title: "Accessibility", content: "Check keyboard focus and contrast.", matchPaths: ["*.tsx", "kerr-ui/**"], matchTasks: ["ui"] },
      { id: "sql", title: "SQL hygiene", content: "Use parameterized queries.", matchPaths: ["*.sql"], matchTasks: ["database"] },
    ];
    const uiJob = resolveConditionalGuidance({ baseRulesText: "Base AGENTS.md", rules, files: ["kerr-ui/Composer.tsx"], task: "ui" });
    expect(uiJob.baseActive).toBe(true);
    expect(uiJob.activeRules.map((r) => r.id)).toEqual(["a11y"]);
    expect(uiJob.unloadedRuleIds).toEqual(["sql"]);

    // Switching jobs unloads UI guidance cleanly.
    const dbJob = resolveConditionalGuidance({ baseRulesText: "Base AGENTS.md", rules, files: ["migrations/01.sql"], task: "database" });
    expect(dbJob.activeRules.map((r) => r.id)).toEqual(["sql"]);
    expect(dbJob.unloadedRuleIds).toEqual(["a11y"]);

    const manifest = buildPreDispatchManifest({
      rules: [{ id: "base", label: "AGENTS.md", why: "Project rules", required: true, knownBytes: 420, knownTokens: null }],
      tools: [{ id: "data", label: "Data", why: "2 workbooks attached", required: false, knownBytes: null, knownTokens: null }],
      sources: [{ id: "W1", label: "sheet-b.pdf", why: "Cited by delivery claim", required: false, knownBytes: 800, knownTokens: 210 }],
    });
    expect(manifest.totalKnownBytes).toBe(1220);
    expect(manifest.totalKnownTokens).toBe(210);
    expect(manifest.unknownSizeCount).toBe(1);
    expect(manifest.tools[0]?.removable).toBe(true);
    expect(manifest.rules[0]?.removable).toBe(false);

    const policies = explainBlockedChoices(
      [
        { id: "cloud-email", label: "Cloud Email", cloud: true, visibleInUi: true, suggested: true },
        { id: "local-data", label: "Local Data", cloud: false, visibleInUi: true },
      ],
      [{ layer: "device", allowCloudTools: false, reason: "Device policy limits this machine to local use." }],
    );
    expect(policies[0]?.allowed).toBe(false);
    expect(policies[0]?.blockedBy).toBe("device");
    expect(policies[0]?.permissionGrantedByVisibility).toBe(false);
    expect(policies[1]?.allowed).toBe(true);
  });
});

describe("Phase C Wave C2: Acceptance tests for Pages 7, 8, 9, and 10", () => {
  it("Page 7 acceptance test (17-20): isolated drafts, canceled capture, project switch -> zero unintended attachments/uploads/sends", () => {
    const dir = tempDir();
    upsertQuestionDraft(dir, { projectId: "proj-a", jobId: "j1", questionId: "q1", text: "Reply to Q1" }, 1);
    upsertQuestionDraft(dir, { projectId: "proj-a", jobId: "j1", questionId: "q2", text: "Reply to Q2" }, 2);
    upsertQuestionDraft(dir, { projectId: "proj-a", jobId: "j1", questionId: "q3", text: "Third draft open", skip: true }, 3);

    const preview = startWindowCapturePreview(dir, {
      projectId: "proj-a",
      jobId: "j1",
      questionId: "q1",
      windowTitle: "Report PDF",
      imageRef: "capture-1.png",
      rawAccessibilityText: "Account secret: 12345; Delivery: Friday",
      includeAccessibilityText: true,
    }, 4);
    expect(preview.continuous).toBe(false);

    const edited = editWindowCapturePreview(dir, preview.id, {
      crop: { x: 10, y: 20, width: 300, height: 150 },
      maskedTextPatterns: ["12345"],
    });
    expect(edited?.accessibilityText).toContain("[REDACTED]");
    expect(edited?.accessibilityText).not.toContain("12345");

    // Cancel capture and switch project -> zero attachments leaked, zero uploads, zero sends.
    expect(cancelWindowCapture(dir, preview.id).discarded).toBe(true);
    const afterSwitch = switchCaptureProject(dir, "proj-b");
    expect(afterSwitch.activeProjectId).toBe("proj-b");
    const k1 = draftKey("proj-a", "q1", { jobId: "j1" });
    const k2 = draftKey("proj-a", "q2", { jobId: "j1" });
    const k3 = draftKey("proj-a", "q3", { jobId: "j1" });
    expect(afterSwitch.drafts[k1]?.attachments).toHaveLength(0);
    expect(afterSwitch.drafts[k2]?.attachments).toHaveLength(0);
    expect(afterSwitch.drafts[k3]?.status).toBe("unresolved");
    expect(afterSwitch.uploadCount).toBe(0);
    expect(afterSwitch.sentLog).toHaveLength(0);

    // Dictation creates visible editable instruction without interrupting worker.
    setMicState(dir, "dictating");
    expect(readCaptureState(dir).micState).toBe("dictating");
    const dict = createDictationInstruction(dir, { workerId: "builder", transcript: "Update delivery date to Monday" }, 5);
    expect(dict.dictation.editableInstruction).toBe("Update delivery date to Monday");
    expect(dict.dictation.sent).toBe(false);
    expect(dict.micState).toBe("idle");
  });

  it("Page 8 acceptance test (21-24): rejects healthy-service theory, reproduces timing issue, passes clean rerun, leaves unrelated repo untouched", () => {
    const dir = tempDir();
    const act = saveProjectAction(dir, {
      projectId: "web-app",
      kind: "load-fixture",
      label: "Seed late first paint",
      command: "node scripts/seed.mjs",
      windowsCommand: "node scripts\\seed.mjs",
      host: "127.0.0.1",
      folder: "C:\\repos\\web-app",
      expectedOutput: "fixture ready",
    }, 1);
    expect(act.requiresReviewBeforeRun).toBe(true);
    expect(reviewProjectAction(dir, act.id, 2)?.requiresReviewBeforeRun).toBe(false);

    const inv = createDebugInvestigation(dir, {
      projectId: "web-app",
      title: "Why does the preview go blank?",
      fixtureId: "late-first-paint",
      hypotheses: [
        { id: "A", title: "Service down", disprovingSignal: "HTTP 200 healthy" },
        { id: "B", title: "First paint late", disprovingSignal: "paint <= 50ms" },
      ],
      linkedRepos: [
        { id: "client", role: "client", path: "C:\\repos\\client", baseCommit: "abc", worktree: "wt-client", checkCommand: "vitest" },
        { id: "service", role: "service", path: "C:\\repos\\service", baseCommit: "def", worktree: "wt-service", checkCommand: "vitest" },
        { id: "unrelated", role: "shared", path: "C:\\repos\\unrelated", baseCommit: "999", worktree: "wt-unrelated", checkCommand: "vitest" },
      ],
    }, 3);

    const evaluated = evaluateFixtureObservations(dir, inv.id, {
      reproduced: true,
      smallestFailingCase: "preview blank when hydration delays > 400ms",
      observations: [
        { hypothesisId: "A", signal: "Health check returned HTTP 200 healthy" },
        { hypothesisId: "B", signal: "First paint arrived at 640ms", confirmed: true },
      ],
    }, 4);
    expect(evaluated?.hypotheses.find((h) => h.id === "A")?.status).toBe("ruled-out");
    expect(evaluated?.hypotheses.find((h) => h.id === "B")?.status).toBe("supported");

    const compared = compareBeforeAndAfterReplay(dir, inv.id, {
      beforeEvents: [
        { seq: 1, atMs: 10, name: "health", detail: "200 ok" },
        { seq: 2, atMs: 640, name: "first-paint", detail: "blank timeout" },
      ],
      afterEvents: [
        { seq: 1, atMs: 10, name: "health", detail: "200 ok" },
        { seq: 2, atMs: 42, name: "first-paint", detail: "rendered" },
      ],
      passedBefore: false,
      passedAfter: true,
      temporaryLogsRemoved: true,
      cleanRerunEvents: [
        { seq: 1, atMs: 10, name: "health", detail: "200 ok" },
        { seq: 2, atMs: 40, name: "first-paint", detail: "rendered" },
      ],
      cleanRerunPassed: true,
    }, 5);
    expect(compared?.comparison.firstDifferingEvent?.seq).toBe(2);
    expect(compared?.comparison.timingChangedAfterCleanup).toBe(false);
    expect(compared?.investigation.status).toBe("resolved");

    updateLinkedRepoStatus(dir, inv.id, "client", { touched: true, checksPassed: true, reviewStatus: "approved" }, true, 6);
    const finalInv = updateLinkedRepoStatus(dir, inv.id, "service", { touched: false, checksPassed: true }, true, 7)!;
    expect(finalInv.linkedRepos.find((r) => r.id === "unrelated")?.touched).toBe(false);
    expect(finalInv.contractCheckPassed).toBe(true);
  });

  it("Page 9 acceptance test (25-28): batch edit 3 paragraphs, manual edit middle, safe undo keeps manual text and restores others; fork leaves draft intact", () => {
    const dir = tempDir();
    const draft = createReviewDraft(dir, {
      id: "doc-1",
      paragraphs: ["Opening original.", "Middle original.", "Closing original."],
      pendingCommentIds: ["c1", "c2"],
    }, 1);

    // Private fork leaves shared draft completely intact.
    const forked = forkCommentChain(dir, {
      draftId: draft.id,
      commentId: "c1",
      selection: { id: "s0", start: 0, end: 0, label: "Opening" },
      discussion: ["Make this warmer?"],
      proposedText: "Alternative opening.",
    }, 2);
    expect(forked.ok).toBe(true);
    expect(readReviewState(dir).drafts[draft.id]?.paragraphs[0]).toBe("Opening original.");

    // Apply batch edit across all 3 paragraphs.
    const batch = createMultiSelectionEdit(dir, {
      draftId: draft.id,
      instruction: "Use plain language",
      selections: [
        { selection: { id: "p0", start: 0, end: 0, label: "P1" }, afterText: "Opening plain." },
        { selection: { id: "p1", start: 1, end: 1, label: "P2" }, afterText: "Middle plain." },
        { selection: { id: "p2", start: 2, end: 2, label: "P3" }, afterText: "Closing plain." },
      ],
    }, 3);
    expect(batch.ok && !batch.blockedByOverlap).toBe(true);
    if (!batch.ok) return;
    applySelectionDecisions(dir, batch.operation.id, {}, 4);

    // Owner manually rewrites the middle paragraph!
    manualEditParagraph(dir, draft.id, 1, "Middle hand-written by Emilio.", 5);

    // Preview & apply safe undo: keep manual text on middle, restore P1 & P3!
    const preview = previewSafeUndo(dir, batch.operation.id);
    expect(preview?.collisions).toHaveLength(1);
    expect(preview?.collisions[0]?.index).toBe(1);
    const undone = applySafeUndo(dir, batch.operation.id, 6);
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    expect(undone.draft.paragraphs).toEqual([
      "Opening original.",
      "Middle hand-written by Emilio.",
      "Closing original.",
    ]);

    // Editable queue: claimed task is NEVER reported as unsent!
    const q1 = enqueueInstruction(dir, "job-1", "Check row 18", 7);
    expect(nextUnreadQueuedJob(dir)?.id).toBe(q1.id);
    claimQueuedInstruction(dir, q1.id, "builder-1", 8);
    const recalled = recallOrCorrectLastInstruction(dir);
    expect(recalled.action).toBe("active-needs-correction");
    expect(recalled.reportedAsUnsent).toBe(false);
    expect(recalled.item?.claimedBy).toBe("builder-1");
  });

  it("Page 10 acceptance test (29-32): QA asks disconnected builder & replays -> 1 record, 1 timeout, 0 extra workers, 0 lead change, reconnects cleanly", () => {
    const dir = tempDir();
    setWorkerConnection(dir, "builder-1", false);

    const first = askWorkerDirectly(dir, {
      jobId: "job-quote",
      leadId: "lead-1",
      senderId: "qa-1",
      recipientId: "builder-1",
      question: "Which revision did the preview use?",
      idempotencyKey: "qa-preview-rev-1",
    }, 10);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.timedOut).toBe(true);
    expect(first.record.status).toBe("timed-out-to-lead");
    expect(first.record.escalatedToLead).toBe("lead-1");
    expect(first.record.extraWorkersSpawned).toBe(0);
    expect(first.record.leadChanged).toBe(false);

    // Replay the exact request -> deduplicated to the SAME 1 record!
    const replayed = askWorkerDirectly(dir, {
      jobId: "job-quote",
      leadId: "lead-1",
      senderId: "qa-1",
      recipientId: "builder-1",
      question: "Which revision did the preview use?",
      idempotencyKey: "qa-preview-rev-1",
    }, 11);
    expect(replayed.ok && replayed.deduplicated).toBe(true);
    expect(readDelegationState(dir).directQuestions).toHaveLength(1);

    // Circular follow-up from builder back to QA on same job is blocked.
    const circular = askWorkerDirectly(dir, {
      jobId: "job-quote",
      leadId: "lead-1",
      senderId: "builder-1",
      recipientId: "qa-1",
      question: "Can you check again?",
    }, 12);
    expect(circular.ok).toBe(false);

    // Reconnect builder to the same task & attach answer.
    const answered = answerDirectWorkerQuestion(dir, first.record.id, "Preview cached revision A before sheet B arrived.");
    expect(answered?.status).toBe("answered");

    // Advisor opinion, save-for-later discovery (0 work launched), and reserved handoff at cap (no budget extension).
    const adv = requestAdvisorOpinion(dir, {
      jobId: "job-quote", leadId: "lead-1", advisorId: "reviewer-1",
      question: "Should we patch cache key?", allowedEvidence: ["import.ts"],
    }, 13);
    expect(adv.readOnly).toBe(true);
    expect(adv.noNewWorkers).toBe(true);

    const disc = recordDiscoveryProposal(dir, {
      sourceJobId: "job-quote", title: "Clean legacy importer", extraScope: "2 files", extraCostEstimate: "5 min", disposition: "save-for-later",
    }, 14);
    expect(disc.launchedWork).toBe(false);

    const cap = evaluateReservedHandoffBudget(dir, {
      jobId: "job-quote", workerId: "builder-1", budgetTurns: 5, usedTurns: 5,
      completedSteps: ["reproduced"], unresolvedFacts: ["restart check"], resumptionPoint: "import.ts:44",
    }, 15);
    expect(cap.status).toBe("incomplete");
    expect(cap.budgetExtended).toBe(false);
  });
});

describe("Phase C Wave C3: Acceptance tests for Pages 11 & 12", () => {
  it("Page 11 acceptance test (33-36): 8 identical checks + 1 new item + 1 unavailable source -> 1 drafting call, 1 failure, 0 duplicates after restart, 0 preview deliveries", () => {
    const dir = tempDir();
    // Seed initial baseline for 8 quiet sources + 1 source that will later fail.
    const quietIds = Array.from({ length: 8 }, (_, i) => `src-quiet-${i + 1}`);
    runQuietRoutineCheck(dir, "daily-supplier", [
      ...quietIds.map((id) => ({ sourceId: id, ok: true, position: "pos-1", relevantFields: { date: "Friday" }, summaryValue: "Friday" })),
      { sourceId: "src-flaky", ok: true, position: "pos-flaky-1", relevantFields: { stock: "ok" }, summaryValue: "ok" },
    ], { now: 100 });

    // Replay: 8 identical checks + 1 genuinely new item + 1 unavailable source.
    const run = runQuietRoutineCheck(dir, "daily-supplier", [
      ...quietIds.map((id) => ({ sourceId: id, ok: true, position: "pos-1", relevantFields: { date: "Friday" }, summaryValue: "Friday" })),
      { sourceId: "src-new", ok: true, position: "pos-new-1", relevantFields: { date: "Monday" }, summaryValue: "Monday" },
      { sourceId: "src-flaky", ok: false, error: "503 supplier portal down" },
    ], { now: 200 });

    expect(run.unchangedCount).toBe(8);
    expect(run.changedCount).toBe(1);
    expect(run.failedCount).toBe(1);
    expect(run.draftingCalls).toBe(1);
    expect(run.failedSources[0]).toMatchObject({ sourceId: "src-flaky", stale: true, lastSuccessfulValue: "ok" });
    // Cursor for failed read MUST NOT be overwritten!
    expect(readRoutinesPilotStore(dir).cursors["daily-supplier"]?.["src-flaky"]?.lastPosition).toBe("pos-flaky-1");

    // Re-running the exact same item after a restart produces ZERO duplicate drafting calls!
    const afterRestart = runQuietRoutineCheck(dir, "daily-supplier", [
      { sourceId: "src-new", ok: true, position: "pos-new-1", relevantFields: { date: "Monday" }, summaryValue: "Monday" },
    ], { now: 300 });
    expect(afterRestart.draftingCalls).toBe(0);
    expect(afterRestart.quietReceipt).toBe(true);

    // Schedule/destination change requires separate approval.
    const pendingApproval = updateRoutineScheduleDestination(dir, { routineId: "daily-supplier", schedule: "0 8 * * *", destination: "email:team" });
    expect(pendingApproval.requiresApproval).toBe(true);

    // Field guide refreshes only changed sections and protects owner notes.
    syncProjectFieldGuide(dir, "proj-1", [
      { id: "arch", title: "Architecture", linkedFiles: ["a.ts"], fileContents: { "a.ts": "v1" }, generatedContent: "Arch v1", ownerNotes: "Keep local Ollama port 11434." },
      { id: "setup", title: "Setup", linkedFiles: ["b.ts"], fileContents: { "b.ts": "v1" }, generatedContent: "Setup v1" },
    ], 400);
    const guideUpdate = syncProjectFieldGuide(dir, "proj-1", [
      { id: "arch", title: "Architecture", linkedFiles: ["a.ts"], fileContents: { "a.ts": "v2" }, generatedContent: "Arch v2" },
      { id: "setup", title: "Setup", linkedFiles: ["b.ts"], fileContents: { "b.ts": "v1" }, generatedContent: "Setup v1" },
    ], 500);
    expect(guideUpdate.refreshedSectionIds).toEqual(["arch"]);
    expect(guideUpdate.untouchedSectionIds).toEqual(["setup"]);
    expect(guideUpdate.guide.sections[0]?.ownerNotes).toBe("Keep local Ollama port 11434.");

    // Preview on past events triggers ZERO real deliveries!
    const preview = previewRoutineOnPastEvents(
      [
        { id: "e1", summary: "Sheet B Monday", severity: "normal", tags: ["delivery"], fingerprint: "fp1" },
        { id: "e2", summary: "Duplicate sheet B", severity: "normal", tags: ["delivery"], fingerprint: "fp1" },
        { id: "e3", summary: "Portal timeout", severity: "exception", tags: ["error"], fingerprint: "fp2" },
      ],
      { includeTags: ["delivery", "error"] },
      { includeTags: ["delivery"] },
    );
    expect(preview.realDeliveries).toBe(0);
    expect(preview.missedExceptions).toEqual(["e3"]);
    expect(preview.suppressed).toContain("e2");
  });

  it("Page 12 acceptance test (37-40): only idle worker may park; focus restores across screens; zero further desktop input after takeover", () => {
    const dir = tempDir();
    // 37: Plain-language data-only layout preview saved per screen size + reset.
    const layout = describeLayoutFromText("show the draft beside its sources, brain hidden", "wide", { reducedMotion: true });
    expect(layout.executable).toBe(false);
    expect(layout.panes.find((p) => p.id === "draft")?.slot).toBe("left");
    expect(layout.panes.find((p) => p.id === "sources")?.slot).toBe("right");
    expect(layout.panes.find((p) => p.id === "brain")?.slot).toBe("hidden");
    saveWorkspaceLayout(dir, layout);
    expect(resetWorkspaceLayout(dir, "wide").panes.some((p) => p.id === "chat")).toBe(true);

    // 39: Build beside idle worker and unanswered question -> ONLY idle worker may park!
    const parked = parkEligibleSessions(dir, [
      { sessionId: "s-build", label: "Build", state: "running", hidden: true, resumeSupported: true, runningProcesses: 1, activePreview: false, pendingQuestions: 0, estimatedMemoryMb: 400, estimatedReopenMs: 200 },
      { sessionId: "s-idle", label: "Idle worker", state: "idle", hidden: true, resumeSupported: true, runningProcesses: 0, activePreview: false, pendingQuestions: 0, estimatedMemoryMb: 280, estimatedReopenMs: 180 },
      { sessionId: "s-question", label: "Pending Q", state: "idle", hidden: true, resumeSupported: true, runningProcesses: 0, activePreview: false, pendingQuestions: 1, estimatedMemoryMb: 210, estimatedReopenMs: 150 },
    ]);
    expect(parked.parkedIds).toEqual(["s-idle"]);
    expect(parked.totalSavedMemoryMb).toBe(280);

    // 38 & 40: Save focus, interrupt desktop control on user takeover -> restore focus & block ALL further input!
    pushFocusBookmark(dir, { view: "review", controlId: "draft-editor", selectionStart: 12, selectionEnd: 28, scrollTop: 340 }, 10);
    const notif = partitionWorkspaceNotifications([
      { id: "n1", priority: "low", title: "Background index done", at: 1 },
      { id: "n2", priority: "urgent-failure", title: "Desktop takeover paused", at: 2 },
    ], true);
    expect(notif.visibleNow.map((n) => n.id)).toEqual(["n2"]);
    expect(notif.batched.map((n) => n.id)).toEqual(["n1"]);

    startDesktopControl(dir, { targetWindow: "Kerr Preview", inputOwner: "qa-bot", stopShortcut: "Ctrl+Alt+Esc", testWorkspace: "C:\\sandbox" }, 11);
    expect(authorizeDesktopInput(dir, { activeWindow: "Kerr Preview", action: "click" }, 12).allowed).toBe(true);

    interruptDesktopControl(dir, "user-takeover", undefined, 13);
    const blocked = authorizeDesktopInput(dir, { activeWindow: "Kerr Preview", action: "type" }, 14);
    expect(blocked.allowed).toBe(false);
    expect(blocked.session?.blockedInputsAfterTakeover).toBe(1);

    const restoredFocus = popFocusBookmark(dir);
    expect(restoredFocus).toMatchObject({ view: "review", controlId: "draft-editor", selectionStart: 12, selectionEnd: 28, scrollTop: 340 });
  });
});

describe("Phase C Page 14 End-to-End Walkthrough & Pilot HTTP routes", () => {
  it("runs the full 6-step Page 14 journey and enforces admin-scope + pilot feature switches", async () => {
    const dir = tempDir();
    const jobId = "quote-report-job";

    // Step 1 (Capture): owner previews cropped report screenshot and stages into existing job (zero sends/uploads).
    const cap = startWindowCapturePreview(dir, {
      projectId: "quotes", jobId, questionId: "delivery-date",
      windowTitle: "Report preview - Friday", imageRef: "friday-crop.png",
      rawAccessibilityText: "Delivery date: Friday", includeAccessibilityText: false,
    }, 1);
    editWindowCapturePreview(dir, cap.id, { crop: { x: 0, y: 0, width: 400, height: 120 } });
    const staged = commitWindowCaptureToDraft(dir, cap.id, 2);
    expect(staged.ok).toBe(true);
    expect(readCaptureState(dir).sentLog).toHaveLength(0);
    stageWindowsShare(dir, {
      projectId: "quotes", jobId, questionId: "delivery-date", kind: "selection", label: "Request",
      content: "Find out why this report still says Friday. Update the draft, keep my opening paragraph and leave it unsent.",
    }, 3);

    // Step 2 (Check the source): sheet B says Monday; price came from sheet A -> ONLY delivery needs review.
    let camp = createCampaign({ id: "camp-p14", question: "Confirm delivery date", now: 4 });
    camp = advanceCampaign(camp, {
      addQuestions: [],
      sources: [
        { url: "https://vendor.test/price-a.pdf", title: "Price sheet A", version: "v1" },
        { url: "https://vendor.test/sheet-b.pdf", title: "Supplier sheet B", version: "v1" },
      ],
      findings: [],
      claims: [
        { text: "Unit price is $120", sourceUrls: ["https://vendor.test/price-a.pdf"], kind: "direct" },
        { text: "Delivery is Friday", sourceUrls: ["https://vendor.test/sheet-b.pdf"], kind: "direct" },
      ],
    }, 5);
    const withdrawn = withdrawCampaignSource(camp, { sourceId: "W2", reason: "Superseded by Monday sheet B v2" }, 6);
    expect(withdrawn.campaign.findings[0]?.status).toBe("supported");
    expect(withdrawn.campaign.findings[1]?.status).toBe("unsupported");

    // Step 3 (Preserve intent): both pins ("keep opening", "leave unsent") survive + source diff shows Friday -> Monday.
    syncThreadDecisions(dir, jobId, [
      { id: "u1", role: "user", text: "Keep my opening paragraph unchanged. Leave the draft unsent. Do not send the report.", at: 7 },
    ]);
    expect(checkCancelledAction(dir, jobId, "send the report").cancelled).toBe(true);
    const p1 = deliverPacket(dir, {
      from: "lead", to: "qa", thread: jobId, scope: "Update delivery date",
      constraints: ["Keep my opening paragraph unchanged."], pinned: ["Leave the draft unsent."], source: "Delivery: Friday (sheet B v1)",
    }, ["lead", "qa"], 8);
    const p2 = deliverPacket(dir, {
      from: "lead", to: "qa", thread: jobId, scope: "Update delivery date",
      constraints: ["Keep my opening paragraph unchanged."], pinned: ["Leave the draft unsent."], source: "Delivery: Monday (sheet B v2)",
    }, ["lead", "qa"], 9);
    expect(p1.ok && p2.ok).toBe(true);
    if (!p2.ok) return;
    const allP = readPackets(dir);
    expect(diffPackets(previousPacket(allP, p2.packet), p2.packet).source).toMatchObject({
      before: "Delivery: Friday (sheet B v1)",
      after: "Delivery: Monday (sheet B v2)",
    });

    // Step 4 (Find the cause): QA replays in fixture -> confirms cached row & clean restart pass.
    const dbg = createDebugInvestigation(dir, {
      projectId: "quotes", title: "Report still says Friday", fixtureId: "import-cache",
      hypotheses: [{ id: "cache", title: "Cached row survived revision", disprovingSignal: "row refreshed" }],
    }, 10);
    evaluateFixtureObservations(dir, dbg.id, {
      reproduced: true,
      smallestFailingCase: "import kept cached Friday row after sheet B v2",
      observations: [{ hypothesisId: "cache", signal: "stale row persisted across restart", confirmed: true }],
    }, 11);
    const replay = compareBeforeAndAfterReplay(dir, dbg.id, {
      beforeEvents: [{ seq: 1, atMs: 12, name: "import", detail: "cached Friday" }],
      afterEvents: [{ seq: 1, atMs: 12, name: "import", detail: "Monday persisted after restart" }],
      passedBefore: false, passedAfter: true, temporaryLogsRemoved: true, cleanRerunPassed: true,
    }, 12);
    expect(replay?.investigation.status).toBe("resolved");

    // Step 5 (Ask once): reviewer asks builder which revision preview used -> lead stays in control.
    const qaAsk = askWorkerDirectly(dir, {
      jobId, leadId: "lead", senderId: "qa", recipientId: "builder", question: "Which revision did the preview use?",
    }, 13);
    expect(qaAsk.ok).toBe(true);
    if (!qaAsk.ok) return;
    const qaAns = answerDirectWorkerQuestion(dir, qaAsk.record.id, "Preview read cached sheet B v1.");
    expect(qaAns?.status).toBe("answered");
    expect(qaAns?.leadChanged).toBe(false);

    // Step 6 (Review the edit): owner accepts ONLY the Monday sentence; original opening stays unchanged!
    const reportDraft = createReviewDraft(dir, {
      id: "report-1",
      paragraphs: ["Opening paragraph written by owner.", "Delivery is scheduled for Friday."],
    }, 14);
    const edit = createMultiSelectionEdit(dir, {
      draftId: reportDraft.id,
      instruction: "Update delivery date to Monday",
      selections: [
        { selection: { id: "s1", start: 0, end: 0, label: "Opening" }, afterText: "Rewritten opening." },
        { selection: { id: "s2", start: 1, end: 1, label: "Delivery" }, afterText: "Delivery is scheduled for Monday." },
      ],
    }, 15);
    expect(edit.ok).toBe(true);
    if (!edit.ok) return;
    const applied = applySelectionDecisions(dir, edit.operation.id, {
      "chg-1": { decision: "discard" },
      "chg-2": { decision: "keep" },
    }, 16);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.draft.paragraphs).toEqual([
      "Opening paragraph written by owner.",
      "Delivery is scheduled for Monday.",
    ]);

    // S3: Pilot feature switches default to OFF; explicit choices persist across restart; disabled routes return HTTP 403 before mutation.
    const initialFlags = readPilotFlags(dir);
    expect(Object.values(initialFlags).every((value) => value === false)).toBe(true);
    expect(initialFlags.quietRoutines).toBe(false);

    const route = createKerrPilotRoutes(dir);
    const denied = makeRouteCtx("/api/kerr/pilot/flags", "GET", undefined, ["client"]);
    await route(denied.context);
    expect(denied.sent.status).toBe(403);

    // Every optional pilot mutation returns 403 when disabled BEFORE mutating state.
    const disabledChecks: Array<{ path: string; body: Record<string, unknown>; flag: keyof typeof initialFlags }> = [
      { path: "/api/kerr/pilot/context", body: { action: "compress", items: [], hostState: {} }, flag: "hostContextRestore" },
      { path: "/api/kerr/pilot/context", body: { action: "replace-decision", threadId: "t1", replacesId: "d1", text: "x" }, flag: "explicitRuleRetirement" },
      { path: "/api/kerr/pilot/context", body: { action: "guidance", files: [], task: "ui" }, flag: "conditionalGuidance" },
      { path: "/api/kerr/pilot/context", body: { action: "manifest" }, flag: "preDispatchManifest" },
      { path: "/api/kerr/pilot/context", body: { action: "policy-limits", tools: [], layers: [] }, flag: "policyLimitsExplain" },
      { path: "/api/kerr/pilot/capture", body: { action: "stage-share", label: "x" }, flag: "windowsCapture" },
      { path: "/api/kerr/pilot/debug", body: { action: "create-investigation", title: "bug" }, flag: "debugFixtures" },
      { path: "/api/kerr/pilot/review", body: { action: "create-draft", paragraphs: ["p"] }, flag: "selectiveReviewUndo" },
      { path: "/api/kerr/pilot/delegation", body: { action: "advisor", jobId: "j1", leadId: "l", advisorId: "a", question: "q" }, flag: "specialistDelegation" },
      { path: "/api/kerr/pilot/routines", body: { action: "quiet-check", routineId: "r1", checks: [] }, flag: "quietRoutines" },
      { path: "/api/kerr/pilot/routines", body: { action: "sync-field-guide", projectId: "p1", sections: [] }, flag: "fieldGuideRefresh" },
      { path: "/api/kerr/pilot/workspace", body: { action: "reset-layout", screenSize: "wide" }, flag: "workspaceLayouts" },
      { path: "/api/kerr/pilot/workspace", body: { action: "start-desktop-control", targetWindow: "App", inputOwner: "bot" }, flag: "desktopControlGuard" },
      { path: "/api/kerr/pilot/trials", body: { action: "ablation", contract: { model: "m" }, baseline: {}, variantA: {}, variantB: {}, variantAB: {} }, flag: "offlineLearningTrials" },
    ];
    for (const check of disabledChecks) {
      const ctx = makeRouteCtx(check.path, "POST", check.body);
      await route(ctx.context);
      expect(ctx.sent.status, `disabled ${check.flag} on ${check.path}`).toBe(403);
      expect(ctx.sent.body.feature).toBe(check.flag);
    }

    // Read-only history, interruption/pause, cancellation, rollback, and core safeguards remain available while disabled!
    for (const allowedCall of [
      makeRouteCtx("/api/kerr/pilot/workspace", "GET"),
      makeRouteCtx("/api/kerr/pilot/capture", "GET"),
      makeRouteCtx("/api/kerr/pilot/capture", "POST", { action: "cancel-capture", captureId: "missing" }),
      makeRouteCtx("/api/kerr/pilot/review", "POST", { action: "recall-or-correct" }),
      makeRouteCtx("/api/kerr/pilot/workspace", "POST", { action: "authorize-desktop-input", activeWindow: "Any", actionName: "click" }),
      makeRouteCtx("/api/kerr/pilot/context", "POST", { action: "conflicts", threadId: jobId }),
    ]) {
      await route(allowedCall.context);
      expect(allowedCall.sent.status).toBe(200);
    }

    // Enable, simulate restart (fresh route instance), verify active, then disable & restart -> returns 403 again!
    expect(updatePilotFlags(dir, { workspaceLayouts: true, quietRoutines: true, aaSelfCheck: true, costAttribution: true, researchBoundaries: true, selectiveClaimRefresh: true }).workspaceLayouts).toBe(true);
    const restartedRoute = createKerrPilotRoutes(dir);
    const enabledFlags = makeRouteCtx("/api/kerr/pilot/flags", "GET");
    await restartedRoute(enabledFlags.context);
    expect(enabledFlags.sent.status).toBe(200);
    expect(enabledFlags.sent.body.flags.workspaceLayouts).toBe(true);
    expect(enabledFlags.sent.body.flags.aaSelfCheck).toBe(true);

    const enabledReset = makeRouteCtx("/api/kerr/pilot/workspace", "POST", { action: "reset-layout", screenSize: "wide" });
    await restartedRoute(enabledReset.context);
    expect(enabledReset.sent.status).toBe(200);

    updatePilotFlags(dir, { workspaceLayouts: false });
    const afterDisableRestart = createKerrPilotRoutes(dir);
    const rejectedReset = makeRouteCtx("/api/kerr/pilot/workspace", "POST", { action: "reset-layout", screenSize: "wide" });
    await afterDisableRestart(rejectedReset.context);
    expect(rejectedReset.sent.status).toBe(403);
  });

  it("21–24: executes real delayed-render fixture replay on host, rejects screen-supplied passes & broken candidates, and keeps third repo untouched", async () => {
    const dir = tempDir();
    updatePilotFlags(dir, { debugFixtures: true });
    const route = createKerrPilotRoutes(dir);

    const beforeDir = join(dir, "rev-before");
    const afterDir = join(dir, "rev-after");
    const cleanDir = join(dir, "rev-clean");
    const thirdRepo = join(dir, "repo-third");
    mkdirSync(beforeDir, { recursive: true });
    mkdirSync(afterDir, { recursive: true });
    mkdirSync(cleanDir, { recursive: true });
    mkdirSync(thirdRepo, { recursive: true });

    // Real isolated Node fixture script: delayed first paint fails before, passes after & clean, broken candidate fails!
    writeFileSync(join(beforeDir, "repro.mjs"), `console.log("EVENT:1:10:service_health:200 ok"); console.log("EVENT:2:420:first_paint:delayed"); process.exit(1);\n`);
    writeFileSync(join(afterDir, "repro.mjs"), `console.log("EVENT:1:10:service_health:200 ok"); console.log("EVENT:2:35:first_paint:on_time"); process.exit(0);\n`);
    writeFileSync(join(cleanDir, "repro.mjs"), `console.log("EVENT:1:10:service_health:200 ok"); console.log("EVENT:2:38:first_paint:on_time"); process.exit(0);\n`);
    writeFileSync(join(cleanDir, "app.js"), `export const render = () => "clean";\n`);
    writeFileSync(join(thirdRepo, "untouched.txt"), "do not touch");

    // 21: Project action refuses unreviewed run, executes on Windows-compatible runner after review
    const act = saveProjectAction(dir, {
      projectId: "demo",
      kind: "run-checks",
      label: "Run repro",
      command: "node repro.mjs",
      windowsCommand: "node repro.mjs",
      host: "127.0.0.1",
      folder: cleanDir,
      expectedOutput: "on_time",
    });
    expect((await runSavedProjectAction(dir, act.id)).ok).toBe(false);
    reviewProjectAction(dir, act.id);
    const ran = await runSavedProjectAction(dir, act.id);
    expect(ran.ok).toBe(true);
    if (ran.ok) {
      expect(ran.result.exitCode).toBe(0);
      expect(ran.result.matchedExpectedOutput).toBe(true);
    }

    const inv = createDebugInvestigation(dir, {
      projectId: "demo",
      title: "Delayed first paint",
      fixtureId: "fix-paint",
      hypotheses: [{ id: "h1", title: "Service unhealthy", disprovingSignal: "200 ok" }],
      linkedRepos: [
        { id: "client", role: "client", path: afterDir, baseCommit: "abc", worktree: afterDir, checkCommand: "node repro.mjs" },
        { id: "service", role: "service", path: cleanDir, baseCommit: "def", worktree: cleanDir, checkCommand: "node repro.mjs" },
      ],
    });

    // 23: Screen-supplied pass payload WITHOUT host execution MUST be rejected with HTTP 400!
    const forgedReplay = makeRouteCtx("/api/kerr/pilot/debug", "POST", {
      action: "compare-replay",
      investigationId: inv.id,
      passedAfter: true,
      cleanRerunPassed: true,
    });
    await route(forgedReplay.context);
    expect(forgedReplay.sent.status).toBe(400);

    // Real host-executed replay: passes before=false, after=true, clean=true, first diff at event #2!
    const realReplay = await executeBeforeAndAfterReplay(dir, inv.id, {
      command: "node repro.mjs",
      beforeDir,
      afterDir,
      cleanDir,
      probeCheckFiles: ["app.js"],
    });
    expect(realReplay.ok).toBe(true);
    if (!realReplay.ok) return;
    expect(realReplay.comparison.runnerDerived).toBe(true);
    expect(realReplay.comparison.passedBefore).toBe(false);
    expect(realReplay.comparison.passedAfter).toBe(true);
    expect(realReplay.comparison.temporaryLogsRemoved).toBe(true);
    expect(realReplay.comparison.cleanRerunPassed).toBe(true);
    expect(realReplay.comparison.firstDifferingEvent?.seq).toBe(2);

    // Deliberately broken candidate (or leftover probe marker) MUST fail!
    writeFileSync(join(cleanDir, "app.js"), `// __KERR_TEMP_PROBE__\nexport const render = () => "dirty";\n`);
    const dirtyReplay = await executeBeforeAndAfterReplay(dir, inv.id, {
      command: "node repro.mjs",
      beforeDir,
      afterDir,
      cleanDir,
      probeCheckFiles: ["app.js"],
    });
    expect(dirtyReplay.ok && dirtyReplay.comparison.temporaryLogsRemoved).toBe(false);
    expect(dirtyReplay.ok && dirtyReplay.comparison.cleanRerunPassed).toBe(false);

    // 24: Linked repos execute independently; forced interface failure fails contractCheck; thirdRepo untouched!
    const linkedRes = await runLinkedReposChecks(dir, inv.id, {
      contractCommand: "node -e \"process.exit(1)\"",
      contractCwd: afterDir,
    });
    expect(linkedRes.ok).toBe(true);
    if (linkedRes.ok) {
      expect(linkedRes.investigation.linkedRepos.every((r) => r.checksPassed === true)).toBe(true);
      expect(linkedRes.investigation.contractCheckPassed).toBe(false);
    }
    expect(inv.linkedRepos.some((r) => r.path === thirdRepo)).toBe(false);
  });

  it("25–32: resolves inserted paragraphs before two identical ranges, races recall vs claim both ways, enforces read-only advisor & QA reconnect, and saves discovery/budget", async () => {
    const dir = tempDir();

    // 25 & 26: Insert paragraph BEFORE two identical ranges after preview -> stable paragraphId resolves unambiguously!
    const draft = createReviewDraft(dir, {
      id: "d-shift",
      paragraphs: ["Identical bullet", "Identical bullet", "Closing line"],
      pendingCommentIds: ["c1", "c2"],
    }, 1);
    const fork = forkCommentChain(dir, {
      draftId: draft.id,
      commentId: "c1",
      selection: { id: "sel-close", start: 2, end: 2, label: "P2" },
      discussion: ["Tighten closing"],
      proposedText: "Closing line (approved).",
    }, 2);
    expect(fork.ok).toBe(true);
    const batch = createMultiSelectionEdit(dir, {
      draftId: draft.id,
      instruction: "Clarify second identical bullet",
      selections: [{ selection: { id: "sel-dup-2", start: 1, end: 1, label: "P1" }, afterText: "Second bullet clarified" }],
    }, 3);
    expect(batch.ok).toBe(true);
    if (!batch.ok || !fork.ok) return;

    // Insert a new paragraph at index 0 AFTER preview!
    insertParagraphAt(dir, draft.id, 0, "Inserted header paragraph", 4);

    // Apply batch -> resolves by stable paragraphId to shifted index 2 (NOT index 1!)
    const applied = applySelectionDecisions(dir, batch.operation.id, { "chg-1": { decision: "keep" } }, 5);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.draft.paragraphs).toEqual([
      "Inserted header paragraph",
      "Identical bullet",
      "Second bullet clarified",
      "Closing line",
    ]);

    // Merge fork -> updates shifted closing paragraph, removes c1, leaves c2 pending!
    const merged = mergeCommentFork(dir, fork.fork.id, 6);
    expect(merged.ok).toBe(true);
    if (merged.ok) {
      expect(merged.draft.paragraphs[3]).toBe("Closing line (approved).");
      expect(merged.draft.pendingCommentIds).toEqual(["c2"]);
    }

    // 28: Race recall against worker claim in BOTH orderings on ManagerQueueStore!
    const mq = createManagerQueueStore(dir, () => 100);
    const tRecallFirst = mq.enqueue({ threadId: "t1", profileId: "w1", afterThreadId: "dep", prompt: "Job A" });
    expect(mq.recallIfUnclaimed(tRecallFirst.id).ok).toBe(true);
    expect(mq.claim(tRecallFirst.id).ok).toBe(false); // Claim loses after recall!

    const tClaimFirst = mq.enqueue({ threadId: "t2", profileId: "w1", afterThreadId: "dep", prompt: "Job B" });
    const claimed = mq.claim(tClaimFirst.id);
    expect(claimed.ok).toBe(true);
    const recallAfterClaim = mq.recallIfUnclaimed(tClaimFirst.id);
    expect(recallAfterClaim.ok).toBe(false);
    if (!recallAfterClaim.ok) expect(recallAfterClaim.code).toBe("already_claimed");

    // 29: Read-only advisor runtime refuses writes, further delegation, and extra replies!
    const advRes = await dispatchAdvisorOpinion(dir, {
      jobId: "j-adv",
      leadId: "kerr-lead",
      advisorId: "reviewer-1",
      question: "Should we change the cache TTL?",
      allowedEvidence: ["ev:proj:cache.ts:1-20"],
    }, async (ctx) => {
      expect(ctx.permissions).toEqual(["read-only"]);
      expect(ctx.attemptTool("read", "cache.ts").allowed).toBe(true);
      expect(ctx.attemptTool("write", "cache.ts")).toMatchObject({ allowed: false, code: "write_denied" });
      expect(ctx.attemptTool("delegate", "worker-2")).toMatchObject({ allowed: false, code: "delegation_denied" });
      expect(ctx.reply({ dissent: "Keep 60s TTL; lower causes stampede" }).ok).toBe(true);
      expect(ctx.reply({ recommendation: "Second reply" })).toMatchObject({ ok: false, code: "reply_limit_exceeded" });
    });
    expect(advRes.recipientId).toBe("reviewer-1");
    expect(advRes.replyCount).toBe(1);
    expect(advRes.refusedActions).toEqual(["write:cache.ts", "delegate:worker-2", "extra-reply"]);

    // 30: Disconnected builder timeout + late reply share the SAME original question ID with 0 extra workers!
    const dq1 = await dispatchDirectWorkerQuestion(dir, {
      jobId: "j-qa",
      leadId: "kerr-lead",
      senderId: "qa-1",
      recipientId: "builder-1",
      question: "Why did row 4 stay cached?",
      idempotencyKey: "qa-row4",
    }, async () => ({ delivered: false, offline: true }), 10);
    expect(dq1.ok && dq1.timedOut).toBe(true);
    if (!dq1.ok) return;
    const origId = dq1.record.id;
    const dqReplay = await dispatchDirectWorkerQuestion(dir, {
      jobId: "j-qa",
      leadId: "kerr-lead",
      senderId: "qa-1",
      recipientId: "builder-1",
      question: "Why did row 4 stay cached?",
      idempotencyKey: "qa-row4",
    }, async () => ({ delivered: true, reply: "should not duplicate" }), 11);
    expect(dqReplay.ok && dqReplay.deduplicated && dqReplay.record.id === origId).toBe(true);
    const lateReply = answerDirectWorkerQuestion(dir, origId, "Stale cache key missed sheet version");
    expect(lateReply?.id).toBe(origId);
    expect(lateReply?.status).toBe("answered");

    // 31 & 32: save-for-later schedules nothing; exhausted cap restores incomplete handoff after restart!
    const disc = recordDiscoveryProposal(dir, { sourceJobId: "j-qa", title: "Slow export", extraScope: "Refactor CSV", extraCostEstimate: "$0.05", disposition: "save-for-later" });
    expect(disc.launchedWork).toBe(false);
    evaluateReservedHandoffBudget(dir, { jobId: "j-cap", workerId: "builder-1", budgetTurns: 3, usedTurns: 3, completedSteps: ["Repro"], unresolvedFacts: ["Pending restart verify"], resumptionPoint: "Run restart check" });
    const reloaded = readDelegationState(dir).handoffBudgets["j-cap"];
    expect(reloaded?.status).toBe("incomplete");
    expect(reloaded?.budgetExtended).toBe(false);
  });

  it("33–39: counts routine calls only from accepted runtime receipts, reconciles crash-before-checkpoint without duplicates, surfaces field guide in folderBrief, and rejects nonexistent 185 MB parking worker", async () => {
    const dir = tempDir();
    let adapterCalls = 0;
    const runtimeAcceptedReceipts = new Map<string, string>();

    // 1. Unaccepted / failed draft produces ZERO accepted calls and does NOT advance cursor
    const failedDraft = await executeQuietRoutineWithAdapter(dir, "r-quote", [
      { sourceId: "sheet-b", ok: true, position: "rev-2", relevantFields: { delivery: "Monday" } },
    ], {
      now: 100,
      draftAdapter: async () => {
        adapterCalls += 1;
        return { accepted: false, error: "Engine busy" };
      },
    });
    expect(failedDraft.ok && failedDraft.receipt.draftingCalls).toBe(0);
    expect(adapterCalls).toBe(1);

    // 2. Simulate crash AFTER runtime accepted receipt BEFORE checkpointing -> restart reconciles saved receipt with ZERO duplicate adapter call!
    await expect(executeQuietRoutineWithAdapter(dir, "r-quote", [
      { sourceId: "sheet-b", ok: true, position: "rev-2", relevantFields: { delivery: "Monday" } },
    ], {
      now: 200,
      crashBeforeCheckpoint: true,
      draftAdapter: async ({ operationId }) => {
        adapterCalls += 1;
        runtimeAcceptedReceipts.set(operationId, "rt-rcpt-monday");
        return { accepted: true, receiptId: "rt-rcpt-monday" };
      },
    })).rejects.toThrow("Simulated crash");
    expect(adapterCalls).toBe(2);

    const reconciledAfterRestart = await executeQuietRoutineWithAdapter(dir, "r-quote", [
      { sourceId: "sheet-b", ok: true, position: "rev-2", relevantFields: { delivery: "Monday" } },
    ], {
      now: 300,
      reconcileReceipt: async (opId) => runtimeAcceptedReceipts.get(opId) ?? null,
      draftAdapter: async () => {
        adapterCalls += 1;
        return { accepted: true, receiptId: "should-not-run" };
      },
    });
    expect(reconciledAfterRestart.ok).toBe(true);
    if (reconciledAfterRestart.ok) {
      expect(reconciledAfterRestart.reconciledFromPriorAccept).toBe(true);
      expect(reconciledAfterRestart.runtimeReceiptId).toBe("rt-rcpt-monday");
      expect(reconciledAfterRestart.receipt.draftingCalls).toBe(0);
    }
    expect(adapterCalls).toBe(2); // ZERO duplicate drafting call after restart!

    // 35 & 36: Field guide surfaces in folderBriefPromptWithFieldGuide; rule activation requires explicit owner approval
    const projDir = join(dir, "proj");
    mkdirSync(projDir, { recursive: true });
    writeFileSync(join(projDir, "AGENTS.md"), "Base repo instructions.\n");
    syncProjectFieldGuide(dir, "proj-alpha", [
      { id: "setup", title: "Setup", linkedFiles: ["package.json"], fileContents: { "package.json": "{}" }, generatedContent: "Run npm test.", ownerNotes: "Use OMB_VITEST_WORKERS=1" },
    ]);
    const brief = folderBriefPromptWithFieldGuide(projDir, dir, "proj-alpha");
    expect(brief).toContain("Base repo instructions.");
    expect(brief).toContain("Setup (evidence: package.json): Run npm test.");
    expect(brief).toContain("Owner note: Use OMB_VITEST_WORKERS=1");
    expect(activateRehearsedRoutineRule(dir, "r-quote", { includeTags: ["delivery"] }, { ownerApproved: false }).ok).toBe(false);
    expect(activateRehearsedRoutineRule(dir, "r-quote", { includeTags: ["delivery"] }, { ownerApproved: true }).ok).toBe(true);

    // 39 (Baseline Failure #7): Verify off switch first (403), then enable in fixture and confirm nonexistent 185 MB worker produces 0 parked & 0 MB!
    const routeNoSessions = createKerrPilotRoutes(dir, { listHostSessions: () => [] });
    const offPark = makeRouteCtx("/api/kerr/pilot/workspace", "POST", {
      action: "park-eligible",
      candidates: [
        { sessionId: "idle-worker", label: "Ghost worker", state: "completed", hidden: true, resumeSupported: true, runningProcesses: 0, activePreview: false, pendingQuestions: 0, estimatedMemoryMb: 185, estimatedReopenMs: 120 },
      ],
    });
    await routeNoSessions(offPark.context);
    expect(offPark.sent.status).toBe(403);

    updatePilotFlags(dir, { workspaceLayouts: true });
    const fakePark = makeRouteCtx("/api/kerr/pilot/workspace", "POST", {
      action: "park-eligible",
      candidates: [
        { sessionId: "idle-worker", label: "Ghost worker", state: "completed", hidden: true, resumeSupported: true, runningProcesses: 0, activePreview: false, pendingQuestions: 0, estimatedMemoryMb: 185, estimatedReopenMs: 120 },
      ],
    });
    await routeNoSessions(fakePark.context);
    expect(fakePark.sent.status).toBe(200);
    expect(fakePark.sent.body.parkedIds).toEqual([]);
    expect(fakePark.sent.body.totalSavedMemoryMb).toBe(0);
    expect(fakePark.sent.body.decisions[0]?.excludedReasons).toContain("session does not exist in host inventory");

    // Real fixture host worker measures actual before/after (and reports unknown when unmeasurable) + resumes checkpoint!
    const realParked = await parkHostSessions(dir, [
      { sessionId: "real-idle", label: "Completed task", state: "completed", hidden: true, resumeSupported: true, runningProcesses: 0, activePreview: false, pendingQuestions: 0, measuredMemoryMb: 92, checkpointData: { threadId: "t-real" } },
      { sessionId: "real-build", label: "Active build", state: "running", hidden: true, resumeSupported: true, runningProcesses: 1, activePreview: false, pendingQuestions: 0, measuredMemoryMb: 200 },
    ], {
      releaseSession: async () => ({ released: true, beforeMemoryMb: 92, afterMemoryMb: 12 }),
    });
    expect(realParked.parkedIds).toEqual(["real-idle"]);
    expect(realParked.totalSavedMemoryMb).toBe(80);
    let restoredThread = "";
    const resumed = await resumeParkedSession(dir, "real-idle", (cp) => { restoredThread = String(cp.checkpointData?.threadId ?? ""); });
    expect(resumed.ok).toBe(true);
    expect(restoredThread).toBe("t-real");
  });
});
