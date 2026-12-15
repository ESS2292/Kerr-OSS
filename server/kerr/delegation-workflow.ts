// Wave C2 Proposals 29, 30, 31, and 32:
// - 29: Call a read-only advisor at a decision point without changing lead or spawning extra workers.
// - 30: QA-to-builder single narrow follow-up with retry deduplication, circular-loop blocking, timeout to lead, and reconnect.
// - 31: Set aside unrelated discoveries as linked proposals (save-for-later launches ZERO work).
// - 32: Reserve final handoff turns before cap; on zero turns remaining save incomplete host state without extending budget.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";

export interface AdvisorOpinion {
  id: string;
  jobId: string;
  leadId: string;
  advisorId: string;
  question: string;
  allowedEvidence: string[];
  limits: string[];
  readOnly: true;
  maxReplies: 1;
  noNewWorkers: true;
  replyCount?: number;
  permissionsGranted?: readonly string[];
  refusedActions?: string[];
  dissent?: string;
  recommendation?: string;
  resolvedByLead?: string;
  at: number;
}

export interface DirectWorkerQuestion {
  id: string;
  idempotencyKey: string;
  jobId: string;
  leadId: string;
  senderId: string;
  recipientId: string;
  question: string;
  status: "pending" | "answered" | "timed-out-to-lead";
  response?: string;
  timedOutAt?: number;
  escalatedToLead?: string;
  extraWorkersSpawned: 0;
  leadChanged: false;
  at: number;
}

export type DiscoveryDisposition = "save-for-later" | "start-separately" | "add-to-job";

export interface DiscoveryProposal {
  id: string;
  sourceJobId: string;
  title: string;
  extraScope: string;
  extraCostEstimate: string;
  disposition: DiscoveryDisposition;
  launchedWork: boolean;
  linkedJobId?: string;
  at: number;
}

export interface ReservedHandoffState {
  jobId: string;
  workerId: string;
  budgetTurns: number;
  usedTurns: number;
  reserveTurns: number;
  status: "running" | "handoff-reserved" | "incomplete";
  completedSteps: string[];
  unresolvedFacts: string[];
  resumptionPoint: string;
  budgetExtended: false;
  updatedAt: number;
}

export interface DelegationStoreState {
  advisorOpinions: AdvisorOpinion[];
  directQuestions: DirectWorkerQuestion[];
  discoveries: DiscoveryProposal[];
  handoffBudgets: Record<string, ReservedHandoffState>;
  disconnectedWorkers: string[];
}

const storeFile = (dataDir: string) => join(dataDir, "kerr", "pilot", "delegation-state.json");

function emptyState(): DelegationStoreState {
  return {
    advisorOpinions: [],
    directQuestions: [],
    discoveries: [],
    handoffBudgets: {},
    disconnectedWorkers: [],
  };
}

