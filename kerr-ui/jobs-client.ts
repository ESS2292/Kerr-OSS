// Client helpers for Kerr's permanent server-owned Job record, persisted review pins,
// cross-tab active job identity, and editable Chats side document preservation.
import {
  evaluateJobApproval,
  formatPinsBatchFeedback,
  type JobApprovalValidity,
  type JobPin,
  type JobRecord,
} from "../shared/jobs";

export { evaluateJobApproval, formatPinsBatchFeedback };
export type { JobApprovalValidity, JobPin, JobRecord };

export const ACTIVE_JOB_EVENT = "kerr-active-job-changed";
const ACTIVE_JOB_KEY = "kerr.activeJob.v1";
const ARTIFACT_PINS_PREFIX = "kerr.artifact.pins.v1.";
const CHAT_DOC_PREFIX = "kerr.chats.doc.v1.";
const ASK_DRAFT_KEY = "kerr.ask.draft.v1";
const JOB_VIEW_PREFIX = "kerr.job.view.v1.";
const SCOPED_DRAFT_PREFIX = "kerr.draft.scoped.v1.";

export interface JobViewState {
  jobId: string;
  threadId?: string | null;
  artifactId?: string | null;
  revision?: number;
  selection?: string | null;
  unsentNotes?: string;
  scrollTop?: number;
  focusSelector?: string | null;
  updatedAt: number;
}

export function saveJobViewState(jobId: string, state: Omit<JobViewState, "jobId" | "updatedAt">): JobViewState {
  const full: JobViewState = { jobId, ...state, updatedAt: Date.now() };
  try {
    safeStorage("local")?.setItem(`${JOB_VIEW_PREFIX}${jobId}`, JSON.stringify(full));
  } catch { /* storage unavailable */ }
  return full;
}

