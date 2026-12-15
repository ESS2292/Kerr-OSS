// Shared contract for Kerr's permanent server-owned Job record across Brain, Agents, Chats, Code, and Phone.
// Pure types and validation logic (zero Node/DOM imports).

export type JobDeliveryState = "unsent" | "sent";
export type JobApprovalStatus = "none" | "pending" | "approved" | "paused" | "rejected";
export type JobCheckStatus = "passed" | "failed" | "unchecked" | "skipped";

export interface JobCheckRecord {
  id: string;
  label: string;
  status: JobCheckStatus;
  revision: number;
  contentHash?: string;
  detail?: string;
  at: number;
  /** Host-issued binding fields (Upgrade 1.1 & 2.2). */
  jobId?: string;
  taskId?: string;
  attemptId?: string;
  turnId?: string;
  planDigest?: string;
  environment?: string;
  exitCode?: number | null;
  logRef?: string;
  issuedBy?: "host" | "client" | "legacy";
}

export interface JobPin {
  id: string;
  kind: "visual" | "paragraph";
  /** Element label, selector, or paragraph label (e.g. "Header CTA" or "Paragraph 2"). */
  target: string;
  /** Percentage coordinates for visual image pins. */
  x?: number;
  y?: number;
  /** Viewport captured when the pin was created. */
  viewport?: { width: number; height: number; preset?: "desktop" | "mobile" };
  /** Optional crop region for visual pins. */
  crop?: { x: number; y: number; width: number; height: number };
  /** Short excerpt for paragraph pins. */
  excerpt?: string;
  note: string;
  source: {
    artifactId?: string;
    threadId?: string;
    messageId?: string;
    path?: string;
  };
  /** Revision / content digest the pin was authored against. */
  revision: string;
  createdAt: number;
  sentAt?: number;
  sentTurnId?: string;
  sentBatchId?: string;
}

export interface JobApproval {
  approvalId?: string;
  status: JobApprovalStatus;
  action: string;
  user?: string;
  destination: string;
  revision: number;
  contentHash: string;
  attachmentDigest?: string;
  requiredCheckIds?: string[];
  expiresAt?: number;
  decidedAt?: number;
  consumedAt?: number;
  consumedByReceiptId?: string;
  invalidatedByRevision?: number;
  invalidatedReason?: string;
}

export interface JobDeliveryReceipt {
  id: string;
  approvalId: string;
  operationId: string;
  destination: string;
  revision: number;
  contentHash: string;
  attachmentDigest?: string;
  deliveredBy: string;
  at: number;
}

export interface JobProvenanceEntry {
  id: string;
  at: number;
  kind: "request" | "edit" | "check" | "pin" | "handoff" | "approval" | "delivery";
  actor: string;
  summary: string;
  detail?: string;
  revision: number;
  operationId?: string;
  parentEventId?: string;
  seq?: number;
}

export interface JobLedgerEvent extends JobProvenanceEntry {
  seq: number;
  operationId: string;
}

export interface JobRecord {
  /** Permanent human-readable server-owned ID, e.g. JOB-001. */
  id: string;
  projectId?: string;
  title: string;
  host: string;
  /** Request info */
  requestedBy: string;
  instruction: string;
  /** Cross-view links so opening in any tab preserves the exact same job. */
  threadId?: string;
  turnId?: string;
  attemptId?: string;
  chatId?: string;
  artifactId?: string;
  cwd?: string;
  workerId?: string;
  workerName?: string;
  /** Monotonic revision incremented on every output, attachment, destination, or required-check change. */
  revision: number;
  contentHash: string;
  attachmentDigest?: string;
  /** Frozen check IDs required to pass on the current revision before approval/delivery. */
  requiredCheckIds?: string[];
  /** Unsent manual notes / document draft preserved across tab switches and reloads. */
  draftText: string;
  unsentNotes: string;
  /** Exact target destination (recipient, branch, PR, channel) shown before approval. */
  destination: string;
  /** Latest verification checks with the revision each check ran against. */
  checks: JobCheckRecord[];
  /** Visual & paragraph review pins persisted on the server. */
  pins: JobPin[];
  /** Approval bound to one action, destination, revision, contentHash, attachmentDigest, required checks, and expiry. */
  approval: JobApproval;
  /** Delivery is tracked separately from local approval. */
  delivery: JobDeliveryState;
  deliveryReceipts?: JobDeliveryReceipt[];
  /** Ordered append-only event log deduplicated by operationId. */
  events?: JobLedgerEvent[];
  provenance: JobProvenanceEntry[];
  createdAt: number;
  updatedAt: number;
}

export interface JobApprovalValidity {
  ok: boolean;
  stale: boolean;
  expired: boolean;
  consumed?: boolean;
  reason?: string;
  lastCheckedRevision: number | null;
}

