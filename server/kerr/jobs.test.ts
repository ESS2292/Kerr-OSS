import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { evaluateJobApproval, formatPinsBatchFeedback, rebuildJobHistory } from "../../shared/jobs.ts";
import { createJobStore } from "./jobs.ts";
import { createKerrJobRoutes, KERR_JOBS_PATH } from "../routes/kerr-jobs.ts";
import { ingestOpsRequest, opsEscalationsOf, readOpsRequests, updateOpsRequestStatus } from "./ops-intake.ts";
import type { RouteContext } from "../routes/pass.ts";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kerr-jobs-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function routeReq(path: string, method: string, body?: unknown, scopes: string[] = ["admin"]) {
  const sent: { status: number; body: unknown }[] = [];
  const context = {
    path,
    method,
    url: new URL(`http://127.0.0.1${path}`),
    req: {} as IncomingMessage,
    res: { setHeader() {} } as unknown as ServerResponse,
    auth: { kind: "loopback", scopes } as RouteContext["auth"],
    readBody: async () => body,
    json: (_res: ServerResponse, status: number, payload: unknown) => {
      sent.push({ status, body: payload });
    },
  } as unknown as RouteContext;
  return { context, sent };
}

describe("permanent server-owned job record", () => {
  it("keeps one Job ID across tabs, invalidates approval on edit, and rejects stale approvals", () => {
    const dir = tempDir();
    let clock = 1_000;
    const store = createJobStore(dir, () => clock);

    const created = store.resolveOrCreate({
      title: "Checkout polish",
      threadId: "t-code-1",
      destination: "PR #42 (staging)",
      draftText: "Initial draft",
    });
    expect(created.id).toBe("JOB-001");
    expect(created.revision).toBe(1);
    expect(created.delivery).toBe("unsent");

    // Reopening from another view links chatId/artifactId to the SAME Job ID.
    const same = store.resolveOrCreate({
      title: "Checkout polish",
      threadId: "t-code-1",
      chatId: "chat-9",
      artifactId: "art-5",
    });
    expect(same.id).toBe("JOB-001");
    expect(same.chatId).toBe("chat-9");
    expect(same.artifactId).toBe("art-5");

    // Pass check and approve r1.
    store.patch("JOB-001", { check: { id: "tsc", label: "Typecheck", status: "passed" } });
    const ok1 = store.approve("JOB-001", {
      expectedRevision: 1,
      expectedContentHash: created.contentHash,
      destination: "PR #42 (staging)",
    });
    expect(ok1.ok).toBe(true);
    if (ok1.ok) {
      expect(evaluateJobApproval(ok1.job, clock).ok).toBe(true);
      expect(ok1.job.delivery).toBe("unsent");
    }

    // Edit advances to r2 and immediately pauses/invalidates r1 approval.
    clock = 2_000;
    const edited = store.patch("JOB-001", {
      draftText: "Updated draft after review",
      editSummary: "Changed headline spacing",
    });
    expect(edited.ok).toBe(true);
    if (edited.ok) {
      expect(edited.job.revision).toBe(2);
      expect(edited.job.approval.status).toBe("paused");
      expect(edited.job.approval.invalidatedByRevision).toBe(2);
      expect(evaluateJobApproval(edited.job, clock).stale).toBe(true);
    }

    // Stale approval attempt for r1 MUST be rejected with 409.
    const stale = store.approve("JOB-001", {
      expectedRevision: 1,
      expectedContentHash: created.contentHash,
    });
    expect(stale).toMatchObject({ ok: false, status: 409, code: "stale_approval" });

    // Approving edited r2 BEFORE rerunning checks MUST be rejected with 409 checks_required!
    const current = store.get("JOB-001")!;
    const beforeCheck = store.approve("JOB-001", {
      expectedRevision: current.revision,
      expectedContentHash: current.contentHash,
      destination: "PR #42 (staging)",
    });
    expect(beforeCheck).toMatchObject({ ok: false, status: 409, code: "checks_required" });

    // After host check passes on r2, approving current r2 succeeds and keeps delivery unsent.
    const checkedR2 = store.recordHostCheck("JOB-001", {
      id: "tsc",
      label: "Typecheck",
      status: "passed",
      revision: current.revision,
      contentHash: current.contentHash,
      exitCode: 0,
    });
    expect(checkedR2.ok).toBe(true);
    const ok2 = store.approve("JOB-001", {
      expectedRevision: current.revision,
      expectedContentHash: current.contentHash,
      destination: "PR #42 (staging)",
    });
    expect(ok2.ok).toBe(true);
    if (ok2.ok) expect(ok2.job.delivery).toBe("unsent");
  });

  it("invalidates approval when ONLY destination, attachment, reviewed text, or required test set changes, blocks replay and client-forged checks, and replays history read-only", async () => {
    const dir = tempDir();
    let clock = 10_000;
    const store = createJobStore(dir, () => clock);
    const route = createKerrJobRoutes({
      store,
      runHostCheck: async (job, req) => ({
        id: req.checkId,
        label: req.label ?? "Host Check",
        status: "passed",
        revision: job.revision,
        contentHash: job.contentHash,
        exitCode: 0,
        logRef: `log:${job.id}:r${job.revision}`,
      }),
    });

    const createdRes = routeReq(KERR_JOBS_PATH, "POST", {
      projectId: "proj-alpha",
      title: "Send customer quote",
      threadId: "t-quote-1",
      destination: "dest-a@example.test",
      draftText: "Quote $1,200 for Opening 3.",
      attachmentDigest: "att-sha-1",
      requiredCheckIds: ["verify-quote"],
    });
    await route(createdRes.context);
    expect(createdRes.sent[0]!.status).toBe(200);
    const jobId = (createdRes.sent[0]!.body as { job: { id: string } }).job.id;

    // Negative control: public client PATCH MUST reject forged passing check and sent delivery with 403!
    const forgedCheck = routeReq(`${KERR_JOBS_PATH}/${jobId}`, "PATCH", {
      check: { id: "verify-quote", label: "Fake", status: "passed" },
    });
    await route(forgedCheck.context);
    expect(forgedCheck.sent[0]!.status).toBe(403);

    const forgedDelivery = routeReq(`${KERR_JOBS_PATH}/${jobId}`, "PATCH", { delivery: "sent" });
    await route(forgedDelivery.context);
    expect(forgedDelivery.sent[0]!.status).toBe(403);

    const runCheckAndApprove = async () => {
      const checkReq = routeReq(`${KERR_JOBS_PATH}/${jobId}/checks/run`, "POST", { checkId: "verify-quote" });
      await route(checkReq.context);
      expect(checkReq.sent[0]!.status).toBe(200);
      const job = (checkReq.sent[0]!.body as { job: { revision: number; contentHash: string; destination?: string; attachmentDigest?: string; requiredCheckIds?: string[] } }).job;
      const approveReq = routeReq(`${KERR_JOBS_PATH}/${jobId}/approve`, "POST", {
        expectedRevision: job.revision,
        expectedContentHash: job.contentHash,
        destination: job.destination,
        expectedAttachmentDigest: job.attachmentDigest,
        expectedRequiredCheckIds: job.requiredCheckIds,
        expiresAt: clock + 60_000,
      });
      await route(approveReq.context);
      expect(approveReq.sent[0]!.status).toBe(200);
      return approveReq.sent[0]!.body as { approvalId: string; job: { revision: number; contentHash: string } };
    };

    // 1. Change ONLY destination -> prior approval unusable!
    const app1 = await runCheckAndApprove();
    const changeDest = routeReq(`${KERR_JOBS_PATH}/${jobId}`, "PATCH", { destination: "dest-b@example.test" });
    await route(changeDest.context);
    expect(changeDest.sent[0]!.status).toBe(200);
    expect(evaluateJobApproval(store.get(jobId)!, clock).ok).toBe(false);
    // Attempt to dispatch delivery with approval from dest-a after switching to dest-b -> 409!
    const deliverAfterDestChange = routeReq(`${KERR_JOBS_PATH}/${jobId}/deliver`, "POST", {
      approvalId: app1.approvalId,
      operationId: "op-deliver-1",
      destination: "dest-b@example.test",
    });
    await route(deliverAfterDestChange.context);
    expect(deliverAfterDestChange.sent[0]!.status).toBe(409);

    // 2. Change ONLY attachment -> prior approval unusable!
    await runCheckAndApprove();
    const changeAtt = routeReq(`${KERR_JOBS_PATH}/${jobId}`, "PATCH", { attachmentDigest: "att-sha-2" });
    await route(changeAtt.context);
    expect(evaluateJobApproval(store.get(jobId)!, clock).ok).toBe(false);

    // 3. Change ONLY reviewed text -> prior approval unusable!
    await runCheckAndApprove();
    const changeText = routeReq(`${KERR_JOBS_PATH}/${jobId}`, "PATCH", { draftText: "Quote $1,250 for Opening 3." });
    await route(changeText.context);
    expect(evaluateJobApproval(store.get(jobId)!, clock).ok).toBe(false);

    // 4. Change ONLY required test set -> prior approval unusable!
    await runCheckAndApprove();
    const changeChecks = routeReq(`${KERR_JOBS_PATH}/${jobId}`, "PATCH", { requiredCheckIds: ["verify-quote", "verify-tax"] });
    await route(changeChecks.context);
    expect(evaluateJobApproval(store.get(jobId)!, clock).ok).toBe(false);

    // Satisfy both required checks, test expiry, then single-use delivery & replay refusal.
    const c1 = routeReq(`${KERR_JOBS_PATH}/${jobId}/checks/run`, "POST", { checkId: "verify-quote" });
    await route(c1.context);
    const c2 = routeReq(`${KERR_JOBS_PATH}/${jobId}/checks/run`, "POST", { checkId: "verify-tax" });
    await route(c2.context);
    const jNow = store.get(jobId)!;
    const expiringApprove = routeReq(`${KERR_JOBS_PATH}/${jobId}/approve`, "POST", {
      expectedRevision: jNow.revision,
      expectedContentHash: jNow.contentHash,
      destination: jNow.destination,
      expectedAttachmentDigest: jNow.attachmentDigest,
      expectedRequiredCheckIds: jNow.requiredCheckIds,
      expiresAt: clock + 500,
    });
    await route(expiringApprove.context);
    expect(expiringApprove.sent[0]!.status).toBe(200);
    const expApprovalId = (expiringApprove.sent[0]!.body as { approvalId: string }).approvalId;
    clock += 1_000;
    const deliverExpired = routeReq(`${KERR_JOBS_PATH}/${jobId}/deliver`, "POST", {
      approvalId: expApprovalId,
      operationId: "op-deliver-exp",
      destination: jNow.destination,
    });
    await route(deliverExpired.context);
    expect(deliverExpired.sent[0]!.status).toBe(409);

    // Re-approve fresh and dispatch ONCE.
    const freshApprove = routeReq(`${KERR_JOBS_PATH}/${jobId}/approve`, "POST", {
      expectedRevision: jNow.revision,
      expectedContentHash: jNow.contentHash,
      destination: jNow.destination,
      expectedAttachmentDigest: jNow.attachmentDigest,
      expectedRequiredCheckIds: jNow.requiredCheckIds,
      expiresAt: clock + 60_000,
    });
    await route(freshApprove.context);
    expect(freshApprove.sent[0]!.status).toBe(200);
    const validApprovalId = (freshApprove.sent[0]!.body as { approvalId: string }).approvalId;

    const deliverOk = routeReq(`${KERR_JOBS_PATH}/${jobId}/deliver`, "POST", {
      approvalId: validApprovalId,
      operationId: "op-deliver-final",
      destination: jNow.destination,
    });
    await route(deliverOk.context);
    expect(deliverOk.sent[0]!.status).toBe(200);

    // Replaying the SAME approval with a new operation MUST be rejected with 409!
    const replay = routeReq(`${KERR_JOBS_PATH}/${jobId}/deliver`, "POST", {
      approvalId: validApprovalId,
      operationId: "op-deliver-replay",
      destination: jNow.destination,
    });
    await route(replay.context);
    expect(replay.sent[0]!.status).toBe(409);
    expect(store.get(jobId)!.deliveryReceipts).toHaveLength(1);

    // Replay history twice read-only: deterministic, zero side effects, still 1 delivery receipt.
    const events = store.get(jobId)!.events ?? [];
    const h1 = rebuildJobHistory(events);
    const h2 = rebuildJobHistory(events);
    expect(h1).toEqual(h2);
    expect(h1.eventCount).toBeGreaterThan(0);
    expect(h1.deliveryEvents).toHaveLength(1);
    expect(h1.sideEffectsExecuted).toBe(0);
    expect(store.get(jobId)!.deliveryReceipts).toHaveLength(1);
  });

  it("persists two visual notes at two widths and a paragraph pin across restarts and batches them cleanly", () => {
    const dir = tempDir();
    const store1 = createJobStore(dir, () => 1_000);
    const job = store1.resolveOrCreate({ title: "Landing hero", threadId: "t-1", artifactId: "img-1" });

    const pinA = store1.addPin(job.id, {
      kind: "visual",
      target: "Hero CTA",
      x: 24,
      y: 62,
      viewport: { width: 1280, height: 800, preset: "desktop" },
      note: "Increase button contrast",
      source: { artifactId: "img-1", threadId: "t-1", messageId: "m-10" },
      revision: "abc12345",
    });
    const pinB = store1.addPin(job.id, {
      kind: "visual",
      target: "Nav bar",
      x: 80,
      y: 8,
      viewport: { width: 390, height: 844, preset: "mobile" },
      note: "Prevent wrapping on 390px",
      source: { artifactId: "img-1", threadId: "t-1", messageId: "m-10" },
      revision: "abc12345",
    });
    const pinPara = store1.addPin(job.id, {
      kind: "paragraph",
      target: "Paragraph 2",
      excerpt: "Pricing starts at $49 per seat.",
      note: "Clarify annual discount",
      source: { artifactId: "doc-1", threadId: "t-1", messageId: "m-12" },
      revision: "def67890",
    });
    expect(pinA.ok && pinB.ok && pinPara.ok).toBe(true);

    // Reload store (simulated restart / mobile reopen): all 3 pins survive intact.
    const store2 = createJobStore(dir, () => 2_000);
    const reloaded = store2.get(job.id)!;
    expect(reloaded.pins).toHaveLength(3);
    const batchText = formatPinsBatchFeedback(reloaded.title, reloaded.pins.slice(0, 2));
    expect(batchText).toContain("Hero CTA at (24%, 62%)");
    expect(batchText).toContain("desktop 1280x800");
    expect(batchText).toContain("mobile 390x844");
    expect(batchText).toContain("rev abc12345");

    const sent = store2.markPinsSent(job.id, [reloaded.pins[0]!.id, reloaded.pins[1]!.id], "m-10");
    expect(sent.ok).toBe(true);
    if (sent.ok) {
      expect(sent.sent).toHaveLength(2);
      expect(sent.job.pins[0]!.sentAt).toBe(2_000);
      expect(sent.job.pins[1]!.sentAt).toBe(2_000);
      expect(sent.job.pins[2]!.sentAt).toBeUndefined();
    }
  });

  it("enforces admin scope and stale approval rejection over HTTP routes", async () => {
    const dir = tempDir();
    const store = createJobStore(dir);
    const route = createKerrJobRoutes({ store });

    const denied = routeReq(KERR_JOBS_PATH, "GET", undefined, ["read"]);
    await route(denied.context);
    expect(denied.sent[0]!.status).toBe(403);

    const post = routeReq(KERR_JOBS_PATH, "POST", { title: "Mobile review", threadId: "t-mob", destination: "customer@acme.test" });
    await route(post.context);
    expect(post.sent[0]!.status).toBe(200);
    const jobId = (post.sent[0]!.body as { job: { id: string } }).job.id;

    const patch = routeReq(`${KERR_JOBS_PATH}/${jobId}`, "PATCH", { draftText: "Revised text" });
    await route(patch.context);
    expect(patch.sent[0]!.status).toBe(200);

    const staleApprove = routeReq(`${KERR_JOBS_PATH}/${jobId}/approve`, "POST", { expectedRevision: 1 });
    await route(staleApprove.context);
    expect(staleApprove.sent[0]!.status).toBe(409);
  });
});

