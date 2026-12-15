// Phase 5 / Upgrade 06: Recurring Business Operations & Quote Desk Intake Queue.
// Ties every request to a source and stable job ID, suppresses exact duplicates across restarts,
// matches drawing revisions ONLY when (jobId, unit, opening) all match, keeps separate units apart,
// preserves both original & revised drawings, refers incomplete identifiers, never infers missing
// measurements or invents prices, and records local approval separately from outbound sending.
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { readJsonSafe, writeAtomicJson } from "./atomic-json.ts";

export type OpsRequestStatus = "new" | "drafted" | "needs-approval" | "duplicate" | "overdue" | "completed";
export type OpsReviewAction = "review-duplicate" | "request-details" | "review-revision" | "review-draft";

export interface OpsDrawingRef {
  id: string;
  name: string;
  label?: string;
  widthIn?: number;
  heightIn?: number;
  depthIn?: number;
  unit?: string;
  hash?: string;
  note?: string;
}

export interface OpsRequest {
  id: string;
  /** Durable source identifier (e.g. email:msg-101, portal:upload-4) for provenance & dedupe. */
  source?: string;
  /** Business job identifier (e.g. Q-184), kept distinct from Kerr's internal job ID. */
  jobId?: string;
  /** Optional internal Kerr work-order job ID when linked to a Kerr job record. */
  kerrJobId?: string;
  externalRef?: string;
  customer?: string;
  /** Exact destination target (email, channel, or reply thread) shown before approval. */
  target?: string;
  address?: string;
  unit?: string;
  opening?: string;
  subject: string;
  body: string;
  requiredFields: string[];
  extractedFields: Record<string, string>;
  missingFields: string[];
  drawing?: OpsDrawingRef;
  /** Preserves original and revised drawings side by side until the owner confirms a revision. */
  drawings?: OpsDrawingRef[];
  duplicateOfId?: string;
  /** Count of suppressed exact duplicate deliveries (including replays after restart). */
  suppressedDuplicates?: number;
  revisionCandidateOfId?: string;
  revisionDiffSummary?: string;
  revisionConfirmed?: boolean;
  incompleteIdentifiers?: boolean;
  reviewAction?: OpsReviewAction;
  pricePolicy?: "owner-only";
  payloadDigest?: string;
  deadlineAt?: number;
  status: OpsRequestStatus;
  draftReply: string;
  /** Monotonic revision incremented on every draft edit so stale approvals are rejected. */
  revision?: number;
  contentHash?: string;
  /** Local approval is tracked separately from actual outbound sending. */
  locallyApprovedAt?: number;
  locallyApprovedBy?: string;
  delivery?: "unsent" | "sent";
  escalationReason?: string;
  createdAt: number;
  updatedAt: number;
}

export interface OpsIntakeAuditEntry {
  seq: number;
  at: number;
  source?: string;
  jobId?: string;
  requestId: string;
  subject: string;
  outcome:
    | "accepted"
    | "suppressed-duplicate"
    | "held-duplicate"
    | "revision-candidate"
    | "missing-details"
    | "incomplete-identifiers"
    | "overdue";
  note: string;
}

export interface OpsEscalation {
  requestId: string;
  source?: string;
  jobId?: string;
  subject: string;
  customer?: string;
  /** Exact destination target shown on mobile & desktop before tapping Approve. */
  target: string;
  /** Exact draft reply text shown before tapping Approve. */
  draftReply: string;
  revision: number;
  contentHash: string;
  delivery: "unsent" | "sent";
  reviewAction: OpsReviewAction;
  kind: "duplicate" | "missing-details" | "overdue" | "due-soon" | "needs-approval" | "revision";
  reason: string;
  deadlineAt?: number;
  updatedAt: number;
}

function opsDraftHash(subject: string, target: string, draftReply: string, revision: number): string {
  return createHash("sha256").update(`${subject}\0${target}\0${draftReply}\0${revision}`).digest("hex").slice(0, 16);
}

