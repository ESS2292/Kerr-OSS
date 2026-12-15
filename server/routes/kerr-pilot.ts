// Unified Phase C Workflows Pilot HTTP routes. Admin scope only (403 otherwise).
//   GET/POST /api/kerr/pilot/flags
//   POST     /api/kerr/pilot/context     (Proposals 11, 12, 14, 15, 16)
//   GET/POST /api/kerr/pilot/capture     (Proposals 17, 18, 19, 20)
//   GET/POST /api/kerr/pilot/debug       (Proposals 21, 22, 23, 24)
//   GET/POST /api/kerr/pilot/review      (Proposals 25, 26, 27, 28)
//   GET/POST /api/kerr/pilot/delegation  (Proposals 29, 30, 31, 32)
//   GET/POST /api/kerr/pilot/routines    (Proposals 33, 34, 35, 36)
//   GET/POST /api/kerr/pilot/workspace   (Proposals 37, 38, 39, 40)
import { DATA_DIR } from "../config.ts";
import {
  buildPreDispatchManifest,
  explainBlockedChoices,
  resolveConditionalGuidance,
  type ConditionalGuidanceRule,
  type PolicyLayerLimit,
  type ToolAccessCandidate,
} from "../../shared/context-pilot.ts";
import {
  cancelWindowCapture,
  commitWindowCaptureToDraft,
  createDictationInstruction,
  editWindowCapturePreview,
  readCaptureState,
  setMicState,
  stageWindowsShare,
  startWindowCapturePreview,
  switchCaptureProject,
  upsertQuestionDraft,
  type CropRect,
  type MicMode,
  type SharePayloadKind,
} from "../kerr/capture-workflow.ts";
import {
  createDebugInvestigation,
  evaluateFixtureObservations,
  executeBeforeAndAfterReplay,
  readDebugState,
  reviewProjectAction,
  runLinkedReposChecks,
  runSavedProjectAction,
  saveProjectAction,
  updateLinkedRepoStatus,
  type ProjectActionKind,
} from "../kerr/debug-workflow.ts";
import {
  answerDirectWorkerQuestion,
  askWorkerDirectly,
  evaluateReservedHandoffBudget,
  readDelegationState,
  recordDiscoveryProposal,
  requestAdvisorOpinion,
  setWorkerConnection,
  type DiscoveryDisposition,
} from "../kerr/delegation-workflow.ts";
import {
  acknowledgeThreadDecision,
  compressContextSafely,
  detectDecisionConflicts,
  readThreadDecisions,
  replaceThreadDecision,
  type CompressibleItem,
  type CompressionHostEssentials,
  type IntentRecordKind,
} from "../kerr/intent-ledger.ts";
import { createJobStore } from "../kerr/jobs.ts";
import { readPilotFlags, requiredPilotFlagForAction, updatePilotFlags } from "../kerr/pilot-flags.ts";
import {
  adoptTrialCandidate,
  readOfflineTrials,
  rollbackAdoptedTrial,
  testTrialRollback,
  type OfflineTrialRecord,
  type TrialPromotionScope,
} from "../kerr/offline-learning-trials.ts";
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
  type SelectionRange,
} from "../kerr/review-workflow.ts";
import {
  previewRoutineOnPastEvents,
  readRoutinesPilotStore,
  runQuietRoutineCheck,
  syncProjectFieldGuide,
  updateRoutineScheduleDestination,
  type PastRoutineEvent,
  type RoutineRuleSpec,
  type RoutineSourceCheckInput,
} from "../kerr/routines-pilot.ts";
import {
  authorizeDesktopInput,
  describeLayoutFromText,
  evaluateSessionParkEligibility,
  interruptDesktopControl,
  parkEligibleSessions,
  partitionWorkspaceNotifications,
  popFocusBookmark,
  pushFocusBookmark,
  readWorkspacePilotState,
  resetWorkspaceLayout,
  saveWorkspaceLayout,
  startDesktopControl,
  type HostSessionInventoryEntry,
  type ScreenSizeBucket,
  type SessionParkCandidate,
  type WorkspaceLayoutSpec,
  type WorkspaceNotification,
} from "../kerr/workspace-pilot.ts";
import {
  captureLiveWindow,
  getWindowsShareStatus,
  listVisibleWindows,
  registerWindowsShareTarget,
  unregisterWindowsShareTarget,
} from "../kerr/windows-native-capture.ts";
import { PASS, type RouteHandler } from "./pass.ts";

