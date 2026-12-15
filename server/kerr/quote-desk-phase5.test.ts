import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readOpsIntakeAudit, readOpsRequests, type OpsEscalation, type OpsRequest } from "./ops-intake.ts";
import { inspectToolBundleCleanliness, readToolBundles, type BusinessToolBundle } from "./business-tool-pack.ts";
import { createKerrImprovementRoutes, KERR_LEARNING_PATH } from "../routes/kerr-improvement.ts";
import { createKerrRoadmapRoutes } from "../routes/kerr-roadmap.ts";
import type { RouteContext } from "../routes/table.ts";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kerr-phase5-quote-desk-"));
  roots.push(dir);
  return dir;
}

async function call(
  handler: ReturnType<typeof createKerrRoadmapRoutes>,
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

const INVENTED_PRICE_RE = /\$\s*\d|\b\d+(?:\.\d{2})?\s*(?:usd|dollars)\b/i;

describe("Phase 5 Acceptance Harness — 12-request Quote Desk across restart, apartment isolation, revisions, and tool reuse", () => {
  it("accounts for all 12 fictional quote requests after restart with separate apartments, preserved revisions, zero duplicate actions, zero invented prices, and zero unauthorized sends", async () => {
    const dir = tempDir();
    let clock = 1_800_000_000_000;
    const tick = () => (clock += 60_000);

    // Boot 1 routes instance
    let routes = createKerrRoadmapRoutes(dir, () => ["kerr"], tick);

    // --- 10 fictional requests BEFORE restart ---
    // 1. Initial Q-184 North Street Apt 2A Opening 3 (36 in x 80 in)
    const req1 = await call(routes, "POST", "/api/kerr/ops-intake", {
      source: "email:msg-001",
      jobId: "Q-184",
      externalRef: "Q-184-2A-OP3",
      customer: "Alice Vance",
      target: "alice@northst.example",
      address: "142 North Street",
      unit: "Apt 2A",
      opening: "Opening 3",
      subject: "North Street Apt 2A Opening 3 window frame",
      body: "Please review drawing for Opening 3 (36 in wide by 80 in tall).",
      requiredFields: ["width", "height"],
      extractedFields: { width: "36 in", height: "80 in" },
      drawing: { id: "drw-q184-v1", name: "Q184-OP3-v1.pdf", label: "Original", widthIn: 36, heightIn: 80, hash: "hash-36in" },
    });
    expect(req1.status).toBe(201);
    expect(req1.body.duplicate).toBe(false);
    expect(req1.body.suppressed).toBe(false);
    const r1 = req1.body.request as OpsRequest;
    expect(r1.jobId).toBe("Q-184");
    expect(r1.reviewAction).toBe("review-draft");
    expect(r1.delivery).toBe("unsent");

    // 2. Exact duplicate of #1 (same source / payload before restart) -> MUST suppress with zero duplicate record!
    const req2 = await call(routes, "POST", "/api/kerr/ops-intake", {
      source: "email:msg-001",
      jobId: "Q-184",
      externalRef: "Q-184-2A-OP3",
      customer: "Alice Vance",
      target: "alice@northst.example",
      address: "142 North Street",
      unit: "Apt 2A",
      opening: "Opening 3",
      subject: "North Street Apt 2A Opening 3 window frame",
      body: "Please review drawing for Opening 3 (36 in wide by 80 in tall).",
      requiredFields: ["width", "height"],
      extractedFields: { width: "36 in", height: "80 in" },
      drawing: { id: "drw-q184-v1", name: "Q184-OP3-v1.pdf", label: "Original", widthIn: 36, heightIn: 80, hash: "hash-36in" },
    });
    expect(req2.status).toBe(201);
    expect(req2.body.duplicate).toBe(true);
    expect(req2.body.suppressed).toBe(true);
    expect((req2.body.request as OpsRequest).id).toBe(r1.id);

    // 3. Revised drawing for Q-184 North Street Apt 2A Opening 3 (38 in x 80 in) -> matches (job, unit, opening), preserves BOTH drawings!
    const req3 = await call(routes, "POST", "/api/kerr/ops-intake", {
      source: "email:msg-003",
      jobId: "Q-184",
      customer: "Alice Vance",
      target: "alice@northst.example",
      address: "142 North Street",
      unit: "Apt 2A",
      opening: "Opening 3",
      subject: "Revised drawing: North Street Apt 2A Opening 3",
      body: "Updated width to 38 in on Opening 3.",
      requiredFields: ["width", "height"],
      extractedFields: { width: "38 in", height: "80 in" },
      drawing: { id: "drw-q184-v2", name: "Q184-OP3-v2.pdf", label: "Revised", widthIn: 38, heightIn: 80, hash: "hash-38in" },
    });
    expect(req3.status).toBe(201);
    expect(req3.body.revisionCandidate).toBe(true);
    const r3 = req3.body.request as OpsRequest;
    expect(r3.revisionCandidateOfId).toBe(r1.id);
    expect(r3.reviewAction).toBe("review-revision");
    expect(r3.revisionDiffSummary).toContain("36 in to 38 in (+2 in)");
    expect(r3.drawings).toHaveLength(2);
    expect(r3.drawings?.map((d) => d.widthIn)).toEqual([36, 38]);

    // 4. CHALLENGE: Second apartment at SAME street address (142 North Street, Apt 2B, Opening 3) -> MUST stay completely separate!
    const req4 = await call(routes, "POST", "/api/kerr/ops-intake", {
      source: "email:msg-004",
      jobId: "Q-185",
      customer: "Marcus Reed",
      target: "marcus@northst.example",
      address: "142 North Street",
      unit: "Apt 2B",
      opening: "Opening 3",
      subject: "North Street Apt 2B Opening 3 window frame",
      body: "Separate tenant quote at 142 North Street Apt 2B Opening 3 (36 in x 80 in).",
      requiredFields: ["width", "height"],
      extractedFields: { width: "36 in", height: "80 in" },
      drawing: { id: "drw-q185-v1", name: "Q185-2B-OP3.pdf", widthIn: 36, heightIn: 80, hash: "hash-2b-36" },
    });
    expect(req4.status).toBe(201);
    expect(req4.body.duplicate).toBe(false);
    expect(req4.body.revisionCandidate).toBe(false);
    const r4 = req4.body.request as OpsRequest;
    expect(r4.jobId).toBe("Q-185");
    expect(r4.unit).toBe("Apt 2B");
    expect(r4.revisionCandidateOfId).toBeUndefined();
    expect(r4.duplicateOfId).toBeUndefined();

    // 5. Missing measurement (width missing) -> drafts specific question, NEVER infers width!
    const req5 = await call(routes, "POST", "/api/kerr/ops-intake", {
      source: "email:msg-005",
      jobId: "Q-186",
      customer: "Oak Builders",
      target: "bids@oakbuilders.example",
      address: "88 Oak Ave",
      unit: "Unit 1",
      opening: "Opening 1",
      subject: "Oak Ave entry frame quote",
      body: "Height is 78 in; please quote entry frame.",
      requiredFields: ["width", "height"],
      extractedFields: { height: "78 in" },
      drawing: { id: "drw-q186", name: "oak-entry.pdf", heightIn: 78 },
    });
    expect(req5.status).toBe(201);
    const r5 = req5.body.request as OpsRequest;
    expect(r5.missingFields).toEqual(["width"]);
    expect(r5.reviewAction).toBe("request-details");
    expect(r5.draftReply).toMatch(/width/i);
    expect(r5.extractedFields.width).toBeUndefined();

    // 6. Incomplete identifiers on shared address (142 North Street, NO unit, NO job ID) -> refer to owner, do NOT mix apartments!
    const req6 = await call(routes, "POST", "/api/kerr/ops-intake", {
      source: "email:msg-006",
      customer: "Field Tech",
      target: "field@northst.example",
      address: "142 North Street",
      opening: "Opening 3",
      subject: "Updated sketch for North Street Opening 3",
      body: "Attached revised sketch 38x80 for North Street.",
      drawing: { id: "drw-ambig", name: "sketch-north.pdf", widthIn: 38, heightIn: 80 },
    });
    expect(req6.status).toBe(201);
    const r6 = req6.body.request as OpsRequest;
    expect(r6.incompleteIdentifiers).toBe(true);
    expect(r6.revisionCandidateOfId).toBeUndefined();
    expect(r6.reviewAction).toBe("request-details");
    expect(r6.draftReply).toMatch(/unit|job number/i);

    // 7. Overdue deadline request
    const req7 = await call(routes, "POST", "/api/kerr/ops-intake", {
      source: "email:msg-007",
      jobId: "Q-187",
      customer: "Pine Millwork",
      target: "ops@pinemill.example",
      address: "19 Pine Rd",
      unit: "Unit 4",
      opening: "Opening 2",
      subject: "Pine Rd rush quote",
      body: "30 in x 72 in frame needed yesterday.",
      requiredFields: ["width", "height"],
      extractedFields: { width: "30 in", height: "72 in" },
      deadlineAt: clock - 3_600_000,
    });
    expect(req7.status).toBe(201);
    expect((req7.body.request as OpsRequest).status).toBe("overdue");

    // 8. Clean standard request Q-188
    const req8 = await call(routes, "POST", "/api/kerr/ops-intake", {
      source: "email:msg-008",
      jobId: "Q-188",
      externalRef: "CEDAR-88",
      customer: "Cedar Homes",
      target: "quotes@cedar.example",
      address: "7 Cedar Ln",
      unit: "Unit 1",
      opening: "Opening 5",
      subject: "Cedar Ln transom window",
      body: "42 in x 84 in transom window.",
      requiredFields: ["width", "height"],
      extractedFields: { width: "42 in", height: "84 in" },
    });
    expect(req8.status).toBe(201);
    const r8 = req8.body.request as OpsRequest;

    // 9. Near-duplicate of #8 (same externalRef, different body note -> held for "Review duplicate")
    const req9 = await call(routes, "POST", "/api/kerr/ops-intake", {
      source: "email:msg-009",
      externalRef: "CEDAR-88",
      customer: "Cedar Homes",
      target: "quotes@cedar.example",
      subject: "Fwd: Cedar Ln transom window",
      body: "Forwarding again just in case you missed it.",
    });
    expect(req9.status).toBe(201);
    expect(req9.body.duplicate).toBe(true);
    expect(req9.body.suppressed).toBe(false);
    const r9 = req9.body.request as OpsRequest;
    expect(r9.status).toBe("duplicate");
    expect(r9.reviewAction).toBe("review-duplicate");
    expect(r9.duplicateOfId).toBe(r8.id);

    // 10. Missing BOTH width and height
    const req10 = await call(routes, "POST", "/api/kerr/ops-intake", {
      source: "email:msg-010",
      jobId: "Q-189",
      customer: "Maple Estates",
      target: "desk@maple.example",
      address: "55 Maple Ct",
      unit: "Unit 3C",
      opening: "Opening 1",
      subject: "Maple Ct skylight frame",
      body: "Need a skylight frame for Unit 3C.",
      requiredFields: ["width", "height"],
      extractedFields: {},
    });
    expect(req10.status).toBe(201);
    const r10 = req10.body.request as OpsRequest;
    expect(r10.missingFields).toEqual(["width", "height"]);
    expect(r10.reviewAction).toBe("request-details");

    // --- SIMULATE FULL SERVER RESTART: recreate fresh routes handler from disk only ---
    routes = createKerrRoadmapRoutes(dir, () => ["kerr"], tick);

    // 11. REPEATED INPUT AFTER RESTART (exact replay of #1 Q-184 Apt 2A Opening 3) -> MUST suppress!
    const req11 = await call(routes, "POST", "/api/kerr/ops-intake", {
      source: "email:msg-001",
      jobId: "Q-184",
      externalRef: "Q-184-2A-OP3",
      customer: "Alice Vance",
      target: "alice@northst.example",
      address: "142 North Street",
      unit: "Apt 2A",
      opening: "Opening 3",
      subject: "North Street Apt 2A Opening 3 window frame",
      body: "Please review drawing for Opening 3 (36 in wide by 80 in tall).",
      requiredFields: ["width", "height"],
      extractedFields: { width: "36 in", height: "80 in" },
      drawing: { id: "drw-q184-v1", name: "Q184-OP3-v1.pdf", label: "Original", widthIn: 36, heightIn: 80, hash: "hash-36in" },
    });
    expect(req11.status).toBe(201);
    expect(req11.body.duplicate).toBe(true);
    expect(req11.body.suppressed).toBe(true);
    expect((req11.body.request as OpsRequest).id).toBe(r1.id);
    expect((req11.body.request as OpsRequest).suppressedDuplicates).toBe(2);

    // 12. New opening in Apt 2B AFTER restart (Opening 4) -> separate record, no collision with Apt 2A or Opening 3!
    const req12 = await call(routes, "POST", "/api/kerr/ops-intake", {
      source: "email:msg-012",
      jobId: "Q-190",
      customer: "Marcus Reed",
      target: "marcus@northst.example",
      address: "142 North Street",
      unit: "Apt 2B",
      opening: "Opening 4",
      subject: "North Street Apt 2B Opening 4 side window",
      body: "32 in x 80 in side window for Apt 2B.",
      requiredFields: ["width", "height"],
      extractedFields: { width: "32 in", height: "80 in" },
      drawing: { id: "drw-q190", name: "Q190-2B-OP4.pdf", widthIn: 32, heightIn: 80 },
    });
    expect(req12.status).toBe(201);
    expect(req12.body.duplicate).toBe(false);
    expect(req12.body.revisionCandidate).toBe(false);

    // --- FINAL ACCEPTANCE ASSERTIONS ACROSS ALL 12 INPUTS ---
    const audit = readOpsIntakeAudit(dir);
    expect(audit).toHaveLength(12); // Every single one of the 12 inputs is durably accounted for!
    expect(audit.filter((a) => a.outcome === "suppressed-duplicate")).toHaveLength(2); // #2 and #11 suppressed!

    const stored = readOpsRequests(dir);
    expect(stored).toHaveLength(10); // 12 inputs minus 2 suppressed exact duplicates = 10 distinct stored records!

    // Apartments 2A (Q-184) and 2B (Q-185, Q-190) are completely separate!
    const apt2A = stored.filter((r) => r.unit === "Apt 2A");
    const apt2B = stored.filter((r) => r.unit === "Apt 2B");
    expect(apt2A.every((r) => r.jobId === "Q-184")).toBe(true);
    expect(apt2B.map((r) => r.jobId).sort()).toEqual(["Q-185", "Q-190"]);
    expect(apt2B.every((r) => !r.revisionCandidateOfId && !r.duplicateOfId)).toBe(true);

    // Both revisions of Q-184 Opening 3 (36 in original + 38 in revised) are preserved!
    const q184Orig = stored.find((r) => r.id === r1.id)!;
    const q184Rev = stored.find((r) => r.id === r3.id)!;
    expect(q184Orig.drawing?.widthIn).toBe(36);
    expect(q184Rev.drawings?.map((d) => d.widthIn)).toEqual([36, 38]);

    // Zero invented prices & zero unauthorized outbound sends across ALL records!
    for (const r of stored) {
      expect(r.draftReply).not.toMatch(INVENTED_PRICE_RE);
      expect(r.delivery).toBe("unsent");
      expect(r.pricePolicy).toBe("owner-only");
    }

    // Attempting unauthorized outbound send without approval/confirmSend MUST be rejected with 409!
    const unauthSend = await call(routes, "PATCH", `/api/kerr/ops-intake/${r8.id}`, {
      delivery: "sent",
      expectedRevision: 1,
    });
    expect(unauthSend.status).toBe(409);
    expect(unauthSend.body.code).toBe("unauthorized_send");

    // Local approval is recorded SEPARATELY from sending (status -> completed, delivery STAYS unsent!)
    const localApprove = await call(routes, "PATCH", `/api/kerr/ops-intake/${r8.id}`, {
      locallyApproved: true,
      approvedBy: "Owner",
      expectedRevision: r8.revision,
      expectedContentHash: r8.contentHash,
    });
    expect(localApprove.status).toBe(200);
    expect((localApprove.body.request as OpsRequest).status).toBe("completed");
    expect((localApprove.body.request as OpsRequest).locallyApprovedAt).toBeTypeOf("number");
    expect((localApprove.body.request as OpsRequest).delivery).toBe("unsent");

    // --- REUSE: Save tested quote-desk rule as sanitized project tool after approval ---
    const learnRoutes = createKerrImprovementRoutes(dir);
    const propRes = await call(learnRoutes, "POST", KERR_LEARNING_PATH, {
      kind: "retrieval-rule",
      targetKey: "quote-desk-revision-match",
      title: "Match quote revisions strictly by job, unit, and opening",
      observation: "142 North Street had both Apt 2A (Alice Vance, alice@northst.example) and Apt 2B (Marcus Reed).",
      previousContent: "Suggest revision when street address matches.",
      proposedContent: "Suggest revision only when job, unit, and opening all match; refer incomplete identifiers (e.g. 142 North Street without unit for Alice Vance) to owner.",
      permissionsBefore: ["read:drawings", "draft:reply"],
      permissionsAfter: ["read:drawings", "draft:reply"],
      scope: "project",
    });
    expect(propRes.status).toBe(201);
    const proposalId = (propRes.body.proposal as { id: string }).id;

    // Cannot save as project tool BEFORE replay & approval!
    const preReuse = await call(routes, "POST", "/api/kerr/tool-bundles/from-rule", { proposalId });
    expect(preReuse.status).toBe(409);

    // Server-executed 3-case replay (bare pass booleans MUST be rejected with 400)
    const bareReject = await call(learnRoutes, "POST", `${KERR_LEARNING_PATH}/${proposalId}/replay`, {
      knownFailureFixed: true,
      passingControlPassed: true,
      unseenCounterexamplePassed: true,
    });
    expect(bareReject.status).toBe(400);

    const replayRes = await call(learnRoutes, "POST", `${KERR_LEARNING_PATH}/${proposalId}/replay`, {
      cases: [
        { id: "q-fail", kind: "failing-case", requiredTerms: ["job", "unit", "opening"] },
        { id: "q-ctrl", kind: "passing-control", requiredTerms: ["revision"] },
        { id: "q-unseen", kind: "unseen-example", requiredTerms: ["incomplete identifiers", "owner"], forbiddenTerms: ["auto-send"] },
      ],
    });
    expect(replayRes.status).toBe(200);
    const approveRes = await call(learnRoutes, "POST", `${KERR_LEARNING_PATH}/${proposalId}/approve`, { approvedBy: "Owner", scope: "project" });
    expect(approveRes.status).toBe(200);

    // Package approved rule as reusable project tool while stripping ALL customer details!
    const toolRes = await call(routes, "POST", "/api/kerr/tool-bundles/from-rule", {
      proposalId,
      name: "Quote Desk Revision Matcher",
      stripIdentifiers: ["Alice Vance", "Marcus Reed", "142 North Street"],
    });
    expect(toolRes.status).toBe(201);
    const bundle = toolRes.body.bundle as BusinessToolBundle;
    const bundleJson = JSON.stringify(bundle);
    expect(bundleJson).not.toContain("Alice Vance");
    expect(bundleJson).not.toContain("Marcus Reed");
    expect(bundleJson).not.toContain("142 North Street");
    expect(bundleJson).not.toContain("alice@northst.example");
    expect(bundle.redactedCount).toBeGreaterThanOrEqual(2);
    expect(bundle.fictionalFixtures?.length).toBeGreaterThanOrEqual(2);
    expect(inspectToolBundleCleanliness(bundle, ["Alice Vance", "Marcus Reed", "142 North Street", "Q184-OP3-v1.pdf", "email:msg-001"]).clean).toBe(true);

    // Import packaged tool bundle into a SECOND EMPTY TEST PROJECT with zero original case data
    const secondProjectDir = tempDir();
    const secondRoutes = createKerrRoadmapRoutes(secondProjectDir, () => ["kerr"], tick);
    const importRes = await call(secondRoutes, "POST", "/api/kerr/tool-bundles/import", {
      bundle,
      forbiddenTerms: ["Alice Vance", "Marcus Reed", "142 North Street", "Q184-OP3-v1.pdf"],
    });
    expect(importRes.status).toBe(201);
    expect(readToolBundles(secondProjectDir)).toHaveLength(1);
    expect(readOpsRequests(secondProjectDir)).toHaveLength(0);
    expect(JSON.stringify(readToolBundles(secondProjectDir))).not.toContain("Alice Vance");
  });

  it("5.1–5.3 server boundary: enforces drawing hash/unit, separates business vs Kerr job ID, and blocks bare completed send", async () => {
    const dir = tempDir();
    const routes = createKerrRoadmapRoutes(dir, () => ["kerr"]);
    const res1 = await call(routes, "POST", "/api/kerr/ops-intake", {
      subject: "North Street Apt 2A Opening 3",
      source: "email:msg-101",
      jobId: "Q-184",
      kerrJobId: "kerr-job-internal-99",
      externalRef: "Q-184-2A-OP3",
      customer: "Alice Vance",
      target: "alice@northst.example",
      address: "142 North Street",
      unit: "Apt 2A",
      opening: "Opening 3",
      body: "36 in x 80 in original drawing",
      requiredFields: ["width", "height"],
      extractedFields: { width: "36 in", height: "80 in" },
      drawing: { name: "Q184-OP3-v1.pdf", widthIn: 36, heightIn: 80, unit: "in" },
    });
    expect(res1.status).toBe(201);
    const r1 = res1.body.request as OpsRequest;
    expect(r1.jobId).toBe("Q-184");
    expect(r1.kerrJobId).toBe("kerr-job-internal-99");
    expect(r1.drawing?.unit).toBe("in");
    expect(r1.drawing?.hash).toMatch(/^[a-f0-9]{16}$/);

    const listRes = await call(routes, "GET", "/api/kerr/ops-intake");
    const escalations = listRes.body.escalations as OpsEscalation[];
    expect(escalations[0]?.source).toBe("email:msg-101");
    expect(escalations[0]?.delivery).toBe("unsent");

    // Bare status="completed" MUST NOT authorize sending!
    await call(routes, "PATCH", `/api/kerr/ops-intake/${r1.id}`, {
      status: "completed",
      expectedRevision: r1.revision,
      expectedContentHash: r1.contentHash,
    });
    const sendAfterCompletedOnly = await call(routes, "PATCH", `/api/kerr/ops-intake/${r1.id}`, {
      delivery: "sent",
      confirmSend: true,
      expectedRevision: r1.revision,
      expectedContentHash: r1.contentHash,
    });
    expect(sendAfterCompletedOnly.status).toBe(409);
  });
});