function opsTargetOf(r: Pick<OpsRequest, "target" | "customer" | "externalRef">): string {
  if (r.target?.trim()) return r.target.trim();
  if (r.customer?.trim() && r.externalRef?.trim()) return `${r.customer.trim()} (${r.externalRef.trim()})`;
  if (r.customer?.trim()) return r.customer.trim();
  if (r.externalRef?.trim()) return r.externalRef.trim();
  return "Local draft (no outbound channel)";
}

const MAX_REQUESTS = 200;
const MAX_AUDIT = 500;
const DUE_SOON_MS = 24 * 60 * 60_000;
const intakeFile = (dir: string) => join(dir, "kerr", "ops-intake.json");
const auditFile = (dir: string) => join(dir, "kerr", "ops-intake-audit.json");

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function parseDrawing(raw: unknown): OpsDrawingRef | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const d = raw as Record<string, unknown>;
  const name = typeof d.name === "string" && d.name.trim() ? d.name.trim().slice(0, 140) : "";
  if (!name) return undefined;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
  const widthIn = num(d.widthIn);
  const heightIn = num(d.heightIn);
  const depthIn = num(d.depthIn);
  const unit = typeof d.unit === "string" && d.unit.trim() ? d.unit.trim().slice(0, 20) : "in";
  const providedHash = typeof d.hash === "string" && d.hash.trim() ? d.hash.trim().slice(0, 64) : undefined;
  const hash = providedHash ?? createHash("sha256")
    .update(JSON.stringify({ name, widthIn: widthIn ?? null, heightIn: heightIn ?? null, depthIn: depthIn ?? null, unit }))
    .digest("hex")
    .slice(0, 16);
  return {
    id: typeof d.id === "string" && d.id.trim() ? d.id.trim().slice(0, 80) : `drw-${randomUUID().slice(0, 8)}`,
    name,
    ...(typeof d.label === "string" && d.label.trim() ? { label: d.label.trim().slice(0, 60) } : {}),
    ...(widthIn !== undefined ? { widthIn } : {}),
    ...(heightIn !== undefined ? { heightIn } : {}),
    ...(depthIn !== undefined ? { depthIn } : {}),
    unit,
    hash,
    ...(typeof d.note === "string" && d.note.trim() ? { note: d.note.trim().slice(0, 300) } : {}),
  };
}

function computePayloadDigest(parts: {
  externalRef?: string;
  jobId?: string;
  customer?: string;
  address?: string;
  unit?: string;
  opening?: string;
  subject: string;
  body: string;
  requiredFields: string[];
  extractedFields: Record<string, string>;
  drawing?: OpsDrawingRef;
}): string {
  const canonical = JSON.stringify({
    externalRef: parts.externalRef ?? "",
    jobId: parts.jobId ?? "",
    customer: parts.customer ?? "",
    address: parts.address ?? "",
    unit: parts.unit ?? "",
    opening: parts.opening ?? "",
    subject: parts.subject,
    body: parts.body,
    requiredFields: [...parts.requiredFields].sort(),
    extractedFields: Object.keys(parts.extractedFields).sort().map((k) => [k, parts.extractedFields[k]]),
    drawing: parts.drawing
      ? {
          name: parts.drawing.name,
          widthIn: parts.drawing.widthIn ?? null,
          heightIn: parts.drawing.heightIn ?? null,
          depthIn: parts.drawing.depthIn ?? null,
          hash: parts.drawing.hash ?? "",
        }
      : null,
  });
  return createHash("sha256").update(canonical).digest("hex").slice(0, 20);
}

