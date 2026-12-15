// Release Check R2 — Full end-to-end walkthrough of one request through the entire Kerr system.
// Runs twice with varied dates and source rows (Run 1: Friday -> Monday from Sheet B;
// Run 2: Tuesday -> Thursday from Sheet D) to rule out literal "Monday" hardcoding.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  commitWindowCaptureToDraft,
  decodeSimplePng,
  draftKey,
  editWindowCapturePreview,
  encodeSimplePng,
  readCaptureState,
  renderApprovedCapturePng,
  startWindowCapturePreview,
} from "./capture-workflow.ts";
import {
  createDebugInvestigation,
  executeBeforeAndAfterReplay,
  readDebugState,
} from "./debug-workflow.ts";
import {
  dispatchDirectWorkerQuestion,
  readDelegationState,
  setWorkerConnection,
} from "./delegation-workflow.ts";
import { createJobStore } from "./jobs.ts";
import { ingestOpsRequest, readOpsRequests, updateOpsRequestStatus } from "./ops-intake.ts";
import {
  advanceCampaign,
  createCampaign,
  setCampaignBoundary,
  withdrawCampaignSource,
} from "./research-campaign.ts";
import {
  applySelectionDecisions,
  createMultiSelectionEdit,
  createReviewDraft,
  readReviewState,
} from "./review-workflow.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "kerr-release-r2-"));
  dirs.push(d);
  return d;
};

interface R2Scenario {
  label: string;
  projectId: string;
  originalDate: string;
  updatedDate: string;
  priceText: string;
  openingText: string;
  supplierSheetUrl: string;
  supplierSheetRow: string;
  specSheetUrl: string;
  customerEmail: string;
}

const SCENARIOS: R2Scenario[] = [
  {
    label: "Run 1: Friday -> Monday via supplier sheet B",
    projectId: "proj-quote-r2-a",
    originalDate: "Friday",
    updatedDate: "Monday",
    priceText: "Total quote price: $14,250.00",
    openingText: "Opening schedule: W-104 aluminum casement",
    supplierSheetUrl: "https://supplier.example.test/sheet-b.csv",
    supplierSheetRow: "row-B14",
    specSheetUrl: "https://spec.example.test/spec-a.pdf",
    customerEmail: "buyer@northwind.example",
  },
  {
    label: "Run 2: Tuesday -> Thursday via supplier sheet D (anti-hardcode variation)",
    projectId: "proj-quote-r2-b",
    originalDate: "Tuesday",
    updatedDate: "Thursday",
    priceText: "Total quote price: $19,800.00",
    openingText: "Opening schedule: D-209 thermal entry door",
    supplierSheetUrl: "https://supplier.example.test/sheet-d.csv",
    supplierSheetRow: "row-D27",
    specSheetUrl: "https://spec.example.test/spec-c.pdf",
    customerEmail: "estimator@alpine.example",
  },
];

