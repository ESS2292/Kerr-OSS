// Server-owned permanent Job store connecting Brain, Agents, Chats, Code, and Phone.
// Persisted atomically to <dataDir>/kerr/work-jobs.json.
// Enforces host-issued checks, append-only deduplicated events, bound single-use approvals, and separate delivery receipts.
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  canonicalDestination,
  evaluateJobApproval,
  type JobCheckRecord,
  type JobDeliveryReceipt,
  type JobDeliveryState,
  type JobLedgerEvent,
  type JobPin,
  type JobProvenanceEntry,
  type JobRecord,
} from "../../shared/jobs.ts";
import { readJsonSafe, writeAtomicJson } from "./atomic-json.ts";

const MAX_JOBS = 200;
const MAX_PROVENANCE = 160;
const MAX_EVENTS = 400;
const MAX_PINS = 100;

interface JobsFile {
  version: 1;
  nextSeq: number;
  jobs: JobRecord[];
}

export interface CreateJobInput {
  projectId?: string;
  title: string;
  instruction?: string;
  requestedBy?: string;
  host?: string;
  threadId?: string;
  turnId?: string;
  attemptId?: string;
  chatId?: string;
  artifactId?: string;
  cwd?: string;
  workerId?: string;
  workerName?: string;
  destination?: string;
  draftText?: string;
  contentHash?: string;
  attachmentDigest?: string;
  requiredCheckIds?: string[];
  operationId?: string;
}

export interface PatchJobInput {
  projectId?: string;
  title?: string;
  threadId?: string;
  turnId?: string;
  attemptId?: string;
  chatId?: string;
  artifactId?: string;
  cwd?: string;
  workerId?: string;
  workerName?: string;
  destination?: string;
  draftText?: string;
  unsentNotes?: string;
  attachmentDigest?: string;
  requiredCheckIds?: string[];
  /** Provide a new contentHash or set bumpRevision=true when files or draft changed. */
  contentHash?: string;
  bumpRevision?: boolean;
  editSummary?: string;
  editActor?: string;
  operationId?: string;
  parentEventId?: string;
  check?: Omit<JobCheckRecord, "revision" | "at"> & { revision?: number; at?: number };
  delivery?: JobDeliveryState;
  provenance?: Omit<JobProvenanceEntry, "id" | "at" | "revision"> & { at?: number; revision?: number; operationId?: string; parentEventId?: string };
}

export interface HostCheckInput {
  id: string;
  label: string;
  status: JobCheckRecord["status"];
  revision?: number;
  contentHash?: string;
  detail?: string;
  taskId?: string;
  attemptId?: string;
  turnId?: string;
  planDigest?: string;
  environment?: string;
  exitCode?: number | null;
  logRef?: string;
  operationId?: string;
  at?: number;
}

export interface ApproveJobInput {
  action?: string;
  user?: string;
  destination?: string;
  expectedRevision: number;
  expectedContentHash?: string;
  expectedAttachmentDigest?: string;
  expectedRequiredCheckIds?: string[];
  expiresAt?: number;
  operationId?: string;
}

export type ApproveJobResult =
  | { ok: true; job: JobRecord; approvalId: string }
  | { ok: false; status: number; code: "not_found" | "stale_approval" | "expired" | "checks_failed" | "checks_required"; error: string; job?: JobRecord; currentRevision?: number };

export interface DispatchDeliveryInput {
  approvalId: string;
  operationId: string;
  actor: string;
  destination?: string;
}

export type DispatchDeliveryResult =
  | { ok: true; job: JobRecord; receipt: JobDeliveryReceipt; deduplicated: boolean }
  | { ok: false; status: number; code: "not_found" | "approval_invalid" | "approval_replayed" | "destination_mismatch"; error: string; job?: JobRecord };