const PREFIX = "/api/kerr/pilot/";

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export interface KerrPilotRouteDeps {
  /** Authoritative host session inventory for Proposal 39 session parking (prevents crediting nonexistent workers). */
  listHostSessions?: () => HostSessionInventoryEntry[];
  /** Authoritative host runner for Phase D offline learning trials (rejects caller-supplied benchmarks when absent). */
  runOfflineTrial?: (action: string, body: Record<string, unknown>, dataDir: string) => Promise<OfflineTrialRecord>;
}

function defaultHostSessionInventory(dataDir: string): HostSessionInventoryEntry[] {
  const jobs = createJobStore(dataDir).list();
  return jobs.map((job) => {
    const hasFailedCheck = job.checks.some((c) => c.status === "failed");
    const pendingApproval = job.approval.status === "pending" || job.approval.status === "paused";
    return {
      sessionId: job.id,
      label: job.title,
      state: hasFailedCheck ? "failed" : pendingApproval ? "running" : "idle",
      hidden: false,
      resumeSupported: true,
      runningProcesses: 0,
      activePreview: false,
      pendingQuestions: pendingApproval ? 1 : 0,
      measuredMemoryMb: null,
    };
  });
}

export function createKerrPilotRoutes(dataDir: string, deps: KerrPilotRouteDeps = {}): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (!path.startsWith(PREFIX)) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Pilot workflow routes require the admin scope" });

    const section = path.slice(PREFIX.length);
    const body = method === "POST" ? obj(await readBody(req, 131_072).catch(() => ({}))) : {};
    const action = str(body.action);

    // 0. Feature switches (Page 15 switch back to prior behavior)
    if (section === "flags") {
      if (method === "GET") return json(res, 200, { flags: readPilotFlags(dataDir) });
      if (method === "POST") return json(res, 200, { flags: updatePilotFlags(dataDir, body) });
      return json(res, 405, { error: "Use GET or POST." });
    }

    // S3: Enforce pilot feature flags BEFORE any mutating operation. Read-only GET history,
    // cancellation, rollback, interruption and core safety guards always remain available.
    if (method === "POST") {
      const requiredFlag = requiredPilotFlagForAction(section, action);
      if (requiredFlag && !readPilotFlags(dataDir)[requiredFlag]) {
        return json(res, 403, {
          error: `Pilot feature "${requiredFlag}" is disabled. Enable it in Pilot switches before running "${action || section}".`,
          feature: requiredFlag,
          disabled: true,
        });
      }
    }

    // 1. Wave C1 Context, Compression Restore, Rule Retirement, Conditional Guidance, Manifest & Policy Limits (11, 12, 14, 15, 16)
    if (section === "context") {
      if (method !== "POST") return json(res, 405, { error: "Use POST." });
      if (action === "compress") {
        const items = Array.isArray(body.items) ? (body.items as CompressibleItem[]) : [];
        const hostState = obj(body.hostState) as unknown as CompressionHostEssentials;
        return json(res, 200, compressContextSafely({
          items,
          hostState: {
            latestRequest: str(hostState.latestRequest),
            taskStates: Array.isArray(hostState.taskStates) ? hostState.taskStates : [],
            outstandingDecisions: Array.isArray(hostState.outstandingDecisions) ? hostState.outstandingDecisions : [],
            authorizedEvidenceRefs: Array.isArray(hostState.authorizedEvidenceRefs) ? hostState.authorizedEvidenceRefs : [],
          },
          ...(typeof body.largeOutputThresholdChars === "number" ? { largeOutputThresholdChars: body.largeOutputThresholdChars } : {}),
          ...(typeof body.keepRecentCount === "number" ? { keepRecentCount: body.keepRecentCount } : {}),
        }));
      }
      if (action === "replace-decision") {
        const out = replaceThreadDecision(dataDir, str(body.threadId), {
          replacesId: str(body.replacesId),
          kind: (body.kind as IntentRecordKind) || "constraint",
          text: str(body.text),
          affectedWorkers: Array.isArray(body.affectedWorkers) ? body.affectedWorkers.filter((w): w is string => typeof w === "string") : [],
          dependentSteps: Array.isArray(body.dependentSteps) ? body.dependentSteps.filter((s): s is string => typeof s === "string") : [],
          allSteps: Array.isArray(body.allSteps) ? body.allSteps.filter((s): s is string => typeof s === "string") : [],
        });
        return out.ok ? json(res, 200, out) : json(res, 400, { error: out.error });
      }
      if (action === "ack-decision") {
        const rec = acknowledgeThreadDecision(dataDir, str(body.threadId), str(body.decisionId), str(body.workerId));
        return rec ? json(res, 200, { record: rec }) : json(res, 404, { error: "Decision not found" });
      }
      if (action === "conflicts") {
        const records = readThreadDecisions(dataDir, str(body.threadId));
        return json(res, 200, { conflicts: detectDecisionConflicts(records) });
      }
      if (action === "guidance") {
        return json(res, 200, resolveConditionalGuidance({
          baseRulesText: typeof body.baseRulesText === "string" ? body.baseRulesText : undefined,
          rules: Array.isArray(body.rules) ? (body.rules as ConditionalGuidanceRule[]) : [],
          files: Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [],
          task: str(body.task),
        }));
      }
      if (action === "manifest") {
        return json(res, 200, buildPreDispatchManifest({
          rules: Array.isArray(body.rules) ? (body.rules as Parameters<typeof buildPreDispatchManifest>[0]["rules"]) : [],
          tools: Array.isArray(body.tools) ? (body.tools as Parameters<typeof buildPreDispatchManifest>[0]["tools"]) : [],
          sources: Array.isArray(body.sources) ? (body.sources as Parameters<typeof buildPreDispatchManifest>[0]["sources"]) : [],
        }));
      }
      if (action === "policy-limits") {
        const tools = Array.isArray(body.tools) ? (body.tools as ToolAccessCandidate[]) : [];
        const layers = Array.isArray(body.layers) ? (body.layers as PolicyLayerLimit[]) : [];
        return json(res, 200, { policies: explainBlockedChoices(tools, layers) });
      }
      return json(res, 400, { error: "Unknown context pilot action" });
    }

    // 2. Wave C2 Windows Capture, Quick Ask Drafts & Dictation (17, 18, 19, 20)
    if (section === "capture") {
      if (method === "GET") return json(res, 200, readCaptureState(dataDir));
      if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
      if (action === "stage-share") {
        const out = stageWindowsShare(dataDir, {
          projectId: str(body.projectId) || "default",
          jobId: str(body.jobId) || "default-job",
          questionId: str(body.questionId) || "main",
          kind: (body.kind as SharePayloadKind) || "selection",
          via: body.via === "paste" ? "paste" : "windows-share",
          label: str(body.label) || "Shared item",
          ...(typeof body.content === "string" ? { content: body.content } : {}),
          ...(typeof body.path === "string" ? { path: body.path } : {}),
          ...(typeof body.url === "string" ? { url: body.url } : {}),
        });
        return json(res, 201, out);
      }
      if (action === "start-capture") {
        const preview = startWindowCapturePreview(dataDir, {
          projectId: str(body.projectId) || "default",
          jobId: str(body.jobId) || "default-job",
          questionId: str(body.questionId) || "main",
          windowTitle: str(body.windowTitle) || "Window",
          imageRef: str(body.imageRef) || "capture.png",
          rawAccessibilityText: typeof body.rawAccessibilityText === "string" ? body.rawAccessibilityText : "",
          includeAccessibilityText: body.includeAccessibilityText === true,
        });
        return json(res, 201, { preview });
      }
      if (action === "edit-capture") {
        const preview = editWindowCapturePreview(dataDir, str(body.captureId), {
          ...(body.crop ? { crop: body.crop as CropRect } : {}),
          ...(Array.isArray(body.maskedImageRegions) ? { maskedImageRegions: body.maskedImageRegions as CropRect[] } : {}),
          ...(Array.isArray(body.maskedTextPatterns) ? { maskedTextPatterns: body.maskedTextPatterns.filter((s): s is string => typeof s === "string") } : {}),
          ...(typeof body.includeAccessibilityText === "boolean" ? { includeAccessibilityText: body.includeAccessibilityText } : {}),
        });
        return preview ? json(res, 200, { preview }) : json(res, 404, { error: "Capture preview not found" });
      }
      if (action === "cancel-capture") {
        return json(res, 200, cancelWindowCapture(dataDir, str(body.captureId)));
      }
      if (action === "commit-capture") {
        const out = commitWindowCaptureToDraft(dataDir, str(body.captureId));
        return out.ok ? json(res, 200, out) : json(res, 404, { error: out.error });
      }
      if (action === "upsert-draft") {
        const draft = upsertQuestionDraft(dataDir, {
          projectId: str(body.projectId) || "default",
          jobId: str(body.jobId) || "default-job",
          questionId: str(body.questionId) || "main",
          ...(typeof body.text === "string" ? { text: body.text } : {}),
          skip: body.skip === true,
          ...(typeof body.recommendation === "string" ? { recommendation: body.recommendation } : {}),
          ...(Array.isArray(body.inspectedContext) ? { inspectedContext: body.inspectedContext.filter((s): s is string => typeof s === "string") } : {}),
        });
        return json(res, 200, { draft });
      }
      if (action === "switch-project") {
        return json(res, 200, switchCaptureProject(dataDir, str(body.projectId)));
      }
      if (action === "mic-state") {
        const mode: MicMode = body.mode === "dictating" || body.mode === "voice-session" || body.mode === "muted" ? body.mode : "idle";
        return json(res, 200, setMicState(dataDir, mode));
      }
      if (action === "dictate") {
        return json(res, 201, createDictationInstruction(dataDir, { workerId: str(body.workerId) || "lead", transcript: str(body.transcript) }));
      }
      if (action === "list-windows") {
        const listed = await listVisibleWindows();
        return listed.ok ? json(res, 200, listed) : json(res, 503, { error: listed.error });
      }
      if (action === "capture-live-window") {
        const captured = await captureLiveWindow(dataDir, {
          hwnd: str(body.hwnd),
          includeAccessibilityText: body.includeAccessibilityText === true,
          ...(body.crop ? { crop: body.crop as CropRect } : {}),
        });
        if (!captured.ok) return json(res, 400, { error: captured.error });
        const preview = startWindowCapturePreview(dataDir, {
          projectId: str(body.projectId) || "default",
          jobId: str(body.jobId) || "default-job",
          questionId: str(body.questionId) || "main",
          windowTitle: captured.capture.windowTitle,
          imageRef: captured.capture.imagePath,
          imageDataUrl: captured.capture.imageDataUrl,
          rawAccessibilityText: captured.capture.rawAccessibilityText,
          includeAccessibilityText: body.includeAccessibilityText === true,
        });
        return json(res, 201, { preview, capture: captured.capture });
      }
      if (action === "share-status") {
        return json(res, 200, { status: await getWindowsShareStatus(dataDir) });
      }
      if (action === "register-share") {
        const reg = await registerWindowsShareTarget(dataDir);
        return reg.ok ? json(res, 200, reg) : json(res, 500, { error: reg.error });
      }
      if (action === "unregister-share") {
        return json(res, 200, await unregisterWindowsShareTarget(dataDir));
      }
      return json(res, 400, { error: "Unknown capture action" });
    }

    // 3. Wave C2 Debug Actions, Hypotheses, Before/After Replay & Multi-Repo Linking (21, 22, 23, 24)
    if (section === "debug") {
      if (method === "GET") return json(res, 200, readDebugState(dataDir));
      if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
      if (action === "save-action") {
        const saved = saveProjectAction(dataDir, {
          id: str(body.id) || undefined,
          projectId: str(body.projectId) || "default",
          kind: (body.kind as ProjectActionKind) || "run-checks",
          label: str(body.label) || "Action",
          command: str(body.command),
          windowsCommand: str(body.windowsCommand) || undefined,
          host: str(body.host) || "127.0.0.1",
          folder: str(body.folder) || ".",
          expectedOutput: str(body.expectedOutput),
          reviewed: body.reviewed === true,
        });
        return json(res, 201, { action: saved });
      }
      if (action === "review-action") {
        const reviewed = reviewProjectAction(dataDir, str(body.actionId));
        return reviewed ? json(res, 200, { action: reviewed }) : json(res, 404, { error: "Action not found" });
      }
      if (action === "run-action") {
        const out = await runSavedProjectAction(dataDir, str(body.actionId));
        return out.ok ? json(res, 200, out) : json(res, out.status, { error: out.error });
      }
      if (action === "create-investigation") {
        const inv = createDebugInvestigation(dataDir, {
          projectId: str(body.projectId) || "default",
          title: str(body.title),
          fixtureId: str(body.fixtureId) || "fixture-1",
          hypotheses: Array.isArray(body.hypotheses) ? (body.hypotheses as Array<{ id: string; title: string; disprovingSignal: string }>) : [],
          linkedRepos: Array.isArray(body.linkedRepos) ? (body.linkedRepos as Parameters<typeof createDebugInvestigation>[1]["linkedRepos"]) : [],
        });
        return json(res, 201, { investigation: inv });
      }
      if (action === "evaluate-fixture") {
        const inv = evaluateFixtureObservations(dataDir, str(body.investigationId), {
          reproduced: body.reproduced === true,
          smallestFailingCase: str(body.smallestFailingCase) || undefined,
          observations: Array.isArray(body.observations) ? (body.observations as Parameters<typeof evaluateFixtureObservations>[2]["observations"]) : [],
        });
        return inv ? json(res, 200, { investigation: inv }) : json(res, 404, { error: "Investigation not found" });
      }
      if (action === "compare-replay") {
        // Proposal 23: Reject screen-supplied pass booleans — execute real fixture commands on host and derive outcomes from runner records!
        const command = str(body.command);
        const beforeDir = str(body.beforeDir);
        const afterDir = str(body.afterDir);
        const cleanDir = str(body.cleanDir);
        if (!command || !beforeDir || !afterDir || !cleanDir) {
          return json(res, 400, {
            error: "Host-executed replay requires command, beforeDir, afterDir, and cleanDir; screen-supplied pass payloads are rejected.",
          });
        }
        const probeCheckFiles = Array.isArray(body.probeCheckFiles)
          ? body.probeCheckFiles.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
          : undefined;
        const out = await executeBeforeAndAfterReplay(dataDir, str(body.investigationId), {
          command,
          beforeDir,
          afterDir,
          cleanDir,
          probeCheckFiles,
          probeMarker: str(body.probeMarker) || undefined,
          timingDeltaThresholdMs: typeof body.timingDeltaThresholdMs === "number" ? body.timingDeltaThresholdMs : undefined,
        });
        return out.ok ? json(res, 200, out) : json(res, out.status, { error: out.error });
      }
      if (action === "run-linked-repos") {
        const out = await runLinkedReposChecks(dataDir, str(body.investigationId), {
          contractCommand: str(body.contractCommand),
          contractCwd: str(body.contractCwd),
        });
        return out.ok ? json(res, 200, out) : json(res, out.status, { error: out.error });
      }
      if (action === "update-repo") {
        const inv = updateLinkedRepoStatus(
          dataDir,
          str(body.investigationId),
          str(body.repoId),
          obj(body.patch) as Parameters<typeof updateLinkedRepoStatus>[3],
          typeof body.contractCheckPassed === "boolean" ? body.contractCheckPassed : undefined,
        );
        return inv ? json(res, 200, { investigation: inv }) : json(res, 404, { error: "Investigation or repo not found" });
      }
      return json(res, 400, { error: "Unknown debug action" });
    }

    // 4. Wave C2 Selective Review, Comment Fork, Safe Undo & Editable Queue (25, 26, 27, 28)
    if (section === "review") {
      if (method === "GET") return json(res, 200, readReviewState(dataDir));
      if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
      if (action === "create-draft") {
        const draft = createReviewDraft(dataDir, {
          id: str(body.id) || undefined,
          paragraphs: Array.isArray(body.paragraphs) ? body.paragraphs.filter((p): p is string => typeof p === "string") : [],
          pendingCommentIds: Array.isArray(body.pendingCommentIds) ? body.pendingCommentIds.filter((c): c is string => typeof c === "string") : [],
        });
        return json(res, 201, { draft });
      }
      if (action === "fork-comment") {
        const out = forkCommentChain(dataDir, {
          draftId: str(body.draftId),
          commentId: str(body.commentId),
          selection: body.selection as SelectionRange,
          discussion: Array.isArray(body.discussion) ? body.discussion.filter((d): d is string => typeof d === "string") : [],
          proposedText: str(body.proposedText),
        });
        return out.ok ? json(res, 201, out) : json(res, 404, { error: out.error });
      }
      if (action === "merge-fork") {
        const out = mergeCommentFork(dataDir, str(body.forkId));
        return out.ok ? json(res, 200, out) : json(res, out.status, { error: out.error });
      }
      if (action === "insert-paragraph") {
        const draft = insertParagraphAt(dataDir, str(body.draftId), Number(body.index), typeof body.text === "string" ? body.text : "");
        return draft ? json(res, 200, { draft }) : json(res, 404, { error: "Draft not found" });
      }
      if (action === "multi-edit") {
        const out = createMultiSelectionEdit(dataDir, {
          draftId: str(body.draftId),
          instruction: str(body.instruction),
          selections: Array.isArray(body.selections) ? (body.selections as Array<{ selection: SelectionRange; afterText: string }>) : [],
          reversible: body.reversible !== false,
          externalActionNote: str(body.externalActionNote) || undefined,
        });
        return out.ok ? json(res, 201, out) : json(res, 404, { error: out.error });
      }
      if (action === "apply-decisions") {
        const out = applySelectionDecisions(dataDir, str(body.operationId), obj(body.decisions) as Parameters<typeof applySelectionDecisions>[2]);
        return out.ok ? json(res, 200, out) : json(res, 400, { error: out.error });
      }
      if (action === "manual-edit") {
        const draft = manualEditParagraph(dataDir, str(body.draftId), Number(body.paragraphIndex), typeof body.text === "string" ? body.text : "");
        return draft ? json(res, 200, { draft }) : json(res, 404, { error: "Draft or paragraph not found" });
      }
      if (action === "preview-undo") {
        const preview = previewSafeUndo(dataDir, str(body.operationId));
        return preview ? json(res, 200, { preview }) : json(res, 404, { error: "Operation not found" });
      }
      if (action === "apply-undo") {
        const out = applySafeUndo(dataDir, str(body.operationId));
        return out.ok ? json(res, 200, out) : json(res, 400, out);
      }
      if (action === "enqueue") {
        return json(res, 201, { item: enqueueInstruction(dataDir, str(body.jobId), str(body.text)) });
      }
      if (action === "claim") {
        const item = claimQueuedInstruction(dataDir, str(body.instructionId), str(body.workerId));
        return item ? json(res, 200, { item }) : json(res, 409, { error: "Instruction not claimable" });
      }
      if (action === "next-unread") {
        return json(res, 200, { item: nextUnreadQueuedJob(dataDir) });
      }
      if (action === "recall-or-correct") {
        return json(res, 200, recallOrCorrectLastInstruction(dataDir, str(body.correctionText) || undefined));
      }
      return json(res, 400, { error: "Unknown review action" });
    }

    // 5. Wave C2 Specialist Delegation, Direct QA Follow-Up, Discoveries & Reserved Handoff (29, 30, 31, 32)
    if (section === "delegation") {
      if (method === "GET") return json(res, 200, readDelegationState(dataDir));
      if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
      if (action === "advisor") {
        const opinion = requestAdvisorOpinion(dataDir, {
          jobId: str(body.jobId),
          leadId: str(body.leadId),
          advisorId: str(body.advisorId),
          question: str(body.question),
          allowedEvidence: Array.isArray(body.allowedEvidence) ? body.allowedEvidence.filter((e): e is string => typeof e === "string") : [],
          limits: Array.isArray(body.limits) ? body.limits.filter((l): l is string => typeof l === "string") : undefined,
          dissent: str(body.dissent) || undefined,
          recommendation: str(body.recommendation) || undefined,
        });
        return json(res, 201, { opinion });
      }
      if (action === "set-connection") {
        return json(res, 200, setWorkerConnection(dataDir, str(body.workerId), body.connected === true));
      }
      if (action === "ask-worker") {
        const out = askWorkerDirectly(dataDir, {
          jobId: str(body.jobId),
          leadId: str(body.leadId),
          senderId: str(body.senderId),
          recipientId: str(body.recipientId),
          question: str(body.question),
          idempotencyKey: str(body.idempotencyKey) || undefined,
        });
        return out.ok ? json(res, out.deduplicated ? 200 : 201, out) : json(res, 400, { error: out.error });
      }
      if (action === "answer-worker") {
        const record = answerDirectWorkerQuestion(dataDir, str(body.questionId), str(body.response));
        return record ? json(res, 200, { record }) : json(res, 404, { error: "Direct question not found" });
      }
      if (action === "discovery") {
        const proposal = recordDiscoveryProposal(dataDir, {
          sourceJobId: str(body.sourceJobId),
          title: str(body.title),
          extraScope: str(body.extraScope),
          extraCostEstimate: str(body.extraCostEstimate),
          disposition: (body.disposition as DiscoveryDisposition) || "save-for-later",
        });
        return json(res, 201, { proposal });
      }
      if (action === "handoff-budget") {
        const record = evaluateReservedHandoffBudget(dataDir, {
          jobId: str(body.jobId),
          workerId: str(body.workerId),
          budgetTurns: Number(body.budgetTurns) || 1,
          usedTurns: Number(body.usedTurns) || 0,
          reserveTurns: typeof body.reserveTurns === "number" ? body.reserveTurns : 1,
          completedSteps: Array.isArray(body.completedSteps) ? body.completedSteps.filter((s): s is string => typeof s === "string") : [],
          unresolvedFacts: Array.isArray(body.unresolvedFacts) ? body.unresolvedFacts.filter((s): s is string => typeof s === "string") : [],
          resumptionPoint: str(body.resumptionPoint),
        });
        return json(res, 200, { record });
      }
      return json(res, 400, { error: "Unknown delegation action" });
    }

    // 6. Wave C3 Quiet Routines, Partial Coverage, Field Guide & Past-Event Preview (33, 34, 35, 36)
    if (section === "routines") {
      if (method === "GET") return json(res, 200, readRoutinesPilotStore(dataDir));
      if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
      if (action === "quiet-check") {
        const receipt = runQuietRoutineCheck(
          dataDir,
          str(body.routineId) || "default-routine",
          Array.isArray(body.checks) ? (body.checks as RoutineSourceCheckInput[]) : [],
        );
        return json(res, 200, { receipt });
      }
      if (action === "schedule-approval") {
        return json(res, 200, {
          approval: updateRoutineScheduleDestination(dataDir, {
            routineId: str(body.routineId) || "default-routine",
            schedule: str(body.schedule),
            destination: str(body.destination),
            approved: body.approved === true,
          }),
        });
      }
      if (action === "sync-field-guide") {
        return json(res, 200, syncProjectFieldGuide(
          dataDir,
          str(body.projectId) || "default",
          Array.isArray(body.sections) ? (body.sections as Parameters<typeof syncProjectFieldGuide>[2]) : [],
        ));
      }
      if (action === "preview-past-events") {
        return json(res, 200, previewRoutineOnPastEvents(
          Array.isArray(body.events) ? (body.events as PastRoutineEvent[]) : [],
          (body.oldRule as RoutineRuleSpec) || { includeTags: [] },
          (body.newRule as RoutineRuleSpec) || { includeTags: [] },
        ));
      }
      return json(res, 400, { error: "Unknown routines pilot action" });
    }

    // 7. Wave C3 Layouts, Focus Restoration, Session Parking & Desktop Control Guard (37, 38, 39, 40)
    if (section === "workspace") {
      if (method === "GET") return json(res, 200, readWorkspacePilotState(dataDir));
      if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
      if (action === "preview-layout") {
        const size: ScreenSizeBucket = body.screenSize === "narrow" || body.screenSize === "wide" || body.screenSize === "phone" ? body.screenSize : "standard";
        return json(res, 200, {
          layout: describeLayoutFromText(str(body.description), size, {
            zoom: typeof body.zoom === "number" ? body.zoom : undefined,
            reducedMotion: body.reducedMotion === true,
          }),
        });
      }
      if (action === "save-layout") {
        return json(res, 200, { layout: saveWorkspaceLayout(dataDir, body.layout as WorkspaceLayoutSpec) });
      }
      if (action === "reset-layout") {
        const size: ScreenSizeBucket = body.screenSize === "narrow" || body.screenSize === "wide" || body.screenSize === "phone" ? body.screenSize : "standard";
        return json(res, 200, { layout: resetWorkspaceLayout(dataDir, size) });
      }
      if (action === "push-focus") {
        return json(res, 201, {
          bookmark: pushFocusBookmark(dataDir, {
            view: str(body.view) || "main",
            controlId: str(body.controlId),
            selectionStart: Number(body.selectionStart) || 0,
            selectionEnd: Number(body.selectionEnd) || 0,
            scrollTop: Number(body.scrollTop) || 0,
          }),
        });
      }
      if (action === "pop-focus") {
        return json(res, 200, { bookmark: popFocusBookmark(dataDir) });
      }
      if (action === "partition-notifications") {
        const items = Array.isArray(body.items) ? (body.items as WorkspaceNotification[]) : [];
        return json(res, 200, partitionWorkspaceNotifications(items, body.quietMode === true));
      }
      if (action === "evaluate-park") {
        const hostInventory = deps.listHostSessions ? deps.listHostSessions() : defaultHostSessionInventory(dataDir);
        const candidates = Array.isArray(body.candidates) && body.candidates.length > 0
          ? (body.candidates as SessionParkCandidate[])
          : hostInventory.map((s) => ({
              sessionId: s.sessionId,
              label: s.label,
              state: s.state,
              hidden: s.hidden,
              resumeSupported: s.resumeSupported,
              runningProcesses: s.runningProcesses,
              activePreview: s.activePreview,
              pendingQuestions: s.pendingQuestions,
              estimatedMemoryMb: s.measuredMemoryMb ?? 0,
              estimatedReopenMs: 0,
            }));
        const verified = candidates.map((c) => {
          const hit = hostInventory.find((h) => h.sessionId === c.sessionId);
          if (!hit) {
            return {
              sessionId: c.sessionId,
              label: c.label,
              eligible: false,
              excludedReasons: ["session does not exist in host inventory"],
              savedMemoryMb: 0,
              reopenMs: 0,
            };
          }
          return evaluateSessionParkEligibility([{ ...hit, estimatedMemoryMb: hit.measuredMemoryMb ?? 0, estimatedReopenMs: c.estimatedReopenMs }])[0]!;
        });
        return json(res, 200, { decisions: verified });
      }
      if (action === "park-eligible") {
        const hostInventory = deps.listHostSessions ? deps.listHostSessions() : defaultHostSessionInventory(dataDir);
        const candidates = Array.isArray(body.candidates) && body.candidates.length > 0
          ? (body.candidates as SessionParkCandidate[])
          : hostInventory.map((s) => ({
              sessionId: s.sessionId,
              label: s.label,
              state: s.state,
              hidden: s.hidden,
              resumeSupported: s.resumeSupported,
              runningProcesses: s.runningProcesses,
              activePreview: s.activePreview,
              pendingQuestions: s.pendingQuestions,
              estimatedMemoryMb: s.measuredMemoryMb ?? 0,
              estimatedReopenMs: 0,
            }));
        return json(res, 200, parkEligibleSessions(dataDir, candidates, { hostInventory }));
      }
      if (action === "start-desktop-control") {
        return json(res, 201, {
          session: startDesktopControl(dataDir, {
            targetWindow: str(body.targetWindow),
            inputOwner: str(body.inputOwner),
            stopShortcut: str(body.stopShortcut) || undefined,
            testWorkspace: str(body.testWorkspace) || undefined,
          }),
        });
      }
      if (action === "interrupt-desktop-control") {
        const reason = body.reason === "target-changed" || body.reason === "stop-shortcut" ? body.reason : "user-takeover";
        const session = interruptDesktopControl(dataDir, reason, str(body.detail) || undefined);
        return session ? json(res, 200, { session }) : json(res, 404, { error: "No active desktop control session" });
      }
      if (action === "authorize-desktop-input") {
        return json(res, 200, authorizeDesktopInput(dataDir, {
          activeWindow: str(body.activeWindow),
          action: str(body.actionName) || "click",
        }));
      }
      return json(res, 400, { error: "Unknown workspace pilot action" });
    }

    // 8. Phase D Offline Learning Trials (Proposals 41, 42, 43, 44 — private copy only, frozen contract, tested rollback)
    if (section === "trials") {
      if (method === "GET") {
        const trials = readOfflineTrials(dataDir);
        return json(res, 200, {
          trials: [...trials].reverse(),
          summary: {
            total: trials.length,
            eligible: trials.filter((t) => t.eligibleForAdoption && t.status === "evaluated").length,
            adopted: trials.filter((t) => t.status === "adopted").length,
            blocked: trials.filter((t) => t.status === "blocked").length,
            rolledBack: trials.filter((t) => t.status === "rolled-back").length,
          },
        });
      }
      if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });

      if (action === "ablation" || action === "observation-skip" || action === "transfer" || action === "bounded-search") {
        const hasCallerBenchmark = Boolean(
          body.benchmark
          || body.manualPass
          || body.passed !== undefined
          || (body.variantA && typeof obj(body.variantA).qualityScore === "number")
          || (body.variantB && typeof obj(body.variantB).qualityScore === "number")
          || (body.variantAB && typeof obj(body.variantAB).qualityScore === "number")
          || (body.originResult && typeof obj(body.originResult).qualityScore === "number")
          || typeof body.fixedSearchBestUnseenDelta === "number",
        );
        if (hasCallerBenchmark || !deps.runOfflineTrial) {
          return json(res, 400, {
            error: "Caller-supplied benchmarks and manual pass values are rejected as evidence; execute offline trials through a host runner.",
          });
        }
        const trial = await deps.runOfflineTrial(action, body, dataDir);
        return json(res, 201, { trial });
      }
      if (action === "test-rollback") {
        const out = testTrialRollback(dataDir, str(body.trialId));
        return out.ok ? json(res, 200, out) : json(res, out.status, { error: out.error });
      }
      if (action === "adopt") {
        const scope = body.scope === "global" || body.scope === "project-local" ? (body.scope as Exclude<TrialPromotionScope, "reject">) : undefined;
        const out = adoptTrialCandidate(dataDir, str(body.trialId), {
          approvedBy: str(body.approvedBy),
          scope,
          ownerReviewedScopeWidening: body.ownerReviewedScopeWidening === true,
          newScopeEvidenceId: str(body.newScopeEvidenceId) || undefined,
        });
        return out.ok ? json(res, 200, out) : json(res, out.status, { error: out.error });
      }
      if (action === "rollback") {
        const out = rollbackAdoptedTrial(dataDir, str(body.trialId), str(body.reason) || undefined);
        return out.ok ? json(res, 200, out) : json(res, out.status, { error: out.error });
      }
      return json(res, 400, { error: "Unknown offline trial action" });
    }

    return PASS;
  };
}

export const kerrPilotRoutes: RouteHandler = (ctx) => createKerrPilotRoutes(DATA_DIR)(ctx);