describe("ops-intake mobile approval safety", () => {
  it("exposes exact draft, target, revision, and delivery on escalations and rejects stale approvals", () => {
    const dir = tempDir();
    const created = ingestOpsRequest(dir, {
      customer: "Acme Windows",
      target: "quotes@acme.example",
      subject: "North Street Opening 3",
      body: "Please quote 36x48 window",
      requiredFields: ["width", "height"],
      extractedFields: { width: "36 in" },
    }, 1_000);
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const escalations = opsEscalationsOf(readOpsRequests(dir), 1_000);
    expect(escalations).toHaveLength(1);
    expect(escalations[0]).toMatchObject({
      requestId: created.request.id,
      target: "quotes@acme.example",
      revision: 1,
      delivery: "unsent",
    });
    expect(escalations[0]!.draftReply).toContain("height");

    // Edit draft -> increments revision to 2.
    const edited = updateOpsRequestStatus(dir, created.request.id, {
      draftReply: "Please confirm exact height and glass tint for Opening 3.",
    }, 2_000);
    expect(edited.ok).toBe(true);
    if (edited.ok) expect(edited.request.revision).toBe(2);

    // Phone trying to approve r1 after desktop edited to r2 MUST be rejected with 409!
    const stale = updateOpsRequestStatus(dir, created.request.id, {
      status: "completed",
      expectedRevision: 1,
      expectedContentHash: escalations[0]!.contentHash,
    }, 3_000);
    expect(stale).toMatchObject({ ok: false, status: 409, code: "stale_approval", currentRevision: 2 });

    // Approving current r2 succeeds.
    const freshEsc = opsEscalationsOf(readOpsRequests(dir), 3_000)[0]!;
    const ok = updateOpsRequestStatus(dir, created.request.id, {
      status: "completed",
      expectedRevision: freshEsc.revision,
      expectedContentHash: freshEsc.contentHash,
    }, 4_000);
    expect(ok.ok).toBe(true);
  });
});