export interface JobStore {
  list(filter?: { projectId?: string; threadId?: string; chatId?: string; artifactId?: string }): JobRecord[];
  get(id: string): JobRecord | null;
  resolveOrCreate(input: CreateJobInput): JobRecord;
  patch(id: string, input: PatchJobInput, options?: { trustedHost?: boolean }): { ok: true; job: JobRecord } | { ok: false; status: number; error: string };
  recordHostCheck(id: string, check: HostCheckInput): { ok: true; job: JobRecord; check: JobCheckRecord } | { ok: false; status: number; error: string };
  addPin(id: string, pin: Omit<JobPin, "id" | "createdAt"> & { id?: string; createdAt?: number }): { ok: true; job: JobRecord; pin: JobPin } | { ok: false; status: number; error: string };
  markPinsSent(id: string, pinIds: readonly string[], sentTurnId?: string, sentBatchId?: string): { ok: true; job: JobRecord; sent: JobPin[] } | { ok: false; status: number; error: string };
  deletePin(id: string, pinId: string): { ok: true; job: JobRecord } | { ok: false; status: number; error: string };
  approve(id: string, input: ApproveJobInput): ApproveJobResult;
  dispatchApprovedDelivery(id: string, input: DispatchDeliveryInput): DispatchDeliveryResult;
}