function describeDrawingDiff(original: OpsDrawingRef | undefined, revised: OpsDrawingRef | undefined): string {
  const changes: string[] = [];
  if (original?.widthIn !== undefined && revised?.widthIn !== undefined && original.widthIn !== revised.widthIn) {
    const delta = revised.widthIn - original.widthIn;
    changes.push(`width changed from ${original.widthIn} in to ${revised.widthIn} in (${delta > 0 ? `+${delta}` : delta} in)`);
  }
  if (original?.heightIn !== undefined && revised?.heightIn !== undefined && original.heightIn !== revised.heightIn) {
    const delta = revised.heightIn - original.heightIn;
    changes.push(`height changed from ${original.heightIn} in to ${revised.heightIn} in (${delta > 0 ? `+${delta}` : delta} in)`);
  }
  if (original?.depthIn !== undefined && revised?.depthIn !== undefined && original.depthIn !== revised.depthIn) {
    const delta = revised.depthIn - original.depthIn;
    changes.push(`depth changed from ${original.depthIn} in to ${revised.depthIn} in (${delta > 0 ? `+${delta}` : delta} in)`);
  }
  if (changes.length === 0) {
    return "The job number, unit, and opening match with an updated drawing. Keep both drawings until the owner confirms the revision.";
  }
  return `The job number, unit, and opening match. The ${changes.join(" and ")}. Keep both drawings until the owner confirms the revision.`;
}

function hasFieldMeasurement(field: string, extractedFields: Record<string, string>, drawing?: OpsDrawingRef): boolean {
  if (extractedFields[field]?.trim()) return true;
  const f = field.toLowerCase();
  if (f === "width" && drawing?.widthIn !== undefined) return true;
  if (f === "height" && drawing?.heightIn !== undefined) return true;
  if (f === "depth" && drawing?.depthIn !== undefined) return true;
  return false;
}

export function readOpsRequests(dir: string): OpsRequest[] {
  const raw = readJsonSafe<unknown>(intakeFile(dir), []);
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is OpsRequest => Boolean(item) && typeof item === "object" && typeof (item as OpsRequest).id === "string");
}

export function readOpsIntakeAudit(dir: string): OpsIntakeAuditEntry[] {
  const raw = readJsonSafe<unknown>(auditFile(dir), []);
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is OpsIntakeAuditEntry => Boolean(item) && typeof item === "object" && typeof (item as OpsIntakeAuditEntry).requestId === "string");
}

function saveOpsRequests(dir: string, list: OpsRequest[]): void {
  writeAtomicJson(intakeFile(dir), list.slice(0, MAX_REQUESTS));
}

function appendIntakeAudit(dir: string, entry: Omit<OpsIntakeAuditEntry, "seq">): void {
  const existing = readOpsIntakeAudit(dir);
  const seq = (existing.at(-1)?.seq ?? 0) + 1;
  const next = [...existing, { seq, ...entry }].slice(-MAX_AUDIT);
  writeAtomicJson(auditFile(dir), next);
}