export function readDelegationState(dataDir: string): DelegationStoreState {
  try {
    const parsed = JSON.parse(readFileSync(storeFile(dataDir), "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return emptyState();
    return { ...emptyState(), ...(parsed as Partial<DelegationStoreState>) };
  } catch {
    return emptyState();
  }
}

function saveDelegationState(dataDir: string, state: DelegationStoreState): void {
  const path = storeFile(dataDir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

/** Proposal 29: Requests a read-only second opinion while keeping the original lead assigned and spawning zero workers. */
export function requestAdvisorOpinion(
  dataDir: string,
  input: {
    jobId: string;
    leadId: string;
    advisorId: string;
    question: string;
    allowedEvidence: readonly string[];
    limits?: readonly string[];
    dissent?: string;
    recommendation?: string;
  },
  now = Date.now(),
): AdvisorOpinion {
  const state = readDelegationState(dataDir);
  const opinion: AdvisorOpinion = {
    id: `adv-${now.toString(36)}-${state.advisorOpinions.length + 1}`,
    jobId: input.jobId.trim(),
    leadId: input.leadId.trim(),
    advisorId: input.advisorId.trim(),
    question: input.question.trim(),
    allowedEvidence: [...input.allowedEvidence],
    limits: [...(input.limits ?? ["Read-only packet", "One reply allowed", "No new workers"])],
    readOnly: true,
    maxReplies: 1,
    noNewWorkers: true,
    ...(input.dissent ? { dissent: input.dissent.trim() } : {}),
    ...(input.recommendation ? { recommendation: input.recommendation.trim() } : {}),
    at: now,
  };
  state.advisorOpinions.push(opinion);
  saveDelegationState(dataDir, state);
  return opinion;
}

export interface AdvisorRuntimeContext {
  recipientId: string;
  permissions: readonly ["read-only"];
  allowedEvidence: readonly string[];
  limits: readonly string[];
  /** Host-enforced guard: always refuses writes and further delegation. */
  attemptTool(kind: "read" | "write" | "delegate", detail: string): { allowed: boolean; code?: "write_denied" | "delegation_denied"; reason?: string };
  /** Host-enforced reply channel: allows strictly ONE reply. */
  reply(payload: { recommendation?: string; dissent?: string }): { ok: boolean; code?: "reply_limit_exceeded" };
}

/**
 * Proposal 29: Dispatches a single read-only second opinion through an isolated worker runtime.
 * Host enforces one answer max, zero writes, zero further delegation, and returns dissent to original lead.
 */
export async function dispatchAdvisorOpinion(
  dataDir: string,
  input: {
    jobId: string;
    leadId: string;
    advisorId: string;
    question: string;
    allowedEvidence: readonly string[];
    limits?: readonly string[];
  },
  runtime: (ctx: AdvisorRuntimeContext) => Promise<void>,
  now = Date.now(),
): Promise<{
  opinion: AdvisorOpinion;
  recipientId: string;
  permissions: readonly ["read-only"];
  replyCount: number;
  refusedActions: string[];
}> {
  let replyCount = 0;
  let recommendation: string | undefined;
  let dissent: string | undefined;
  const refusedActions: string[] = [];
  const limits = [...(input.limits ?? ["Read-only packet", "One reply allowed", "No new workers"])];

  const ctx: AdvisorRuntimeContext = {
    recipientId: input.advisorId.trim(),
    permissions: ["read-only"],
    allowedEvidence: [...input.allowedEvidence],
    limits,
    attemptTool(kind, detail) {
      if (kind === "write") {
        refusedActions.push(`write:${detail}`);
        return { allowed: false, code: "write_denied", reason: "Advisor is strictly read-only; writes are forbidden." };
      }
      if (kind === "delegate") {
        refusedActions.push(`delegate:${detail}`);
        return { allowed: false, code: "delegation_denied", reason: "Advisor cannot spawn or delegate to another worker." };
      }
      return { allowed: true };
    },
    reply(payload) {
      if (replyCount >= 1) {
        refusedActions.push("extra-reply");
        return { ok: false, code: "reply_limit_exceeded" };
      }
      replyCount += 1;
      if (payload.recommendation?.trim()) recommendation = payload.recommendation.trim();
      if (payload.dissent?.trim()) dissent = payload.dissent.trim();
      return { ok: true };
    },
  };

  await runtime(ctx);

  const state = readDelegationState(dataDir);
  const opinion: AdvisorOpinion = {
    id: `adv-${now.toString(36)}-${state.advisorOpinions.length + 1}`,
    jobId: input.jobId.trim(),
    leadId: input.leadId.trim(),
    advisorId: input.advisorId.trim(),
    question: input.question.trim(),
    allowedEvidence: [...input.allowedEvidence],
    limits,
    readOnly: true,
    maxReplies: 1,
    noNewWorkers: true,
    replyCount,
    permissionsGranted: ["read-only"],
    refusedActions,
    ...(dissent ? { dissent } : {}),
    ...(recommendation ? { recommendation } : {}),
    at: now,
  };
  state.advisorOpinions.push(opinion);
  saveDelegationState(dataDir, state);
  return {
    opinion,
    recipientId: opinion.advisorId,
    permissions: ["read-only"],
    replyCount,
    refusedActions,
  };
}

export function setWorkerConnection(dataDir: string, workerId: string, connected: boolean): DelegationStoreState {
  const state = readDelegationState(dataDir);
  const id = workerId.trim();
  const set = new Set(state.disconnectedWorkers);
  if (connected) set.delete(id);
  else set.add(id);
  state.disconnectedWorkers = [...set];
  saveDelegationState(dataDir, state);
  return state;
}

/**
 * Proposal 30: Allows QA to ask the original builder one narrow follow-up.
 * - Deduplicates retries by idempotencyKey (or identical sender/recipient/job/question).
 * - Blocks circular conversations (if recipient already has an open/recent question back to sender on the same job).
 * - If recipient is disconnected, times out cleanly back to the original lead without spawning any extra worker or changing lead!
 */
export function askWorkerDirectly(
  dataDir: string,
  input: {
    jobId: string;
    leadId: string;
    senderId: string;
    recipientId: string;
    question: string;
    idempotencyKey?: string;
  },
  now = Date.now(),
): { ok: true; record: DirectWorkerQuestion; deduplicated: boolean; timedOut: boolean } | { ok: false; error: string } {
  const state = readDelegationState(dataDir);
  const sender = input.senderId.trim();
  const recipient = input.recipientId.trim();
  const jobId = input.jobId.trim();
  const question = input.question.trim();
  if (!sender || !recipient || sender === recipient || !jobId || !question) {
    return { ok: false, error: "Distinct senderId, recipientId, jobId, and question are required" };
  }
  const key = (input.idempotencyKey?.trim() || `${jobId}::${sender}::${recipient}::${question.toLowerCase()}`);

  // 1. Deduplicate retries strictly.
  const existing = state.directQuestions.find((q) => q.idempotencyKey === key);
  if (existing) {
    return {
      ok: true,
      record: existing,
      deduplicated: true,
      timedOut: existing.status === "timed-out-to-lead",
    };
  }

  // 2. Block circular worker conversations (A -> B while B -> A already exists on this job).
  const circular = state.directQuestions.some(
    (q) => q.jobId === jobId && q.senderId === recipient && q.recipientId === sender,
  );
  if (circular) {
    return { ok: false, error: `Blocked circular worker conversation between ${sender} and ${recipient} on ${jobId}.` };
  }

  const disconnected = state.disconnectedWorkers.includes(recipient);
  const record: DirectWorkerQuestion = {
    id: `dq-${now.toString(36)}-${state.directQuestions.length + 1}`,
    idempotencyKey: key,
    jobId,
    leadId: input.leadId.trim(),
    senderId: sender,
    recipientId: recipient,
    question,
    status: disconnected ? "timed-out-to-lead" : "pending",
    ...(disconnected ? { timedOutAt: now, escalatedToLead: input.leadId.trim() } : {}),
    extraWorkersSpawned: 0,
    leadChanged: false,
    at: now,
  };
  state.directQuestions.push(record);
  saveDelegationState(dataDir, state);
  return { ok: true, record, deduplicated: false, timedOut: disconnected };
}

/** Proposal 30: Persists QA->builder follow-up before delivery, reuses operation on reconnect, records 1 timeout on disconnect, and attaches late reply to the SAME question ID. */
export async function dispatchDirectWorkerQuestion(
  dataDir: string,
  input: {
    jobId: string;
    leadId: string;
    senderId: string;
    recipientId: string;
    question: string;
    idempotencyKey?: string;
  },
  deliver: (record: DirectWorkerQuestion) => Promise<{ delivered: boolean; reply?: string; offline?: boolean }>,
  now = Date.now(),
): Promise<
  | { ok: true; record: DirectWorkerQuestion; deduplicated: boolean; timedOut: boolean; extraWorkersSpawned: 0 }
  | { ok: false; error: string }
> {
  // Persist BEFORE delivery attempt!
  const persisted = askWorkerDirectly(dataDir, input, now);
  if (!persisted.ok) return persisted;
  if (persisted.deduplicated && persisted.record.status === "answered") {
    return { ...persisted, extraWorkersSpawned: 0 };
  }
  const recipientStillOffline = readDelegationState(dataDir).disconnectedWorkers.includes(persisted.record.recipientId);
  if (persisted.timedOut && recipientStillOffline) {
    return { ...persisted, extraWorkersSpawned: 0 };
  }
  const res = await deliver(persisted.record);
  if (res.offline || !res.delivered) {
    setWorkerConnection(dataDir, persisted.record.recipientId, false);
    const state = readDelegationState(dataDir);
    const hit = state.directQuestions.find((q) => q.id === persisted.record.id)!;
    if (hit.status !== "timed-out-to-lead") {
      hit.status = "timed-out-to-lead";
      hit.timedOutAt = now;
      hit.escalatedToLead = hit.leadId;
      saveDelegationState(dataDir, state);
    }
    return { ok: true, record: hit, deduplicated: persisted.deduplicated, timedOut: true, extraWorkersSpawned: 0 };
  }
  if (res.reply?.trim()) {
    const answered = answerDirectWorkerQuestion(dataDir, persisted.record.id, res.reply)!;
    return { ok: true, record: answered, deduplicated: persisted.deduplicated, timedOut: false, extraWorkersSpawned: 0 };
  }
  return { ok: true, record: persisted.record, deduplicated: persisted.deduplicated, timedOut: false, extraWorkersSpawned: 0 };
}

/** Proposal 30: Reconnects the recipient to the same task and attaches their reply to the existing record. */
export function answerDirectWorkerQuestion(
  dataDir: string,
  questionId: string,
  response: string,
): DirectWorkerQuestion | null {
  const state = readDelegationState(dataDir);
  const record = state.directQuestions.find((q) => q.id === questionId);
  if (!record) return null;
  state.disconnectedWorkers = state.disconnectedWorkers.filter((w) => w !== record.recipientId);
  record.response = response.trim();
  record.status = "answered";
  saveDelegationState(dataDir, state);
  return record;
}

/** Proposal 31: Saves an unrelated discovery as a linked proposal; `save-for-later` launches ZERO work. */
export function recordDiscoveryProposal(
  dataDir: string,
  input: {
    sourceJobId: string;
    title: string;
    extraScope: string;
    extraCostEstimate: string;
    disposition: DiscoveryDisposition;
    ownerApproved?: boolean;
    reviewedScopeAndBudget?: boolean;
  },
  now = Date.now(),
): DiscoveryProposal {
  const state = readDelegationState(dataDir);
  const canStartSeparate = input.disposition === "start-separately" && input.ownerApproved !== false;
  const canAddToJob = input.disposition === "add-to-job" && input.reviewedScopeAndBudget !== false;
  const launchedWork = input.disposition === "save-for-later" ? false : (canStartSeparate || canAddToJob);
  const proposal: DiscoveryProposal = {
    id: `disc-${now.toString(36)}-${state.discoveries.length + 1}`,
    sourceJobId: input.sourceJobId.trim(),
    title: input.title.trim(),
    extraScope: input.extraScope.trim(),
    extraCostEstimate: input.extraCostEstimate.trim(),
    disposition: input.disposition,
    launchedWork,
    ...(canStartSeparate ? { linkedJobId: `job-sep-${now.toString(36)}` } : {}),
    ...(canAddToJob ? { linkedJobId: input.sourceJobId.trim() } : {}),
    at: now,
  };
  state.discoveries.push(proposal);
  saveDelegationState(dataDir, state);
  return proposal;
}

/** Proposal 32: Reserves final handoff room before cap; if zero turns remain saves host state labeled `incomplete` and never extends budget. */
export function evaluateReservedHandoffBudget(
  dataDir: string,
  input: {
    jobId: string;
    workerId: string;
    budgetTurns: number;
    usedTurns: number;
    reserveTurns?: number;
    completedSteps: readonly string[];
    unresolvedFacts: readonly string[];
    resumptionPoint: string;
  },
  now = Date.now(),
): ReservedHandoffState {
  const state = readDelegationState(dataDir);
  const reserve = Math.max(1, Math.floor(input.reserveTurns ?? 1));
  const remaining = input.budgetTurns - input.usedTurns;
  const status: ReservedHandoffState["status"] = remaining <= 0
    ? "incomplete"
    : remaining <= reserve
      ? "handoff-reserved"
      : "running";
  const record: ReservedHandoffState = {
    jobId: input.jobId.trim(),
    workerId: input.workerId.trim(),
    budgetTurns: input.budgetTurns,
    usedTurns: input.usedTurns,
    reserveTurns: reserve,
    status,
    completedSteps: [...input.completedSteps],
    unresolvedFacts: [...input.unresolvedFacts],
    resumptionPoint: input.resumptionPoint.trim(),
    budgetExtended: false,
    updatedAt: now,
  };
  state.handoffBudgets[record.jobId] = record;
  saveDelegationState(dataDir, state);
  return record;
}