function hashText(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

export function computeServerJobContentHash(job: {
  title: string;
  draftText: string;
  attachmentDigest?: string;
  destination: string;
  revision: number;
}): string {
  return hashText(`${job.title}\0${job.draftText}\0${job.attachmentDigest ?? ""}\0${canonicalDestination(job.destination)}\0${job.revision}`);
}

function formatJobId(seq: number): string {
  return `JOB-${String(seq).padStart(3, "0")}`;
}

function cloneJob(job: JobRecord): JobRecord {
  return structuredClone(job);
}

function normalizeCheckIds(ids: readonly string[] | undefined): string[] {
  return [...new Set((ids ?? []).map((id) => id.trim()).filter(Boolean))].sort();
}

export function createJobStore(dataDir: string, nowFn: () => number = Date.now): JobStore {
  const filePath = join(dataDir, "kerr", "work-jobs.json");
  const loaded = readJsonSafe<Partial<JobsFile>>(filePath, { version: 1, nextSeq: 1, jobs: [] });
  let nextSeq = typeof loaded.nextSeq === "number" && Number.isInteger(loaded.nextSeq) && loaded.nextSeq >= 1
    ? loaded.nextSeq
    : 1;
  let jobs: JobRecord[] = Array.isArray(loaded.jobs)
    ? loaded.jobs.filter((j): j is JobRecord => Boolean(j) && typeof j === "object" && typeof j.id === "string")
    : [];

  function save(): void {
    jobs.sort((a, b) => b.updatedAt - a.updatedAt);
    if (jobs.length > MAX_JOBS) jobs = jobs.slice(0, MAX_JOBS);
    writeAtomicJson(filePath, { version: 1, nextSeq, jobs } satisfies JobsFile);
  }

  function appendEvent(
    job: JobRecord,
    entry: Omit<JobProvenanceEntry, "id"> & { operationId?: string; parentEventId?: string },
  ): JobLedgerEvent {
    job.events ??= [];
    const opId = entry.operationId?.trim() || `op-${randomUUID().slice(0, 12)}`;
    const existing = job.events.find((e) => e.operationId === opId);
    if (existing) return existing;
    const seq = (job.events.at(-1)?.seq ?? 0) + 1;
    const event: JobLedgerEvent = {
      id: `ev-${randomUUID().slice(0, 8)}`,
      seq,
      operationId: opId,
      ...(entry.parentEventId ? { parentEventId: entry.parentEventId } : {}),
      at: entry.at,
      kind: entry.kind,
      actor: entry.actor,
      summary: entry.summary,
      ...(entry.detail ? { detail: entry.detail } : {}),
      revision: entry.revision,
    };
    job.events.push(event);
    if (job.events.length > MAX_EVENTS) job.events = job.events.slice(-MAX_EVENTS);
    job.provenance.push(event);
    if (job.provenance.length > MAX_PROVENANCE) job.provenance = job.provenance.slice(-MAX_PROVENANCE);
    return event;
  }

  function invalidateApprovalIfNeeded(job: JobRecord, nextRevision: number, reason: string, actor: string, now: number): void {
    if (job.approval.status === "approved" || job.approval.status === "pending") {
      job.approval = {
        ...job.approval,
        status: "paused",
        invalidatedByRevision: nextRevision,
        invalidatedReason: reason,
      };
      appendEvent(job, {
        at: now,
        kind: "edit",
        actor,
        summary: `Approval paused: ${reason}`,
        revision: nextRevision,
      });
    }
  }

  return {
    list(filter) {
      return jobs
        .filter((j) => {
          if (filter?.projectId && j.projectId !== filter.projectId) return false;
          if (filter?.threadId && j.threadId !== filter.threadId) return false;
          if (filter?.chatId && j.chatId !== filter.chatId) return false;
          if (filter?.artifactId && j.artifactId !== filter.artifactId) return false;
          return true;
        })
        .map(cloneJob);
    },

    get(id) {
      const found = jobs.find((j) => j.id === id);
      return found ? cloneJob(found) : null;
    },

    resolveOrCreate(input) {
      const existing = jobs.find((j) =>
        (input.threadId && j.threadId === input.threadId)
        || (input.chatId && j.chatId === input.chatId)
        || (input.artifactId && j.artifactId === input.artifactId),
      );
      if (existing) {
        let changed = false;
        if (input.projectId && !existing.projectId) { existing.projectId = input.projectId; changed = true; }
        if (input.threadId && !existing.threadId) { existing.threadId = input.threadId; changed = true; }
        if (input.turnId && existing.turnId !== input.turnId) { existing.turnId = input.turnId; changed = true; }
        if (input.attemptId && existing.attemptId !== input.attemptId) { existing.attemptId = input.attemptId; changed = true; }
        if (input.chatId && !existing.chatId) { existing.chatId = input.chatId; changed = true; }
        if (input.artifactId && !existing.artifactId) { existing.artifactId = input.artifactId; changed = true; }
        if (input.cwd && !existing.cwd) { existing.cwd = input.cwd; changed = true; }
        if (input.workerId && existing.workerId !== input.workerId) {
          existing.workerId = input.workerId;
          if (input.workerName) existing.workerName = input.workerName;
          changed = true;
        }
        if (changed) {
          existing.updatedAt = nowFn();
          save();
        }
        return cloneJob(existing);
      }

      const now = nowFn();
      const id = formatJobId(nextSeq++);
      const title = input.title.trim().slice(0, 180) || "Untitled job";
      const instruction = (input.instruction ?? title).trim().slice(0, 4000);
      const draftText = (input.draftText ?? "").slice(0, 60_000);
      const destination = input.destination?.trim().slice(0, 200) || "Local review (unsent)";
      const attachmentDigest = input.attachmentDigest?.trim().slice(0, 64) || undefined;
      const requiredCheckIds = input.requiredCheckIds?.length ? normalizeCheckIds(input.requiredCheckIds) : undefined;
      const contentHash = input.contentHash?.trim().slice(0, 64) || computeServerJobContentHash({
        title,
        draftText,
        attachmentDigest,
        destination,
        revision: 1,
      });
      const initialEvent: JobLedgerEvent = {
        id: `ev-${randomUUID().slice(0, 8)}`,
        seq: 1,
        operationId: input.operationId?.trim() || `create:${id}`,
        at: now,
        kind: "request",
        actor: input.requestedBy?.trim().slice(0, 80) || "Owner",
        summary: `Started ${id}: ${title}`,
        detail: instruction,
        revision: 1,
      };
      const job: JobRecord = {
        id,
        ...(input.projectId ? { projectId: input.projectId.trim().slice(0, 160) } : input.cwd ? { projectId: input.cwd.trim().slice(0, 160) } : {}),
        title,
        host: input.host?.trim().slice(0, 64) || "THIS PC",
        requestedBy: input.requestedBy?.trim().slice(0, 80) || "Owner",
        instruction,
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(input.turnId ? { turnId: input.turnId } : {}),
        ...(input.attemptId ? { attemptId: input.attemptId } : {}),
        ...(input.chatId ? { chatId: input.chatId } : {}),
        ...(input.artifactId ? { artifactId: input.artifactId } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...(input.workerId ? { workerId: input.workerId } : {}),
        ...(input.workerName ? { workerName: input.workerName } : {}),
        revision: 1,
        contentHash,
        ...(attachmentDigest ? { attachmentDigest } : {}),
        ...(requiredCheckIds ? { requiredCheckIds } : {}),
        draftText,
        unsentNotes: "",
        destination,
        checks: [],
        pins: [],
        approval: {
          status: "none",
          action: "approve",
          destination,
          revision: 1,
          contentHash,
          ...(attachmentDigest ? { attachmentDigest } : {}),
          ...(requiredCheckIds ? { requiredCheckIds } : {}),
        },
        delivery: "unsent",
        deliveryReceipts: [],
        events: [initialEvent],
        provenance: [initialEvent],
        createdAt: now,
        updatedAt: now,
      };
      jobs.unshift(job);
      save();
      return cloneJob(job);
    },

    patch(id, input, options = { trustedHost: true }) {
      const job = jobs.find((j) => j.id === id);
      if (!job) return { ok: false, status: 404, error: "No such job" };
      const trustedHost = options.trustedHost !== false;

      // 2.2: A client patch can NEVER manufacture a passing check or a sent delivery state.
      if (!trustedHost && input.check && input.check.status === "passed") {
        return {
          ok: false,
          status: 403,
          error: "Clients cannot manufacture a passing check. Request host verification via /checks/run.",
        };
      }
      if (!trustedHost && input.delivery === "sent") {
        return {
          ok: false,
          status: 403,
          error: "Clients cannot set delivery to sent directly. Delivery requires a host receipt.",
        };
      }

      const now = nowFn();
      const actor = input.editActor?.trim() || "Owner";

      if (typeof input.projectId === "string" && input.projectId.trim()) job.projectId = input.projectId.trim().slice(0, 160);
      if (typeof input.title === "string" && input.title.trim()) job.title = input.title.trim().slice(0, 180);
      if (typeof input.threadId === "string" && input.threadId.trim()) job.threadId = input.threadId.trim();
      if (typeof input.turnId === "string" && input.turnId.trim()) job.turnId = input.turnId.trim();
      if (typeof input.attemptId === "string" && input.attemptId.trim()) job.attemptId = input.attemptId.trim();
      if (typeof input.chatId === "string" && input.chatId.trim()) job.chatId = input.chatId.trim();
      if (typeof input.artifactId === "string" && input.artifactId.trim()) job.artifactId = input.artifactId.trim();
      if (typeof input.cwd === "string" && input.cwd.trim()) job.cwd = input.cwd.trim();
      if (typeof input.workerId === "string" && input.workerId.trim()) job.workerId = input.workerId.trim();
      if (typeof input.workerName === "string" && input.workerName.trim()) job.workerName = input.workerName.trim();
      if (typeof input.unsentNotes === "string") {
        job.unsentNotes = input.unsentNotes.slice(0, 12_000);
      }

      const prevDestination = job.destination;
      const nextDestination = typeof input.destination === "string" && input.destination.trim()
        ? input.destination.trim().slice(0, 200)
        : prevDestination;
      const destinationChanged = canonicalDestination(nextDestination) !== canonicalDestination(prevDestination);
      if (destinationChanged) job.destination = nextDestination;

      const prevAttachmentDigest = job.attachmentDigest ?? "";
      const nextAttachmentDigest = typeof input.attachmentDigest === "string"
        ? input.attachmentDigest.trim().slice(0, 64)
        : prevAttachmentDigest;
      const attachmentChanged = nextAttachmentDigest !== prevAttachmentDigest;
      if (attachmentChanged) job.attachmentDigest = nextAttachmentDigest || undefined;

      const prevRequired = normalizeCheckIds(job.requiredCheckIds);
      const nextRequired = input.requiredCheckIds !== undefined ? normalizeCheckIds(input.requiredCheckIds) : prevRequired;
      const requiredChecksChanged = input.requiredCheckIds !== undefined &&
        (prevRequired.length !== nextRequired.length || prevRequired.some((c, i) => c !== nextRequired[i]));
      if (requiredChecksChanged) job.requiredCheckIds = nextRequired;

      const draftChanged = typeof input.draftText === "string" && input.draftText !== job.draftText;
      const hashChanged = typeof input.contentHash === "string" && input.contentHash.trim() !== "" && input.contentHash.trim() !== job.contentHash;
      if (draftChanged) job.draftText = input.draftText!.slice(0, 60_000);

      if (draftChanged || hashChanged || destinationChanged || attachmentChanged || requiredChecksChanged || input.bumpRevision) {
        const priorRev = job.revision;
        job.revision += 1;
        job.contentHash = typeof input.contentHash === "string" && input.contentHash.trim()
          ? input.contentHash.trim().slice(0, 64)
          : computeServerJobContentHash(job);
        const reasons: string[] = [];
        if (destinationChanged) reasons.push(`destination changed from "${prevDestination}" to "${job.destination}"`);
        if (draftChanged) reasons.push("reviewed text edited");
        if (attachmentChanged) reasons.push("attachments changed");
        if (requiredChecksChanged) reasons.push("required checks changed");
        if (hashChanged && !draftChanged) reasons.push("content digest changed");
        const reasonDetail = reasons.length ? reasons.join("; ") : `revision ${priorRev} changed to ${job.revision}`;
        const summary = input.editSummary?.trim() || `Updated to revision ${job.revision} (${reasonDetail})`;
        appendEvent(job, {
          at: now,
          kind: "edit",
          actor,
          summary,
          revision: job.revision,
          operationId: input.operationId,
          parentEventId: input.parentEventId,
        });
        invalidateApprovalIfNeeded(
          job,
          job.revision,
          `Revision ${priorRev} invalidated (${reasonDetail}). Rerun checks before approving.`,
          actor,
          now,
        );
      }

      if (input.check) {
        const rev = input.check.revision ?? job.revision;
        const entry: JobCheckRecord = {
          id: input.check.id,
          label: input.check.label,
          status: input.check.status,
          revision: rev,
          contentHash: input.check.contentHash || job.contentHash,
          ...(input.check.detail ? { detail: input.check.detail.slice(0, 1000) } : {}),
          at: input.check.at ?? now,
          jobId: job.id,
          ...(input.check.taskId ? { taskId: input.check.taskId } : {}),
          ...(input.check.attemptId ? { attemptId: input.check.attemptId } : {}),
          ...(input.check.turnId ? { turnId: input.check.turnId } : {}),
          ...(input.check.planDigest ? { planDigest: input.check.planDigest } : {}),
          ...(input.check.environment ? { environment: input.check.environment } : {}),
          ...(input.check.exitCode !== undefined ? { exitCode: input.check.exitCode } : {}),
          ...(input.check.logRef ? { logRef: input.check.logRef } : {}),
          issuedBy: trustedHost ? (input.check.issuedBy ?? "host") : "client",
        };
        const idx = job.checks.findIndex((c) => c.id === entry.id);
        if (idx >= 0) job.checks[idx] = entry;
        else job.checks.push(entry);
        appendEvent(job, {
          at: entry.at,
          kind: "check",
          actor: trustedHost ? "Host Verifier" : actor,
          summary: `${entry.label}: ${entry.status} on r${entry.revision}`,
          ...(entry.detail ? { detail: entry.detail } : {}),
          revision: entry.revision,
          operationId: input.operationId ? `${input.operationId}:check:${entry.id}` : undefined,
        });
      }

      if (input.delivery && trustedHost) {
        job.delivery = input.delivery;
        appendEvent(job, {
          at: now,
          kind: "delivery",
          actor: "Host",
          summary: `Delivery marked ${input.delivery}`,
          revision: job.revision,
          operationId: input.operationId ? `${input.operationId}:delivery` : undefined,
        });
      }

      if (input.provenance) {
        appendEvent(job, {
          at: input.provenance.at ?? now,
          kind: input.provenance.kind,
          actor: input.provenance.actor,
          summary: input.provenance.summary,
          ...(input.provenance.detail ? { detail: input.provenance.detail } : {}),
          revision: input.provenance.revision ?? job.revision,
          operationId: input.provenance.operationId,
          parentEventId: input.provenance.parentEventId,
        });
      }

      job.updatedAt = now;
      save();
      return { ok: true, job: cloneJob(job) };
    },

    recordHostCheck(id, check) {
      const job = jobs.find((j) => j.id === id);
      if (!job) return { ok: false, status: 404, error: "No such job" };
      const now = check.at ?? nowFn();
      const rev = check.revision ?? job.revision;
      const entry: JobCheckRecord = {
        id: check.id,
        label: check.label,
        status: check.status,
        revision: rev,
        contentHash: check.contentHash || job.contentHash,
        ...(check.detail ? { detail: check.detail.slice(0, 1000) } : {}),
        at: now,
        jobId: job.id,
        ...(check.taskId ? { taskId: check.taskId } : {}),
        ...(check.attemptId ? { attemptId: check.attemptId } : {}),
        ...(check.turnId ? { turnId: check.turnId } : {}),
        ...(check.planDigest ? { planDigest: check.planDigest } : {}),
        environment: check.environment || process.platform,
        exitCode: check.exitCode ?? (check.status === "passed" ? 0 : 1),
        ...(check.logRef ? { logRef: check.logRef } : {}),
        issuedBy: "host",
      };
      const idx = job.checks.findIndex((c) => c.id === entry.id);
      if (idx >= 0) job.checks[idx] = entry;
      else job.checks.push(entry);
      appendEvent(job, {
        at: now,
        kind: "check",
        actor: "Host Verifier",
        summary: `${entry.label}: ${entry.status} on r${entry.revision}`,
        ...(entry.detail ? { detail: entry.detail } : {}),
        revision: entry.revision,
        operationId: check.operationId,
      });
      job.updatedAt = now;
      save();
      return { ok: true, job: cloneJob(job), check: { ...entry } };
    },

    addPin(id, input) {
      const job = jobs.find((j) => j.id === id);
      if (!job) return { ok: false, status: 404, error: "No such job" };
      const now = input.createdAt ?? nowFn();
      const pin: JobPin = {
        id: input.id?.trim() || `pin-${randomUUID().slice(0, 8)}`,
        kind: input.kind === "paragraph" ? "paragraph" : "visual",
        target: input.target.trim().slice(0, 200) || "Preview",
        ...(typeof input.x === "number" ? { x: input.x } : {}),
        ...(typeof input.y === "number" ? { y: input.y } : {}),
        ...(input.viewport ? { viewport: input.viewport } : {}),
        ...(input.crop ? { crop: input.crop } : {}),
        ...(input.excerpt ? { excerpt: input.excerpt.slice(0, 300) } : {}),
        note: input.note.trim().slice(0, 2000),
        source: input.source,
        revision: input.revision.trim().slice(0, 64) || job.contentHash,
        createdAt: now,
      };
      job.pins.push(pin);
      if (job.pins.length > MAX_PINS) job.pins = job.pins.slice(-MAX_PINS);
      appendEvent(job, {
        at: now,
        kind: "pin",
        actor: "Owner",
        summary: `Pinned ${pin.kind} note on ${pin.target}: ${pin.note.slice(0, 120)}`,
        revision: job.revision,
        operationId: `pin:${pin.id}`,
      });
      job.updatedAt = now;
      save();
      return { ok: true, job: cloneJob(job), pin: { ...pin } };
    },

    markPinsSent(id, pinIds, sentTurnId, sentBatchId) {
      const job = jobs.find((j) => j.id === id);
      if (!job) return { ok: false, status: 404, error: "No such job" };
      const now = nowFn();
      const wanted = new Set(pinIds);
      const sent: JobPin[] = [];
      for (const pin of job.pins) {
        if (wanted.has(pin.id) && !pin.sentAt) {
          pin.sentAt = now;
          if (sentTurnId) pin.sentTurnId = sentTurnId;
          if (sentBatchId) pin.sentBatchId = sentBatchId;
          sent.push({ ...pin });
        }
      }
      if (sent.length) {
        appendEvent(job, {
          at: now,
          kind: "pin",
          actor: "Owner",
          summary: `Sent ${sent.length} review ${sent.length === 1 ? "note" : "notes"} to originating turn`,
          revision: job.revision,
          operationId: sentBatchId ? `pin-send:${sentBatchId}` : undefined,
        });
        job.updatedAt = now;
        save();
      }
      return { ok: true, job: cloneJob(job), sent };
    },

    deletePin(id, pinId) {
      const job = jobs.find((j) => j.id === id);
      if (!job) return { ok: false, status: 404, error: "No such job" };
      const before = job.pins.length;
      job.pins = job.pins.filter((p) => p.id !== pinId);
      if (job.pins.length !== before) {
        job.updatedAt = nowFn();
        save();
      }
      return { ok: true, job: cloneJob(job) };
    },

    approve(id, input) {
      const job = jobs.find((j) => j.id === id);
      if (!job) return { ok: false, status: 404, code: "not_found", error: "No such job" };
      const now = nowFn();
      if (input.expectedRevision !== job.revision) {
        return {
          ok: false,
          status: 409,
          code: "stale_approval",
          error: `Stale approval rejected: expected revision ${input.expectedRevision}, but current revision is ${job.revision}.`,
          currentRevision: job.revision,
          job: cloneJob(job),
        };
      }
      if (input.expectedContentHash && input.expectedContentHash !== job.contentHash) {
        return {
          ok: false,
          status: 409,
          code: "stale_approval",
          error: `Stale approval rejected: content changed since review (current hash ${job.contentHash}).`,
          currentRevision: job.revision,
          job: cloneJob(job),
        };
      }
      if (input.expectedAttachmentDigest !== undefined && input.expectedAttachmentDigest !== (job.attachmentDigest ?? "")) {
        return {
          ok: false,
          status: 409,
          code: "stale_approval",
          error: "Stale approval rejected: attachments changed since review.",
          currentRevision: job.revision,
          job: cloneJob(job),
        };
      }
      if (input.destination !== undefined && canonicalDestination(input.destination) !== canonicalDestination(job.destination)) {
        return {
          ok: false,
          status: 409,
          code: "stale_approval",
          error: `Stale approval rejected: destination "${input.destination}" does not match current target "${job.destination}".`,
          currentRevision: job.revision,
          job: cloneJob(job),
        };
      }
      if (input.expectedRequiredCheckIds !== undefined) {
        const expectedSet = normalizeCheckIds(input.expectedRequiredCheckIds);
        const currentSet = normalizeCheckIds(job.requiredCheckIds);
        if (expectedSet.length !== currentSet.length || expectedSet.some((c, i) => c !== currentSet[i])) {
          return {
            ok: false,
            status: 409,
            code: "stale_approval",
            error: "Stale approval rejected: required verification checks changed since review.",
            currentRevision: job.revision,
            job: cloneJob(job),
          };
        }
      }
      if (typeof input.expiresAt === "number" && input.expiresAt <= now) {
        return {
          ok: false,
          status: 409,
          code: "expired",
          error: "Approval window already expired. Review the current revision again.",
          currentRevision: job.revision,
          job: cloneJob(job),
        };
      }

      // Check verification evidence on the CURRENT revision and contentHash.
      const failedOnCurrent = job.checks.filter((c) => c.revision === job.revision && c.status === "failed");
      if (failedOnCurrent.length > 0) {
        return {
          ok: false,
          status: 409,
          code: "checks_failed",
          error: `Cannot approve revision ${job.revision} while ${failedOnCurrent.map((c) => c.label).join(", ")} failed.`,
          currentRevision: job.revision,
          job: cloneJob(job),
        };
      }
      const requiredIds = job.requiredCheckIds?.length
        ? job.requiredCheckIds
        : [...new Set(job.checks.map((c) => c.id))];
      if (requiredIds.length > 0) {
        const missingOrStale = requiredIds.filter((checkId) => !job.checks.some((c) =>
          c.id === checkId &&
          c.status === "passed" &&
          c.issuedBy !== "client" &&
          c.revision === job.revision &&
          (!c.contentHash || c.contentHash === job.contentHash),
        ));
        if (missingOrStale.length > 0) {
          return {
            ok: false,
            status: 409,
            code: "checks_required",
            error: `Revision ${job.revision} awaits fresh passing host checks: ${missingOrStale.join(", ")}.`,
            currentRevision: job.revision,
            job: cloneJob(job),
          };
        }
      }

      const approvalId = `apr-${randomUUID().slice(0, 12)}`;
      const destination = job.destination;
      job.approval = {
        approvalId,
        status: "approved",
        action: input.action?.trim().slice(0, 60) || "approve",
        user: input.user?.trim().slice(0, 80) || "Owner",
        destination,
        revision: job.revision,
        contentHash: job.contentHash,
        ...(job.attachmentDigest ? { attachmentDigest: job.attachmentDigest } : {}),
        ...(job.requiredCheckIds ? { requiredCheckIds: [...job.requiredCheckIds] } : {}),
        ...(typeof input.expiresAt === "number" ? { expiresAt: input.expiresAt } : {}),
        decidedAt: now,
      };
      // Local acceptance leaves the draft unsent!
      appendEvent(job, {
        at: now,
        kind: "approval",
        actor: job.approval.user ?? "Owner",
        summary: `Approved r${job.revision} (${job.contentHash.slice(0, 8)}) for ${destination} [delivery: ${job.delivery}]`,
        revision: job.revision,
        operationId: input.operationId || `approve:${approvalId}`,
      });
      job.updatedAt = now;
      save();
      return { ok: true, job: cloneJob(job), approvalId };
    },

    dispatchApprovedDelivery(id, input) {
      const job = jobs.find((j) => j.id === id);
      if (!job) return { ok: false, status: 404, code: "not_found", error: "No such job" };
      job.deliveryReceipts ??= [];

      // Deduplicate by operationId so retries return the original receipt without double delivery.
      const existingReceipt = job.deliveryReceipts.find((r) => r.operationId === input.operationId);
      if (existingReceipt) {
        return { ok: true, job: cloneJob(job), receipt: { ...existingReceipt }, deduplicated: true };
      }

      // Replay guard: an already-consumed approvalId can NEVER cause another delivery!
      if (job.approval.approvalId === input.approvalId && job.approval.consumedAt !== undefined) {
        return {
          ok: false,
          status: 409,
          code: "approval_replayed",
          error: "This approval was already used for a delivery and cannot be replayed.",
          job: cloneJob(job),
        };
      }
      if (job.deliveryReceipts.some((r) => r.approvalId === input.approvalId)) {
        return {
          ok: false,
          status: 409,
          code: "approval_replayed",
          error: "This approval was already consumed by a prior delivery.",
          job: cloneJob(job),
        };
      }
      if (!job.approval.approvalId || job.approval.approvalId !== input.approvalId) {
        return {
          ok: false,
          status: 409,
          code: "approval_invalid",
          error: "Approval token does not match the current active approval for this job.",
          job: cloneJob(job),
        };
      }
      if (input.destination !== undefined && canonicalDestination(input.destination) !== canonicalDestination(job.destination)) {
        return {
          ok: false,
          status: 409,
          code: "destination_mismatch",
          error: `Delivery target "${input.destination}" does not match approved destination "${job.destination}".`,
          job: cloneJob(job),
        };
      }
      const now = nowFn();
      const validity = evaluateJobApproval(job, now);
      if (!validity.ok) {
        return {
          ok: false,
          status: 409,
          code: validity.consumed ? "approval_replayed" : "approval_invalid",
          error: validity.reason || "Approval is no longer valid for dispatch.",
          job: cloneJob(job),
        };
      }

      const receipt: JobDeliveryReceipt = {
        id: `dlv-${randomUUID().slice(0, 10)}`,
        approvalId: input.approvalId,
        operationId: input.operationId,
        destination: job.destination,
        revision: job.revision,
        contentHash: job.contentHash,
        ...(job.attachmentDigest ? { attachmentDigest: job.attachmentDigest } : {}),
        deliveredBy: input.actor,
        at: now,
      };
      job.approval.consumedAt = now;
      job.approval.consumedByReceiptId = receipt.id;
      job.delivery = "sent";
      job.deliveryReceipts.push(receipt);
      appendEvent(job, {
        at: now,
        kind: "delivery",
        actor: input.actor,
        summary: `Delivered r${job.revision} to ${job.destination} (receipt ${receipt.id})`,
        revision: job.revision,
        operationId: input.operationId,
      });
      job.updatedAt = now;
      save();
      return { ok: true, job: cloneJob(job), receipt, deduplicated: false };
    },
  };
}