export function opsEscalationsOf(requests: readonly OpsRequest[], now = Date.now()): OpsEscalation[] {
  const out: OpsEscalation[] = [];
  for (const r of requests) {
    if (r.status === "completed") continue;
    const revision = typeof r.revision === "number" && r.revision >= 1 ? r.revision : 1;
    const target = opsTargetOf(r);
    const contentHash = r.contentHash || opsDraftHash(r.subject, target, r.draftReply, revision);
    const delivery: "unsent" | "sent" = r.delivery === "sent" ? "sent" : "unsent";
    const reviewAction: OpsReviewAction = r.reviewAction
      ?? (r.status === "duplicate"
        ? "review-duplicate"
        : r.revisionCandidateOfId
          ? "review-revision"
          : (r.missingFields.length > 0 || r.incompleteIdentifiers)
            ? "request-details"
            : "review-draft");
    const base = {
      requestId: r.id,
      ...(r.source ? { source: r.source } : {}),
      ...(r.jobId ? { jobId: r.jobId } : {}),
      subject: r.subject,
      customer: r.customer,
      target,
      draftReply: r.draftReply,
      revision,
      contentHash,
      delivery,
      reviewAction,
      deadlineAt: r.deadlineAt,
      updatedAt: r.updatedAt,
    };
    if (r.status === "duplicate") {
      out.push({
        ...base,
        kind: "duplicate",
        reason: r.escalationReason || `Duplicate of request ${r.duplicateOfId ?? "unknown"}.`,
      });
      continue;
    }
    if (r.revisionCandidateOfId && !r.revisionConfirmed) {
      out.push({
        ...base,
        kind: "revision",
        reason: r.revisionDiffSummary || r.escalationReason || `Possible drawing revision of ${r.revisionCandidateOfId}.`,
      });
      continue;
    }
    if (r.deadlineAt && r.deadlineAt < now) {
      out.push({
        ...base,
        kind: "overdue",
        reason: `Deadline passed (${new Date(r.deadlineAt).toLocaleString()}).`,
      });
      continue;
    }
    if (r.missingFields.length > 0 || r.incompleteIdentifiers) {
      out.push({
        ...base,
        kind: "missing-details",
        reason: r.escalationReason || `Missing required details: ${r.missingFields.join(", ")}.`,
      });
      continue;
    }
    if (r.deadlineAt && r.deadlineAt - now <= DUE_SOON_MS) {
      out.push({
        ...base,
        kind: "due-soon",
        reason: `Deadline due within 24h (${new Date(r.deadlineAt).toLocaleString()}).`,
      });
      continue;
    }
    if (r.status === "needs-approval") {
      out.push({
        ...base,
        kind: "needs-approval",
        reason: r.escalationReason || "Draft reply waiting for human approval before sending.",
      });
    }
  }
  return out;
}