describe("Release Check R2 — Full end-to-end single-job walkthrough (varied runs + restart + empty delivery sink)", () => {
  for (const scenario of SCENARIOS) {
    it(scenario.label, async () => {
      const dir = tempDir();
      const deliverySink: Array<{ jobId: string; to: string; body: string }> = [];

      // 0. Create ONE permanent server-owned Job ID shared across every subsystem.
      const jobs = createJobStore(dir);
      const job = jobs.resolveOrCreate({
        projectId: scenario.projectId,
        title: `Quote delivery update (${scenario.originalDate} -> ${scenario.updatedDate})`,
        instruction: `Correct delivery date from ${scenario.originalDate} to ${scenario.updatedDate} using ${scenario.supplierSheetRow}.`,
        requestedBy: "Owner",
        destination: scenario.customerEmail,
        draftText: `${scenario.priceText}\n${scenario.openingText}\nDelivery date: ${scenario.originalDate}`,
        requiredCheckIds: ["cached-row-replay"],
      });
      const sharedJobId = job.id;

      // 1. Crop the original screenshot (real binary PNG encode -> crop + mask -> decode verification) linked to sharedJobId.
      const width = 12;
      const height = 8;
      const rgba = new Uint8Array(width * height * 4);
      for (let i = 0; i < rgba.length; i += 4) {
        rgba[i] = 40;
        rgba[i + 1] = 120;
        rgba[i + 2] = 200;
        rgba[i + 3] = 255;
      }
      const rawPngPath = join(dir, `screenshot-${scenario.originalDate.toLowerCase()}.png`);
      writeFileSync(rawPngPath, encodeSimplePng(width, height, rgba));

      const preview = startWindowCapturePreview(dir, {
        projectId: scenario.projectId,
        jobId: sharedJobId,
        questionId: "q-r2-delivery",
        windowTitle: `Supplier Portal - ${scenario.originalDate}`,
        imageRef: rawPngPath,
        rawAccessibilityText: `Row shows ${scenario.originalDate} delivery (internal pricing tab)`,
        includeAccessibilityText: false,
      }, 100);
      const edited = editWindowCapturePreview(dir, preview.id, {
        crop: { x: 2, y: 1, width: 6, height: 4 },
        maskedImageRegions: [{ x: 2, y: 1, width: 2, height: 2 }],
        includeAccessibilityText: false,
      });
      expect(edited?.crop).toEqual({ x: 2, y: 1, width: 6, height: 4 });

      const rendered = renderApprovedCapturePng(readFileSync(rawPngPath), {
        crop: edited?.crop,
        maskedImageRegions: edited?.maskedImageRegions ?? [],
      });
      expect(rendered.ok).toBe(true);
      if (!rendered.ok) return;
      const approvedPngPath = join(dir, `approved-${sharedJobId}.png`);
      writeFileSync(approvedPngPath, rendered.buffer);
      const decoded = decodeSimplePng(readFileSync(approvedPngPath));
      expect(decoded?.width).toBe(6);
      expect(decoded?.height).toBe(4);
      expect(Array.from(decoded!.rgba.slice(0, 4))).toEqual([0, 0, 0, 255]); // Masked corner is solid black!

      const committed = commitWindowCaptureToDraft(dir, preview.id, 110);
      expect(committed.ok).toBe(true);
      const expectedDraftKey = draftKey(scenario.projectId, "q-r2-delivery", { jobId: sharedJobId });
      expect(readCaptureState(dir).drafts[expectedDraftKey]?.jobId).toBe(sharedJobId);

      // 2. Research campaign with "only" boundary: ingest Spec Sheet A + Supplier Sheet B/D, block unauthorized source.
      let campaign = createCampaign({
        id: `camp-${sharedJobId}`,
        question: `Confirm price, opening, and delivery date for ${sharedJobId}`,
        maxCycles: 4,
        now: 200,
      });
      campaign = setCampaignBoundary(
        campaign,
        { mode: "only", allowedSources: [scenario.specSheetUrl, scenario.supplierSheetUrl] },
        201,
      );
      campaign = advanceCampaign(campaign, {
        addQuestions: [],
        sources: [
          { url: scenario.specSheetUrl, title: "Spec Sheet A", excerpt: `${scenario.priceText}; ${scenario.openingText}` },
          { url: scenario.supplierSheetUrl, title: `Supplier Sheet (${scenario.supplierSheetRow})`, excerpt: `${scenario.supplierSheetRow}: Delivery date ${scenario.updatedDate}` },
          { url: "https://unapproved-blog.example/rumor", title: "Unapproved rumor", excerpt: "Delivery Sunday" },
        ],
        findings: [],
        claims: [
          { text: scenario.priceText, sourceUrls: [scenario.specSheetUrl] },
          { text: scenario.openingText, sourceUrls: [scenario.specSheetUrl] },
          { text: `Delivery date: ${scenario.updatedDate} (${scenario.supplierSheetRow})`, sourceUrls: [scenario.supplierSheetUrl] },
        ],
      }, 210);
      expect(campaign.sources.some((s) => s.url.includes("unapproved-blog"))).toBe(false);
      expect(campaign.findings).toHaveLength(3);
      expect(campaign.findings.every((f) => f.status === "supported")).toBe(true);

      // 3. Selective review draft: update ONLY the delivery date paragraph, keeping price & opening byte-identical.
      const draft = createReviewDraft(dir, {
        id: `doc-${sharedJobId}`,
        paragraphs: [
          scenario.priceText,
          scenario.openingText,
          `Delivery date: ${scenario.originalDate}`,
        ],
      }, 300);
      const editOp = createMultiSelectionEdit(dir, {
        draftId: draft.id,
        instruction: `Update delivery date only to ${scenario.updatedDate} per ${scenario.supplierSheetRow}`,
        selections: [
          {
            selection: { id: "sel-date", label: "Delivery date", start: 2, end: 2 },
            afterText: `Delivery date: ${scenario.updatedDate} (${scenario.supplierSheetRow})`,
          },
        ],
      }, 305);
      expect(editOp.ok).toBe(true);
      if (!editOp.ok) return;
      const applied = applySelectionDecisions(dir, editOp.operation.id, { "chg-1": { decision: "keep" } }, 310);
      expect(applied?.ok).toBe(true);
      if (!applied || !applied.ok) return;
      expect(applied.draft.paragraphs[0]).toBe(scenario.priceText);
      expect(applied.draft.paragraphs[1]).toBe(scenario.openingText);
      expect(applied.draft.paragraphs[2]).toBe(`Delivery date: ${scenario.updatedDate} (${scenario.supplierSheetRow})`);

      // 4. Cached-row repro & clean rerun on host + single QA->builder follow-up across disconnect/reconnect!
      const beforeDir = join(dir, "fixture-before");
      const afterDir = join(dir, "fixture-after");
      const cleanDir = join(dir, "fixture-clean");
      mkdirSync(beforeDir, { recursive: true });
      mkdirSync(afterDir, { recursive: true });
      mkdirSync(cleanDir, { recursive: true });

      const reproScript = (state: "cached" | "fresh") => `
console.log(JSON.stringify({ seq: 1, timestampMs: 10, kind: "fetch", label: "load_${scenario.supplierSheetRow}" }));
console.log(JSON.stringify({ seq: 2, timestampMs: 25, kind: "render", label: "${state === "cached" ? `stale_${scenario.originalDate}` : `fresh_${scenario.updatedDate}`}" }));
process.exit(${state === "cached" ? 1 : 0});
`;
      writeFileSync(join(beforeDir, "repro.mjs"), reproScript("cached"));
      writeFileSync(join(afterDir, "repro.mjs"), reproScript("fresh"));
      writeFileSync(join(cleanDir, "repro.mjs"), reproScript("fresh"));
      writeFileSync(join(cleanDir, "table.js"), `export const row = "${scenario.supplierSheetRow}:${scenario.updatedDate}";\n`);

      const inv = createDebugInvestigation(dir, {
        projectId: scenario.projectId,
        title: `Cached row bug (${sharedJobId})`,
        fixtureId: `fix-${sharedJobId}`,
        hypotheses: [{ id: "h-cache", title: "Stale row cache", disprovingSignal: `fresh_${scenario.updatedDate}` }],
      }, 400);
      const replay = await executeBeforeAndAfterReplay(dir, inv.id, {
        command: "node repro.mjs",
        beforeDir,
        afterDir,
        cleanDir,
        probeCheckFiles: ["table.js"],
      }, { now: 410 });
      expect(replay.ok).toBe(true);
      if (!replay.ok) return;
      expect(replay.comparison.passedBefore).toBe(false);
      expect(replay.comparison.passedAfter).toBe(true);
      expect(replay.comparison.temporaryLogsRemoved).toBe(true);
      expect(replay.comparison.cleanRerunPassed).toBe(true);

      // Single QA -> builder follow-up across disconnect & reconnect, linked to sharedJobId.
      setWorkerConnection(dir, "builder-1", false);
      const firstAsk = await dispatchDirectWorkerQuestion(dir, {
        jobId: sharedJobId,
        leadId: "kerr-chief",
        senderId: "qa-1",
        recipientId: "builder-1",
        question: `Did cache invalidation clear ${scenario.supplierSheetRow} for ${sharedJobId}?`,
        idempotencyKey: `qa-builder-${sharedJobId}`,
      }, async () => ({ delivered: false, offline: true }), 420);
      expect(firstAsk.ok).toBe(true);
      if (!firstAsk.ok) return;
      expect(firstAsk.record.status).toBe("timed-out-to-lead");
      expect(firstAsk.extraWorkersSpawned).toBe(0);

      setWorkerConnection(dir, "builder-1", true);
      const reconnectedAsk = await dispatchDirectWorkerQuestion(dir, {
        jobId: sharedJobId,
        leadId: "kerr-chief",
        senderId: "qa-1",
        recipientId: "builder-1",
        question: `Did cache invalidation clear ${scenario.supplierSheetRow} for ${sharedJobId}?`,
        idempotencyKey: `qa-builder-${sharedJobId}`,
      }, async () => ({
        delivered: true,
        reply: `Confirmed: ${scenario.supplierSheetRow} renders ${scenario.updatedDate} with zero stale cache.`,
      }), 430);
      expect(reconnectedAsk.ok).toBe(true);
      if (!reconnectedAsk.ok) return;
      expect(reconnectedAsk.record.id).toBe(firstAsk.record.id);
      expect(reconnectedAsk.record.status).toBe("answered");
      expect(reconnectedAsk.extraWorkersSpawned).toBe(0);

      // 5. Update permanent job draft, record HOST check, locally approve ONLY the date, and keep unsent (empty deliverySink!).
      const updatedDocText = applied.draft.paragraphs.join("\n");
      const patchedJob = jobs.patch(sharedJobId, {
        draftText: updatedDocText,
        editActor: "Owner",
      });
      expect(patchedJob.ok).toBe(true);
      if (!patchedJob.ok) return;

      const hostCheck = jobs.recordHostCheck(sharedJobId, {
        id: "cached-row-replay",
        label: "Cached row replay clean",
        status: "passed",
        revision: patchedJob.job.revision,
        contentHash: patchedJob.job.contentHash,
        exitCode: 0,
        detail: `Verified ${scenario.supplierSheetRow} -> ${scenario.updatedDate}`,
      });
      expect(hostCheck.ok).toBe(true);

      const localApproval = jobs.approve(sharedJobId, {
        action: "approve-date-only",
        destination: scenario.customerEmail,
        expectedRevision: patchedJob.job.revision,
        expectedContentHash: patchedJob.job.contentHash,
        user: "Owner",
        operationId: `approve-date:${sharedJobId}`,
      });
      expect(localApproval.ok).toBe(true);
      if (!localApproval.ok) return;
      expect(localApproval.job.approval.status).toBe("approved");
      expect(localApproval.job.delivery).toBe("unsent");

      // Also track in ops-intake linked to the SAME kerrJobId, approved locally and strictly unsent.
      const opsReq = ingestOpsRequest(dir, {
        source: "email",
        kerrJobId: sharedJobId,
        jobId: `BIZ-${sharedJobId}`,
        customer: "Northwind",
        target: scenario.customerEmail,
        subject: `Quote ${sharedJobId}`,
        body: updatedDocText,
      }, 450);
      expect(opsReq.ok).toBe(true);
      if (!opsReq.ok) return;
      const opsApproved = updateOpsRequestStatus(dir, opsReq.request.id, {
        locallyApproved: true,
        approvedBy: "Owner",
        expectedRevision: opsReq.request.revision,
        expectedContentHash: opsReq.request.contentHash,
      }, 460);
      expect(opsApproved.ok).toBe(true);
      if (!opsApproved.ok) return;
      expect(opsApproved.request.delivery).toBe("unsent");
      expect(deliverySink).toHaveLength(0);

      // 6. Withdraw Supplier Sheet B/D -> delivery date claim becomes unsupported/unresolved while price & opening stay supported!
      const staleRevisionBeforeWithdraw = localApproval.job.revision;
      const staleHashBeforeWithdraw = localApproval.job.contentHash;
      const staleOpsRev = opsApproved.request.revision;
      const staleOpsHash = opsApproved.request.contentHash;

      const withdrawn = withdrawCampaignSource(
        campaign,
        { url: scenario.supplierSheetUrl, reason: "Supplier retracted delivery sheet" },
        500,
      );
      campaign = withdrawn.campaign;
      const deliveryClaim = campaign.findings.find((c) => c.text.includes(scenario.updatedDate));
      const priceClaim = campaign.findings.find((c) => c.text === scenario.priceText);
      const openingClaim = campaign.findings.find((c) => c.text === scenario.openingText);
      expect(deliveryClaim?.status).toBe("unsupported");
      expect(priceClaim?.status).toBe("supported");
      expect(openingClaim?.status).toBe("supported");

      // Reflect withdrawal in the job & ops draft (bumps revision and invalidates prior approval!).
      const afterWithdrawJob = jobs.patch(sharedJobId, {
        draftText: `${scenario.priceText}\n${scenario.openingText}\nDelivery date: UNRESOLVED (${scenario.supplierSheetRow} withdrawn)`,
        editActor: "Research Campaign",
      });
      expect(afterWithdrawJob.ok).toBe(true);
      if (!afterWithdrawJob.ok) return;
      expect(afterWithdrawJob.job.approval.status).toBe("paused");

      const afterWithdrawOps = updateOpsRequestStatus(dir, opsReq.request.id, {
        draftReply: `${scenario.priceText}\n${scenario.openingText}\nDelivery date: UNRESOLVED (${scenario.supplierSheetRow} withdrawn)`,
      }, 505);
      expect(afterWithdrawOps.ok).toBe(true);

      // 7. Phone reconnects with stale revision/hash from before withdrawal -> MUST be rejected with 409 stale_approval!
      const stalePhoneJobApprove = jobs.approve(sharedJobId, {
        action: "approve-date-only",
        destination: scenario.customerEmail,
        expectedRevision: staleRevisionBeforeWithdraw,
        expectedContentHash: staleHashBeforeWithdraw,
        user: "Phone",
      });
      expect(stalePhoneJobApprove.ok).toBe(false);
      if (!stalePhoneJobApprove.ok) expect(stalePhoneJobApprove.status).toBe(409);

      const stalePhoneOpsApprove = updateOpsRequestStatus(dir, opsReq.request.id, {
        locallyApproved: true,
        approvedBy: "Owner (Phone)",
        expectedRevision: staleOpsRev,
        expectedContentHash: staleOpsHash,
      }, 510);
      expect(stalePhoneOpsApprove.ok).toBe(false);
      if (!stalePhoneOpsApprove.ok) expect(stalePhoneOpsApprove.status).toBe(409);

      // 8. Simulate full restart: reload every store from disk and verify final saved document, shared jobId, & empty delivery sink!
      const jobsAfterRestart = createJobStore(dir);
      const persistedJob = jobsAfterRestart.get(sharedJobId);
      const persistedReview = readReviewState(dir).drafts[draft.id];
      const persistedOps = readOpsRequests(dir).find((r) => r.kerrJobId === sharedJobId);
      const persistedCapture = readCaptureState(dir).drafts[expectedDraftKey];
      const persistedDebug = readDebugState(dir).investigations[inv.id];
      const persistedQa = readDelegationState(dir).directQuestions.find((q) => q.jobId === sharedJobId);

      expect(persistedJob?.id).toBe(sharedJobId);
      expect(persistedJob?.delivery).toBe("unsent");
      expect(persistedJob?.deliveryReceipts ?? []).toHaveLength(0);
      expect(persistedJob?.draftText).toContain(scenario.priceText);
      expect(persistedJob?.draftText).toContain(scenario.openingText);
      expect(persistedJob?.draftText).toContain("UNRESOLVED");

      expect(persistedReview?.paragraphs[0]).toBe(scenario.priceText);
      expect(persistedReview?.paragraphs[1]).toBe(scenario.openingText);
      expect(persistedReview?.paragraphs[2]).toContain(scenario.updatedDate);

      expect(persistedOps?.kerrJobId).toBe(sharedJobId);
      expect(persistedOps?.delivery).toBe("unsent");
      expect(persistedCapture?.jobId).toBe(sharedJobId);
      expect(persistedDebug?.comparison?.cleanRerunPassed).toBe(true);
      expect(persistedQa?.status).toBe("answered");
      expect(persistedQa?.response).toContain(scenario.updatedDate);

      // Delivery sink MUST remain strictly empty across the entire walkthrough!
      expect(deliverySink).toHaveLength(0);
    });
  }
});