export function canonicalDestination(value: string | undefined | null): string {
  return (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function sameCheckSet(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = [...new Set((a ?? []).map((s) => s.trim()).filter(Boolean))].sort();
  const right = [...new Set((b ?? []).map((s) => s.trim()).filter(Boolean))].sort();
  return left.length === right.length && left.every((id, i) => id === right[i]);
}

/**
 * Checks whether a job's approval is still valid for the current revision, contentHash,
 * canonical destination, attachmentDigest, required checks, expiry, and single-use consumption.
 */
export function evaluateJobApproval(job: JobRecord, now = Date.now()): JobApprovalValidity {
  const hostPassedChecks = job.checks.filter((c) => c.status === "passed" && c.issuedBy !== "client");
  const lastCheckedRevision = hostPassedChecks.length
    ? Math.max(...hostPassedChecks.map((c) => c.revision))
    : null;
  if (job.approval.status === "paused") {
    return {
      ok: false,
      stale: true,
      expired: false,
      reason: job.approval.invalidatedReason || `Job changed after review (now r${job.revision}). Rerun checks before approving.`,
      lastCheckedRevision,
    };
  }
  if (job.approval.status !== "approved") {
    return { ok: false, stale: false, expired: false, lastCheckedRevision };
  }
  if (typeof job.approval.consumedAt === "number") {
    return {
      ok: false,
      stale: false,
      expired: false,
      consumed: true,
      reason: "Approval was already consumed by a completed delivery and cannot be replayed.",
      lastCheckedRevision,
    };
  }
  if (job.approval.revision !== job.revision || job.approval.contentHash !== job.contentHash) {
    return {
      ok: false,
      stale: true,
      expired: false,
      reason: `Revision ${job.approval.revision} was approved, but current content is revision ${job.revision}.`,
      lastCheckedRevision,
    };
  }
  if (canonicalDestination(job.approval.destination) !== canonicalDestination(job.destination)) {
    return {
      ok: false,
      stale: true,
      expired: false,
      reason: `Destination changed from "${job.approval.destination}" to "${job.destination}" after approval.`,
      lastCheckedRevision,
    };
  }
  if ((job.approval.attachmentDigest ?? "") !== (job.attachmentDigest ?? "")) {
    return {
      ok: false,
      stale: true,
      expired: false,
      reason: "Attachments changed after approval.",
      lastCheckedRevision,
    };
  }
  if (!sameCheckSet(job.approval.requiredCheckIds, job.requiredCheckIds)) {
    return {
      ok: false,
      stale: true,
      expired: false,
      reason: "Required verification checks changed after approval.",
      lastCheckedRevision,
    };
  }
  if (typeof job.approval.expiresAt === "number" && job.approval.expiresAt <= now) {
    return {
      ok: false,
      stale: false,
      expired: true,
      reason: "Approval expired. Review the current revision again.",
      lastCheckedRevision,
    };
  }
  const required = (job.requiredCheckIds?.length ? job.requiredCheckIds : job.checks.map((c) => c.id));
  if (required.length > 0) {
    const missing = required.filter((checkId) => !hostPassedChecks.some((c) =>
      c.id === checkId &&
      c.revision === job.revision &&
      (!c.contentHash || c.contentHash === job.contentHash),
    ));
    if (missing.length > 0) {
      return {
        ok: false,
        stale: true,
        expired: false,
        reason: `Current revision r${job.revision} is missing passing host checks: ${missing.join(", ")}.`,
        lastCheckedRevision,
      };
    }
  }
  return { ok: true, stale: false, expired: false, lastCheckedRevision };
}

export interface RebuiltJobHistory {
  eventCount: number;
  latestRevision: number;
  operationIds: string[];
  checkEvents: JobLedgerEvent[];
  approvalEvents: JobLedgerEvent[];
  deliveryEvents: JobLedgerEvent[];
  sideEffectsExecuted: 0;
}

/** Pure read-only replay of append-only job ledger events without executing any side effects or charges. */
export function rebuildJobHistory(events: readonly JobLedgerEvent[]): RebuiltJobHistory {
  const ordered = [...events].sort((a, b) => a.seq - b.seq || a.at - b.at);
  const seenOps = new Set<string>();
  const deduped: JobLedgerEvent[] = [];
  for (const event of ordered) {
    if (seenOps.has(event.operationId)) continue;
    seenOps.add(event.operationId);
    deduped.push(event);
  }
  return {
    eventCount: deduped.length,
    latestRevision: deduped.reduce((max, ev) => Math.max(max, ev.revision), 0),
    operationIds: deduped.map((ev) => ev.operationId),
    checkEvents: deduped.filter((ev) => ev.kind === "check"),
    approvalEvents: deduped.filter((ev) => ev.kind === "approval"),
    deliveryEvents: deduped.filter((ev) => ev.kind === "delivery"),
    sideEffectsExecuted: 0,
  };
}

/** Formats one or more review pins into one clean message sent back to the originating turn. */
export function formatPinsBatchFeedback(title: string, pins: readonly JobPin[]): string {
  if (!pins.length) return "";
  const header = pins.length === 1
    ? `Review note on "${title}":`
    : `Review notes (${pins.length}) on "${title}":`;
  const lines = pins.map((pin, idx) => {
    const rev = pin.revision ? ` [rev ${pin.revision.slice(0, 12)}]` : "";
    const vp = pin.viewport ? ` [${pin.viewport.preset ?? "custom"} ${pin.viewport.width}x${pin.viewport.height}]` : "";
    const crop = pin.crop ? ` [crop ${pin.crop.x},${pin.crop.y} ${pin.crop.width}x${pin.crop.height}]` : "";
    const loc = pin.kind === "visual" && pin.x !== undefined && pin.y !== undefined
      ? `${pin.target} at (${pin.x}%, ${pin.y}%)`
      : pin.target;
    const quote = pin.excerpt ? ` ("${pin.excerpt.slice(0, 80)}")` : "";
    const src = pin.source.messageId ? ` (ref msg ${pin.source.messageId})` : "";
    return `${idx + 1}. [${pin.kind}] ${loc}${quote}${vp}${crop}${rev}${src}: ${pin.note}`;
  });
  return `${header}\n${lines.join("\n")}`;
}