export function ingestOpsRequest(
  dir: string,
  input: unknown,
  now = Date.now(),
): {
  ok: true;
  request: OpsRequest;
  duplicate: boolean;
  suppressed?: boolean;
  revisionCandidate?: boolean;
  escalations: OpsEscalation[];
} | { ok: false; error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "request must be a JSON object" };
  }
  const b = input as Record<string, unknown>;
  const subject = typeof b.subject === "string" ? b.subject.trim().slice(0, 160) : "";
  if (!subject) return { ok: false, error: "subject is required" };
  const body = typeof b.body === "string" ? b.body.trim().slice(0, 4000) : "";
  const source = typeof b.source === "string" && b.source.trim() ? b.source.trim().slice(0, 140) : undefined;
  const externalRef = typeof b.externalRef === "string" && b.externalRef.trim() ? b.externalRef.trim().slice(0, 80) : undefined;
  const rawJobId = typeof b.jobId === "string" && b.jobId.trim() ? b.jobId.trim().slice(0, 60) : undefined;
  const kerrJobId = typeof b.kerrJobId === "string" && b.kerrJobId.trim() ? b.kerrJobId.trim().slice(0, 80) : undefined;
  const customer = typeof b.customer === "string" && b.customer.trim() ? b.customer.trim().slice(0, 120) : undefined;
  const target = typeof b.target === "string" && b.target.trim() ? b.target.trim().slice(0, 200) : undefined;
  const address = typeof b.address === "string" && b.address.trim() ? b.address.trim().slice(0, 160) : undefined;
  const unit = typeof b.unit === "string" && b.unit.trim() ? b.unit.trim().slice(0, 60) : undefined;
  const opening = typeof b.opening === "string" && b.opening.trim() ? b.opening.trim().slice(0, 60) : undefined;
  const drawing = parseDrawing(b.drawing);

  const requiredFields = Array.isArray(b.requiredFields)
    ? [...new Set(b.requiredFields.filter((f): f is string => typeof f === "string" && f.trim().length > 0).map((f) => f.trim().slice(0, 60)))]
    : [];
  const extractedFields: Record<string, string> = {};
  if (b.extractedFields && typeof b.extractedFields === "object" && !Array.isArray(b.extractedFields)) {
    for (const [k, v] of Object.entries(b.extractedFields as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) extractedFields[k.trim()] = v.trim().slice(0, 200);
    }
  }
  const deadlineAt = typeof b.deadlineAt === "number" && Number.isFinite(b.deadlineAt) && b.deadlineAt > 0 ? b.deadlineAt : undefined;
  const payloadDigest = computePayloadDigest({
    externalRef,
    jobId: rawJobId,
    customer,
    address,
    unit,
    opening,
    subject,
    body,
    requiredFields,
    extractedFields,
    drawing,
  });

  const existing = readOpsRequests(dir);

  // 1. Exact duplicate suppression (identical source ID or identical canonical payload digest, including after restart!).
  const exactIdx = existing.findIndex((prev) =>
    (source && prev.source && prev.source.toLowerCase() === source.toLowerCase())
    || (prev.payloadDigest && prev.payloadDigest === payloadDigest),
  );
  if (exactIdx !== -1) {
    const prev = existing[exactIdx]!;
    const updatedPrev: OpsRequest = {
      ...prev,
      suppressedDuplicates: (prev.suppressedDuplicates ?? 0) + 1,
      updatedAt: now,
    };
    const next = [...existing];
    next[exactIdx] = updatedPrev;
    saveOpsRequests(dir, next);
    appendIntakeAudit(dir, {
      at: now,
      source,
      jobId: updatedPrev.jobId,
      requestId: updatedPrev.id,
      subject,
      outcome: "suppressed-duplicate",
      note: `Suppressed exact duplicate of ${updatedPrev.id} (total suppressed: ${updatedPrev.suppressedDuplicates}).`,
    });
    return {
      ok: true,
      request: updatedPrev,
      duplicate: true,
      suppressed: true,
      escalations: opsEscalationsOf(next, now),
    };
  }

  // 2. Strict revision matching: suggest a revision ONLY when jobId, unit, AND opening ALL match!
  // Never match by street address alone so separate apartments/units stay completely separate.
  const hasAllRevisionKeys = Boolean(rawJobId && unit && opening);
  const revisionMatch = hasAllRevisionKeys
    ? existing.find((prev) =>
        prev.status !== "duplicate"
        && Boolean(prev.jobId && prev.unit && prev.opening)
        && norm(prev.jobId!) === norm(rawJobId!)
        && norm(prev.unit!) === norm(unit!)
        && norm(prev.opening!) === norm(opening!),
      )
    : undefined;

  // 3. Incomplete identifier check: if street address or jobId overlaps an existing quote,
  //    but unit, opening, or jobId is missing on this drawing/request, refer to the owner instead of guessing.
  const addressOverlap = Boolean(address) && existing.some((prev) => prev.address && norm(prev.address) === norm(address!));
  const jobOverlap = Boolean(rawJobId) && existing.some((prev) => prev.jobId && norm(prev.jobId) === norm(rawJobId!));
  const hasDistinctUnit = Boolean(
    address && unit
    && existing.some((prev) => prev.address && norm(prev.address) === norm(address!) && prev.unit && norm(prev.unit) !== norm(unit!)),
  );
  const incompleteIdentifiers = Boolean(
    !revisionMatch
    && (addressOverlap || jobOverlap)
    && (!rawJobId || !unit || !opening)
    && (Boolean(drawing) || b.isRevision === true || (!externalRef && !hasDistinctUnit)),
  );

  // 4. Near-duplicate check (same externalRef on non-revision, OR same subject+customer when NOT distinguished by different unit/opening/jobId).
  const dupMatch = !revisionMatch && !incompleteIdentifiers
    ? existing.find((prev) => {
        if (prev.status === "completed" || prev.status === "duplicate") return false;
        if (externalRef && prev.externalRef && prev.externalRef.toLowerCase() === externalRef.toLowerCase()) {
          // If both carry explicit distinct units or openings, they are separate jobs, not duplicates!
          if (unit && prev.unit && norm(unit) !== norm(prev.unit)) return false;
          if (opening && prev.opening && norm(opening) !== norm(prev.opening)) return false;
          return true;
        }
        if (unit && prev.unit && norm(unit) !== norm(prev.unit)) return false;
        if (opening && prev.opening && norm(opening) !== norm(prev.opening)) return false;
        if (rawJobId && prev.jobId && norm(rawJobId) !== norm(prev.jobId)) return false;
        return norm(prev.subject) === norm(subject) && (!customer || !prev.customer || norm(prev.customer) === norm(customer));
      })
    : undefined;

  const missingFields = requiredFields.filter((f) => !hasFieldMeasurement(f, extractedFields, drawing));
  const missingIdentifierNames: string[] = [];
  if (incompleteIdentifiers) {
    if (!rawJobId) missingIdentifierNames.push("job number");
    if (!unit) missingIdentifierNames.push("unit/apartment");
    if (!opening) missingIdentifierNames.push("opening number");
  }

  const isDuplicate = Boolean(dupMatch);
  const stableJobId = rawJobId ?? (revisionMatch?.jobId) ?? externalRef ?? `Q-${String(existing.length + 1).padStart(3, "0")}`;

  let status: OpsRequestStatus = "drafted";
  let reviewAction: OpsReviewAction = "review-draft";
  let escalationReason: string | undefined;
  let revisionDiffSummary: string | undefined;
  let drawings: OpsDrawingRef[] | undefined = drawing ? [drawing] : undefined;
  let draftReply = `Received "${subject}" (${stableJobId}). Draft only (no price quoted; unsent). Ready for owner review before replying.`;
  let auditOutcome: OpsIntakeAuditEntry["outcome"] = "accepted";

  if (revisionMatch) {
    status = "needs-approval";
    reviewAction = "review-revision";
    revisionDiffSummary = describeDrawingDiff(revisionMatch.drawing, drawing);
    escalationReason = `Does this replace the first drawing? ${revisionDiffSummary}`;
    const originalDrawing: OpsDrawingRef | undefined = revisionMatch.drawing
      ? { ...revisionMatch.drawing, label: revisionMatch.drawing.label ?? "Original" }
      : undefined;
    const revisedDrawing: OpsDrawingRef | undefined = drawing
      ? { ...drawing, label: drawing.label ?? "Revised" }
      : undefined;
    drawings = [originalDrawing, revisedDrawing].filter((d): d is OpsDrawingRef => Boolean(d));
    draftReply = `Received updated drawing for ${stableJobId}${unit ? ` (${unit}` : ""}${opening ? `, ${opening})` : unit ? ")" : ""}. Does this replace the original drawing? Both drawings are kept until confirmed. Draft only (no price quoted; unsent).`;
    auditOutcome = "revision-candidate";
  } else if (isDuplicate) {
    status = "duplicate";
    reviewAction = "review-duplicate";
    escalationReason = `Possible duplicate of existing request ${dupMatch!.id} ("${dupMatch!.subject}").`;
    draftReply = `[Hold — duplicate of ${dupMatch!.id}] Confirm whether this is a duplicate before replying. Draft only (no price quoted; unsent).`;
    auditOutcome = "held-duplicate";
  } else if (incompleteIdentifiers) {
    status = "needs-approval";
    reviewAction = "request-details";
    escalationReason = `Incomplete identifiers (${missingIdentifierNames.join(", ")}) on a shared address; referred to owner so separate units are not mixed.`;
    draftReply = `Thanks for sending "${subject}". To keep this job separate from other units at ${address ?? "this address"}, please confirm the ${missingIdentifierNames.join(", ")}. Draft only (no price quoted; unsent).`;
    auditOutcome = "incomplete-identifiers";
  } else if (missingFields.length > 0) {
    status = "needs-approval";
    reviewAction = "request-details";
    escalationReason = `Missing required details: ${missingFields.join(", ")}. Never infer measurements.`;
    draftReply = `Thanks for reaching out regarding "${subject}". Before the owner prepares pricing, please confirm the missing measurement(s): ${missingFields.join(", ")}. Draft only (no price quoted; unsent).`;
    auditOutcome = "missing-details";
  } else if (deadlineAt && deadlineAt < now) {
    status = "overdue";
    reviewAction = "review-draft";
    escalationReason = `Request arrived past its deadline (${new Date(deadlineAt).toLocaleString()}).`;
    auditOutcome = "overdue";
  } else if (b.requireApproval !== false) {
    status = "needs-approval";
    reviewAction = "review-draft";
    escalationReason = "Draft reply prepared; waiting for owner approval. Pricing and sending stay with the owner.";
  }

  const resolvedTarget = target ?? opsTargetOf({ target, customer, externalRef });
  const request: OpsRequest = {
    id: `ops-${randomUUID().slice(0, 8)}`,
    ...(source ? { source } : {}),
    jobId: stableJobId,
    ...(kerrJobId ? { kerrJobId } : {}),
    ...(externalRef ? { externalRef } : {}),
    ...(customer ? { customer } : {}),
    target: resolvedTarget,
    ...(address ? { address } : {}),
    ...(unit ? { unit } : {}),
    ...(opening ? { opening } : {}),
    subject,
    body,
    requiredFields,
    extractedFields,
    missingFields,
    ...(drawing ? { drawing } : {}),
    ...(drawings ? { drawings } : {}),
    ...(dupMatch ? { duplicateOfId: dupMatch.id } : {}),
    ...(revisionMatch ? { revisionCandidateOfId: revisionMatch.id, revisionDiffSummary, revisionConfirmed: false } : {}),
    ...(incompleteIdentifiers ? { incompleteIdentifiers: true } : {}),
    reviewAction,
    pricePolicy: "owner-only",
    payloadDigest,
    ...(deadlineAt ? { deadlineAt } : {}),
    status,
    draftReply,
    revision: 1,
    contentHash: opsDraftHash(subject, resolvedTarget, draftReply, 1),
    delivery: "unsent",
    ...(escalationReason ? { escalationReason } : {}),
    createdAt: now,
    updatedAt: now,
  };

  const next = [request, ...existing];
  saveOpsRequests(dir, next);
  appendIntakeAudit(dir, {
    at: now,
    source,
    jobId: stableJobId,
    requestId: request.id,
    subject,
    outcome: auditOutcome,
    note: escalationReason ?? "Queued for owner review.",
  });
  return {
    ok: true,
    request,
    duplicate: isDuplicate,
    suppressed: false,
    revisionCandidate: Boolean(revisionMatch),
    escalations: opsEscalationsOf(next, now),
  };
}