export function readJobViewState(jobId: string): JobViewState | null {
  try {
    const raw = safeStorage("local")?.getItem(`${JOB_VIEW_PREFIX}${jobId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<JobViewState>;
    return typeof parsed.jobId === "string" ? (parsed as JobViewState) : null;
  } catch {
    return null;
  }
}

export interface ScopedDraft {
  projectId: string;
  jobId: string;
  author: string;
  text: string;
  baseRevision: number;
  updatedAt: number;
  conflictIncoming?: { text: string; revision: number; author: string; receivedAt: number } | null;
}

function scopedDraftKey(projectId: string, jobId: string, author: string): string {
  return `${SCOPED_DRAFT_PREFIX}${encodeURIComponent(projectId || "default")}::${encodeURIComponent(jobId)}::${encodeURIComponent(author || "owner")}`;
}

export function readScopedDraft(scope: { projectId: string; jobId: string; author: string }): ScopedDraft | null {
  try {
    const raw = safeStorage("local")?.getItem(scopedDraftKey(scope.projectId, scope.jobId, scope.author));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ScopedDraft>;
    return typeof parsed.text === "string" ? (parsed as ScopedDraft) : null;
  } catch {
    return null;
  }
}

/**
 * Saves a draft keyed strictly by project, job, and author.
 * When an incoming remote edit conflicts with unsaved local text, preserves BOTH versions for explicit resolution.
 */
export function saveScopedDraft(
  scope: { projectId: string; jobId: string; author: string },
  next: { text: string; baseRevision: number; incomingConflict?: { text: string; revision: number; author: string } | null },
): ScopedDraft {
  const prev = readScopedDraft(scope);
  let record: ScopedDraft;
  if (next.incomingConflict && prev && prev.text.trim() && prev.text !== next.incomingConflict.text) {
    record = {
      ...prev,
      conflictIncoming: { ...next.incomingConflict, receivedAt: Date.now() },
      updatedAt: Date.now(),
    };
  } else {
    record = {
      projectId: scope.projectId,
      jobId: scope.jobId,
      author: scope.author,
      text: next.text,
      baseRevision: next.baseRevision,
      updatedAt: Date.now(),
      conflictIncoming: null,
    };
  }
  try {
    safeStorage("local")?.setItem(scopedDraftKey(scope.projectId, scope.jobId, scope.author), JSON.stringify(record));
  } catch { /* storage unavailable */ }
  return record;
}

/** Monotonic active-job loader that ignores superseded out-of-order responses. */
export function createActiveJobLoader(fetchJob: (id: string) => Promise<JobRecord | null> = getJob) {
  let seq = 0;
  return {
    async load(jobId: string, onResolved: (job: JobRecord | null, jobId: string) => void): Promise<boolean> {
      const mySeq = ++seq;
      const job = await fetchJob(jobId);
      if (mySeq !== seq) return false;
      onResolved(job, jobId);
      return true;
    },
    cancel(): void {
      seq += 1;
    },
  };
}

/** Refuses offline or stale mobile approval before any request is sent. */
export function canApproveMobileCopy(input: {
  online: boolean;
  job: JobRecord;
  expectedRevision: number;
  expectedContentHash: string;
  now?: number;
}): { ok: true } | { ok: false; code: "offline" | "stale_copy" | "checks_missing"; reason: string } {
  if (!input.online) {
    return {
      ok: false,
      code: "offline",
      reason: "Offline copy cannot be approved. Reconnect to verify the latest revision first.",
    };
  }
  if (input.job.revision !== input.expectedRevision || input.job.contentHash !== input.expectedContentHash) {
    return {
      ok: false,
      code: "stale_copy",
      reason: `Cached copy (r${input.expectedRevision}) is stale; current revision is r${input.job.revision}.`,
    };
  }
  const validity = evaluateJobApproval(input.job, input.now);
  if (validity.stale && validity.reason) {
    return { ok: false, code: "stale_copy", reason: validity.reason };
  }
  return { ok: true };
}

function safeStorage(kind: "local" | "session"): Storage | null {
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

export function readActiveJobId(): string | null {
  try {
    return safeStorage("session")?.getItem(ACTIVE_JOB_KEY) || null;
  } catch {
    return null;
  }
}

export function setActiveJobId(jobId: string | null): void {
  try {
    const s = safeStorage("session");
    if (!s) return;
    if (jobId) s.setItem(ACTIVE_JOB_KEY, jobId);
    else s.removeItem(ACTIVE_JOB_KEY);
    window.dispatchEvent(new CustomEvent(ACTIVE_JOB_EVENT, { detail: jobId }));
  } catch { /* storage unavailable */ }
}

export function readAskDraft(scope = "brain"): string {
  try {
    return safeStorage("session")?.getItem(`${ASK_DRAFT_KEY}.${scope}`) ?? "";
  } catch {
    return "";
  }
}

export function saveAskDraft(scope: string, text: string): void {
  try {
    const s = safeStorage("session");
    if (!s) return;
    if (text) s.setItem(`${ASK_DRAFT_KEY}.${scope}`, text);
    else s.removeItem(`${ASK_DRAFT_KEY}.${scope}`);
  } catch { /* storage unavailable */ }
}

export function readArtifactPins(artifactId: string): JobPin[] {
  try {
    const raw = safeStorage("local")?.getItem(`${ARTIFACT_PINS_PREFIX}${artifactId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((p): p is JobPin => Boolean(p) && typeof p === "object" && typeof (p as JobPin).id === "string") : [];
  } catch {
    return [];
  }
}

export function saveArtifactPins(artifactId: string, pins: readonly JobPin[]): void {
  try {
    safeStorage("local")?.setItem(`${ARTIFACT_PINS_PREFIX}${artifactId}`, JSON.stringify(pins));
  } catch { /* storage unavailable */ }
}

export interface ChatDocDraft {
  text: string;
  baseOutputId: string | null;
  editedByUser: boolean;
  revision: number;
  updatedAt: number;
}

export function readChatDocDraft(chatId: string): ChatDocDraft | null {
  try {
    const raw = safeStorage("local")?.getItem(`${CHAT_DOC_PREFIX}${chatId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ChatDocDraft>;
    if (typeof parsed.text !== "string") return null;
    return {
      text: parsed.text,
      baseOutputId: typeof parsed.baseOutputId === "string" ? parsed.baseOutputId : null,
      editedByUser: Boolean(parsed.editedByUser),
      revision: typeof parsed.revision === "number" && parsed.revision >= 1 ? parsed.revision : 1,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveChatDocDraft(chatId: string, doc: ChatDocDraft): void {
  try {
    safeStorage("local")?.setItem(`${CHAT_DOC_PREFIX}${chatId}`, JSON.stringify(doc));
  } catch { /* storage unavailable */ }
}

async function jobFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const body = await res.json().catch(() => ({})) as T & { error?: string };
  if (!res.ok) {
    const err = new Error(typeof body?.error === "string" ? body.error : `Job request failed (${res.status})`) as Error & { status?: number; body?: unknown };
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

const WORK_JOBS_BASE = "/api/kerr/work-jobs";

export async function listJobs(filter?: { threadId?: string; chatId?: string; artifactId?: string }): Promise<JobRecord[]> {
  const params = new URLSearchParams();
  if (filter?.threadId) params.set("threadId", filter.threadId);
  if (filter?.chatId) params.set("chatId", filter.chatId);
  if (filter?.artifactId) params.set("artifactId", filter.artifactId);
  const qs = params.toString();
  const res = await jobFetch<{ jobs: JobRecord[] }>(`${WORK_JOBS_BASE}${qs ? `?${qs}` : ""}`);
  return res.jobs ?? [];
}

export async function getJob(id: string): Promise<JobRecord | null> {
  try {
    const res = await jobFetch<{ job: JobRecord }>(`${WORK_JOBS_BASE}/${encodeURIComponent(id)}`);
    return res.job ?? null;
  } catch {
    return null;
  }
}

export async function resolveOrCreateJob(input: {
  title: string;
  instruction?: string;
  threadId?: string;
  chatId?: string;
  artifactId?: string;
  cwd?: string;
  workerId?: string;
  workerName?: string;
  destination?: string;
  draftText?: string;
  contentHash?: string;
}): Promise<JobRecord> {
  const res = await jobFetch<{ ok: true; job: JobRecord }>(WORK_JOBS_BASE, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return res.job;
}

export async function patchJob(id: string, patch: Record<string, unknown>): Promise<JobRecord> {
  const res = await jobFetch<{ ok: true; job: JobRecord }>(`${WORK_JOBS_BASE}/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  return res.job;
}

export async function addJobPin(id: string, pin: Omit<JobPin, "id" | "createdAt"> & { id?: string }): Promise<{ job: JobRecord; pin: JobPin }> {
  return jobFetch<{ ok: true; job: JobRecord; pin: JobPin }>(`${WORK_JOBS_BASE}/${encodeURIComponent(id)}/pins`, {
    method: "POST",
    body: JSON.stringify(pin),
  });
}

export async function markJobPinsSent(
  id: string,
  pinIds: readonly string[],
  sentTurnId: string,
  sentBatchId?: string,
): Promise<{ job: JobRecord; sent: JobPin[] }> {
  return jobFetch<{ ok: true; job: JobRecord; sent: JobPin[] }>(`${WORK_JOBS_BASE}/${encodeURIComponent(id)}/pins/send`, {
    method: "POST",
    body: JSON.stringify({ pinIds, sentTurnId, ...(sentBatchId ? { sentBatchId } : {}) }),
  });
}

export async function deleteJobPin(id: string, pinId: string): Promise<{ job: JobRecord }> {
  return jobFetch<{ ok: true; job: JobRecord }>(`${WORK_JOBS_BASE}/${encodeURIComponent(id)}/pins/${encodeURIComponent(pinId)}`, {
    method: "DELETE",
  });
}

export async function approveJob(
  id: string,
  input: { expectedRevision: number; expectedContentHash?: string; destination?: string; action?: string; expiresAt?: number },
): Promise<{ ok: true; job: JobRecord } | { ok: false; status: number; code?: string; error: string; job?: JobRecord }> {
  const res = await fetch(`${WORK_JOBS_BASE}/${encodeURIComponent(id)}/approve`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = await res.json().catch(() => ({})) as { ok?: boolean; job?: JobRecord; code?: string; error?: string };
  if (res.ok && body.ok && body.job) return { ok: true, job: body.job };
  return {
    ok: false,
    status: res.status,
    code: body.code,
    error: body.error ?? `Approval rejected (${res.status})`,
    job: body.job,
  };
}