export function sweepOpsDeadlines(dir: string, now = Date.now()): { updated: number; escalations: OpsEscalation[] } {
  const existing = readOpsRequests(dir);
  let updated = 0;
  const next = existing.map((r) => {
    if (r.status === "completed" || r.status === "duplicate") return r;
    if (r.deadlineAt && r.deadlineAt < now && r.status !== "overdue") {
      updated += 1;
      return {
        ...r,
        status: "overdue" as const,
        escalationReason: `Deadline passed (${new Date(r.deadlineAt).toLocaleString()}).`,
        updatedAt: now,
      };
    }
    return r;
  });
  if (updated > 0) saveOpsRequests(dir, next);
  return { updated, escalations: opsEscalationsOf(next, now) };
}

export function updateOpsRequestStatus(
  dir: string,
  id: string,
  patch: {
    status?: OpsRequestStatus;
    draftReply?: string;
    target?: string;
    delivery?: "unsent" | "sent";
    /** Explicit confirmation required to mark an outbound message as sent (keeps approval separate from sending). */
    confirmSend?: boolean;
    locallyApproved?: boolean;
    approvedBy?: string;
    confirmRevision?: boolean;
    expectedRevision?: number;
    expectedContentHash?: string;
  },
  now = Date.now(),
): { ok: true; request: OpsRequest } | { ok: false; status: number; code?: string; error: string; currentRevision?: number; currentContentHash?: string } {
  const existing = readOpsRequests(dir);
  const idx = existing.findIndex((r) => r.id === id);
  if (idx === -1) return { ok: false, status: 404, error: "No such ops request" };
  const prev = existing[idx]!;
  const prevRevision = typeof prev.revision === "number" && prev.revision >= 1 ? prev.revision : 1;
  const prevTarget = opsTargetOf(prev);
  const prevHash = prev.contentHash || opsDraftHash(prev.subject, prevTarget, prev.draftReply, prevRevision);

  // Reject stale approvals when the draft or target changed after the reviewer read it.
  if (typeof patch.expectedRevision === "number" && patch.expectedRevision !== prevRevision) {
    return {
      ok: false,
      status: 409,
      code: "stale_approval",
      error: `Draft changed since review (expected r${patch.expectedRevision}, current is r${prevRevision}). Review the updated draft first.`,
      currentRevision: prevRevision,
      currentContentHash: prevHash,
    };
  }
  if (typeof patch.expectedContentHash === "string" && patch.expectedContentHash && patch.expectedContentHash !== prevHash) {
    return {
      ok: false,
      status: 409,
      code: "stale_approval",
      error: `Draft content changed since review (current hash ${prevHash}). Review the updated draft first.`,
      currentRevision: prevRevision,
      currentContentHash: prevHash,
    };
  }

  // Block unauthorized outbound sending: sending must be explicitly confirmed AND locally approved first.
  // A completed status alone must NEVER authorize sending!
  if (patch.delivery === "sent") {
    const hasExplicitLocalApproval = Boolean(prev.locallyApprovedAt || patch.locallyApproved === true);
    if (patch.confirmSend !== true || !hasExplicitLocalApproval) {
      return {
        ok: false,
        status: 409,
        code: "unauthorized_send",
        error: "Outbound sending is separate from local approval. Approve locally first and pass confirmSend=true.",
        currentRevision: prevRevision,
        currentContentHash: prevHash,
      };
    }
  }

  const nextDraft = typeof patch.draftReply === "string" ? patch.draftReply.trim().slice(0, 4000) : prev.draftReply;
  const nextTarget = typeof patch.target === "string" && patch.target.trim() ? patch.target.trim().slice(0, 200) : prevTarget;
  const edited = nextDraft !== prev.draftReply || nextTarget !== prevTarget;
  const nextRevision = edited ? prevRevision + 1 : prevRevision;
  const nextHash = opsDraftHash(prev.subject, nextTarget, nextDraft, nextRevision);
  // Editing a previously approved draft invalidates the approval and returns it to needs-approval.
  // A bare status="completed" does NOT set locallyApprovedAt unless locallyApproved=true was explicitly passed.
  const approvingLocally = patch.locallyApproved === true;
  const nextStatus: OpsRequestStatus = patch.status
    ?? (patch.locallyApproved === true ? "completed" : (edited && prev.status === "completed" ? "needs-approval" : prev.status));

  const updated: OpsRequest = {
    ...prev,
    target: nextTarget,
    draftReply: nextDraft,
    revision: nextRevision,
    contentHash: nextHash,
    ...(typeof patch.confirmRevision === "boolean" ? { revisionConfirmed: patch.confirmRevision } : {}),
    ...(approvingLocally && !edited
      ? { locallyApprovedAt: now, locallyApprovedBy: patch.approvedBy?.trim().slice(0, 80) || "Owner" }
      : edited ? { locallyApprovedAt: undefined, locallyApprovedBy: undefined } : {}),
    delivery: patch.delivery === "sent" ? "sent" : (prev.delivery ?? "unsent"),
    status: nextStatus,
    updatedAt: now,
  };
  const next = [...existing];
  next[idx] = updated;
  saveOpsRequests(dir, next);
  return { ok: true, request: updated };
}
