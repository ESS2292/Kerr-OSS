// Round five, the runtime: what Kerr does between your messages, driven from the main window (which stays alive in the
// tray). The decisions are pure functions in ops.ts; this file only watches turns finish, calls the server and keeps
// state the panels subscribe to. Every automatic follow-up is capped, so nothing can loop forever.
import { fingerprintOf, fixtureRevision } from "./audition";
import { cachedModels, compact, createSession, interrupt, latestTodos, onTurnDone, openSession, refresh, rosterNow, rowsOf, runInFolder, send, sessionOf, switchModel, type Session } from "./client";
import { isolatedCodeFolder, markCodeThreads } from "./org-client";
import {
  benchScores, budgetCheck, checkFailurePrompt, ciFailurePrompt, contextLevel, editRepairPrompt, emptyBench, emptyQueue, interventions,
  memoryPrompt, nextBenchPair, nextStartTime, nextStep, noBudget, queueToStart, RESUME_PROMPT, STARTER_COMMANDS, stepPrompt, turnChangedFiles,
  unrepairedEdits, wasInterrupted,
  type Bench, type BenchRun, type Budget, type Check, type CheckRun, type Command, type Queue, type QueueItem, type Verified,
} from "./ops";
import { toast } from "./Toasts";
import { recordHealth } from "./health-store";

// ---------- settings and state ----------

export type OpsSettings = { selfCheck: boolean; autoRepair: boolean; resume: boolean; autoCompact: boolean; notesAfterCommit: boolean; router: boolean };
export const defaultOpsSettings = (): OpsSettings => ({ selfCheck: true, autoRepair: true, resume: true, autoCompact: true, notesAfterCommit: true, router: false });
export type CiWatch = { cwd: string; state: "pushing" | "pending" | "passing" | "failing" | "error"; rounds: number; pr?: { number: number; url: string }; note?: string };

export type OpsState = {
  loaded: boolean;
  settings: OpsSettings;
  queue: Queue;
  bench: Bench;
  commands: Command[];
  budget: Budget;
  verified: Record<string, Verified & { running?: boolean }>;
  stepping: Record<string, boolean>;
  ci: Record<string, CiWatch>;
  merging: Record<string, string>;
  benchRunning: string | null;
  blocked: string | null;
};

let state: OpsState = {
  loaded: false, settings: defaultOpsSettings(), queue: emptyQueue(), bench: emptyBench(), commands: STARTER_COMMANDS, budget: noBudget(),
  verified: {}, stepping: {}, ci: {}, merging: {}, benchRunning: null, blocked: null,
};
const listeners = new Set<(s: OpsState) => void>();
const set = (patch: Partial<OpsState>) => { state = { ...state, ...patch }; listeners.forEach((l) => l(state)); };
export const opsState = () => state;
export function subscribeOps(listener: (s: OpsState) => void): () => void { listeners.add(listener); listener(state); return () => listeners.delete(listener); }

async function api<T>(path: string, init?: RequestInit, timeoutMs = 20_000): Promise<T> {
  const ctrl = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => ctrl.abort(), timeoutMs) : undefined;
  try {
    const res = await fetch(path, { ...init, signal: ctrl.signal, headers: { "content-type": "application/json", ...init?.headers } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 409) throw new Error(typeof body?.error === "string" ? body.error : typeof body?.reason === "string" ? body.reason : `${res.status}`);
    return body as T;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
const readStore = <T>(name: string) => api<{ value: T | null }>(`/api/kerr/ops/store?name=${name}`).then((b) => b.value);
const readAllStores = async (): Promise<[OpsSettings | null, Queue | null, Bench | null, Command[] | null, Budget | null]> => {
  try {
    const { stores } = await api<{ stores?: Record<string, unknown> }>("/api/kerr/ops/bundle");
    if (stores && typeof stores === "object") {
      return [
        (stores.ops ?? null) as OpsSettings | null,
        (stores.queue ?? null) as Queue | null,
        (stores.bench ?? null) as Bench | null,
        (stores.commands ?? null) as Command[] | null,
        (stores.budget ?? null) as Budget | null,
      ];
    }
  } catch { /* fall back to individual reads for older servers */ }
  return Promise.all([readStore<OpsSettings>("ops"), readStore<Queue>("queue"), readStore<Bench>("bench"), readStore<Command[]>("commands"), readStore<Budget>("budget")]);
};
const writeStore = (name: string, value: unknown) => api(`/api/kerr/ops/store?name=${name}`, { method: "PUT", body: JSON.stringify({ value }) }).catch((e: Error) => toast(`Couldn't save: ${e.message}`, { tone: "error" }));

export function saveSettings(patch: Partial<OpsSettings>) { const settings = { ...state.settings, ...patch }; set({ settings }); void writeStore("ops", settings); }
export function saveQueue(queue: Queue) { set({ queue }); void writeStore("queue", queue); }
export function saveBench(bench: Bench) { set({ bench }); void writeStore("bench", bench); }
export function saveCommands(commands: Command[]) { set({ commands }); void writeStore("commands", commands); }
export function saveBudget(budget: Budget) { set({ budget }); invalidateSpentCache(); void writeStore("budget", budget); }

// ---------- sending, always through the budget guard ----------

const sentByKerr = new Map<string, number>(); // follow-ups Kerr sent per thread since you last wrote
const MAX_FOLLOWUPS = 4;
const SPENT_CACHE_MS = 30_000;
type SpentSnapshot = { day: number; byThread: Map<string, number> };
let spentCache: { at: number; data: SpentSnapshot } | null = null;
let spentInflight: Promise<SpentSnapshot> | null = null;

function invalidateSpentCache(): void {
  spentCache = null;
}

async function spentToday(): Promise<SpentSnapshot> {
  if (spentCache && Date.now() - spentCache.at < SPENT_CACHE_MS) return spentCache.data;
  if (spentInflight) return spentInflight;
  spentInflight = (async () => {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const today = rosterNow().sessions.filter((s) => s.updatedAt >= start.getTime()).slice(0, 40);
    const byThread = new Map<string, number>();
    await Promise.all(today.map(async (s) => {
      const u = await api<{ usage?: { cost?: number } }>(`/api/kerr/usage/thread?threadId=${encodeURIComponent(s.threadId)}`).catch(() => ({ usage: undefined }));
      byThread.set(s.threadId, u.usage?.cost ?? 0);
    }));
    const data: SpentSnapshot = { day: [...byThread.values()].reduce((a, b) => a + b, 0), byThread };
    spentCache = { at: Date.now(), data };
    return data;
  })().finally(() => { spentInflight = null; });
  return spentInflight;
}

/** Whether Kerr may spend on this thread now; null when it may. */
export async function budgetBlock(threadId: string): Promise<string | null> {
  if (state.budget.perDay === null && state.budget.perSession === null) return null;
  const spent = await spentToday();
  const out = budgetCheck(state.budget, { session: spent.byThread.get(threadId) ?? 0, day: spent.day });
  return out.ok ? null : out.reason;
}

/** Kerr's own follow-up message: counted, capped, and stopped by the budget. */
async function followUp(threadId: string, text: string, why: string): Promise<boolean> {
  const s = sessionOf(threadId);
  if (!s) return false;
  const n = sentByKerr.get(threadId) ?? 0;
  if (n >= MAX_FOLLOWUPS) { toast(`Kerr stopped following up on "${s.title}" after ${MAX_FOLLOWUPS} tries. It needs you.`); return false; }
  const blocked = await budgetBlock(threadId);
  if (blocked) { set({ blocked }); toast(`${blocked} Kerr did not send: ${why}.`, { tone: "error" }); return false; }
  sentByKerr.set(threadId, n + 1);
  await send(s.profileId, threadId, text).catch((e: Error) => toast(e.message, { tone: "error" }));
  return true;
}
// ---------- 4. handoff between engines ----------

const handoffs = new Map<string, string>();
/** Written when a session moves to another engine; goes ahead of the next message you send there. */
export function setHandoff(threadId: string, note: string) { handoffs.set(threadId, note); }
export function takeHandoff(threadId: string): string | null { const note = handoffs.get(threadId) ?? null; handoffs.delete(threadId); return note; }

/** You wrote to the session yourself: Kerr's follow-up count starts over. */
export const userSent = (threadId: string) => sentByKerr.delete(threadId);

// ---------- 1. checks ----------

const checkCache = new Map<string, Check[]>();
export async function checksOf(cwd: string): Promise<Check[]> {
  const hit = checkCache.get(cwd);
  if (hit) return hit;
  const { checks } = await api<{ checks: Check[] }>(`/api/kerr/ops/checks?cwd=${encodeURIComponent(cwd)}`).catch(() => ({ checks: [] as Check[] }));
  checkCache.set(cwd, checks);
  return checks;
}

/** Runs the project's checks in a session's folder and records the result on the session. */
export async function runChecks(threadId: string, attempt = 0): Promise<Verified | null> {
  const s = sessionOf(threadId);
  if (!s?.cwd) return null;
  const checks = await checksOf(s.cwd);
  if (!checks.length) return null;
  set({ verified: { ...state.verified, [threadId]: { at: Date.now(), ok: false, runs: [], attempt, running: true } } });
  const runs: CheckRun[] = [];
  for (const c of checks) {
    const out = await runInFolder(s.cwd, c.command).catch((e: Error) => ({ code: null, output: e.message, timedOut: false }));
    runs.push({ label: c.label, command: c.command, ok: out.code === 0 && !out.timedOut, output: out.output, timedOut: out.timedOut });
    if (out.code !== 0) break; // later checks rarely tell more once one fails
  }
  const verified: Verified = { at: Date.now(), ok: runs.every((r) => r.ok), runs, attempt };
  set({ verified: { ...state.verified, [threadId]: verified } });
  recordHealth(s.cwd, verified.ok, verified.at);
  return verified;
}

// ---------- the turn-done pipeline ----------

const without = <T>(record: Record<string, T>, key: string): Record<string, T> => Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
const busy = new Set<string>();

async function afterTurn(threadId: string, ok: boolean): Promise<void> {
  if (busy.has(threadId)) return;
  busy.add(threadId);
  try {
    await settle(700); // let the turn's last rows and the session state land
    await openSession(threadId).catch(() => undefined);
    const s = sessionOf(threadId), rows = rowsOf(threadId) ?? [];
    if (!s) return;
    let followed = false;

    // 4. A nearly full context gets compacted before the next turn needs the room.
    if (state.settings.autoCompact && contextLevel(s)?.tone === "full") {
      await compact(s.profileId, threadId).then(() => toast(`Compacted "${s.title}": its context was nearly full`), () => undefined);
    }
    // 2. Failed edits the agent walked away from.
    if (ok && state.settings.autoRepair) {
      const broken = unrepairedEdits(rows);
      if (broken.length) followed = await followUp(threadId, editRepairPrompt(broken), "an edit repair");
    }
    // 1. The project's own checks, after a turn that changed files.
    if (!followed && ok && state.settings.selfCheck && s.cwd && turnChangedFiles(rows)) {
      const attempt = (state.verified[threadId]?.ok === false ? state.verified[threadId]!.attempt + 1 : 0);
      const v = await runChecks(threadId, attempt);
      if (v && !v.ok && attempt < 2) followed = await followUp(threadId, checkFailurePrompt(v.runs), "a fix for the failing checks");
      else if (v && !v.ok) toast(`"${s.title}": the checks still fail after ${attempt + 1} fixes. It needs you.`, { tone: "error" });
    }
    // 5. A plan running step by step.
    if (!followed && ok && state.stepping[threadId]) {
      const todos = latestTodos(rows);
      const step = nextStep(todos);
      if (step && todos) followed = await followUp(threadId, stepPrompt(todos, step.index), "the next plan step");
      else { set({ stepping: { ...state.stepping, [threadId]: false } }); toast(`"${s.title}": every step of the plan is done`); }
    }
    // 9. A merge that hit conflicts, now resolved by the agent: try again.
    if (!followed && state.merging[threadId]) void mergeSession(threadId);
    // 10. A GitHub issue's fix: commit, push and watch the checks.
    if (!followed && ok && state.ci[threadId]) void shipAndWatch(threadId);

    if (!followed) {
      settleQueue(threadId, ok);
      void settleBench(threadId);
    }
  } finally {
    busy.delete(threadId);
  }
}

// ---------- 3. crash survival ----------

const INFLIGHT = "kerr.inflight";
let lastInflightJson: string | null = null;
function rememberInflight() {
  const next = JSON.stringify(rosterNow().sessions.filter((s) => s.state === "running").map((s) => s.threadId));
  if (next === lastInflightJson) return;
  lastInflightJson = next;
  try { localStorage.setItem(INFLIGHT, next); } catch { /* ok */ }
}
async function resumeInterrupted() {
  let ids: string[] = [];
  try { ids = JSON.parse(localStorage.getItem(INFLIGHT) ?? "[]") as string[]; } catch { /* none */ }
  if (!ids.length || !state.settings.resume) return;
  let resumed = 0;
  for (const id of ids.slice(0, 10)) {
    const s = sessionOf(id);
    if (!s || s.state === "running" || s.state === "needs-you") continue;
    await openSession(id).catch(() => undefined);
    if (wasInterrupted(rowsOf(id))) { if (await followUp(id, RESUME_PROMPT, "a resume after restart")) resumed++; }
  }
  if (resumed) toast(`Picked up ${resumed} ${resumed === 1 ? "session" : "sessions"} that Kerr's restart cut off`);
}

// ---------- 5. step by step ----------

export function startSteps(threadId: string) {
  const rows = rowsOf(threadId) ?? [];
  const todos = latestTodos(rows), step = nextStep(todos);
  if (!step || !todos) { toast("This session has no plan with steps left. Ask for a plan first (Plan mode)."); return; }
  set({ stepping: { ...state.stepping, [threadId]: true } });
  void followUp(threadId, stepPrompt(todos, step.index), "the first plan step");
}
export const stopSteps = (threadId: string) => set({ stepping: { ...state.stepping, [threadId]: false } });

// ---------- 7. project notes after a commit ----------

export function afterCommit(threadId: string) {
  if (state.settings.notesAfterCommit) void followUp(threadId, memoryPrompt(), "the project notes update");
}

// ---------- 8. overnight queue ----------

async function startItem(item: QueueItem): Promise<void> {
  const mark = (patch: Partial<QueueItem>) => saveQueue({ ...state.queue, items: state.queue.items.map((i) => (i.id === item.id ? { ...i, ...patch } : i)) });
  mark({ status: "running", startedAt: Date.now() });
  try {
    const folder = item.cwd ? await isolatedCodeFolder(item.cwd, item.title) : undefined;
    const threadId = await createSession(item.profileId, item.title, folder);
    if (folder) await markCodeThreads([threadId]).catch(() => undefined);
    mark({ threadId });
    await send(item.profileId, threadId, item.prompt);
  } catch (e) {
    mark({ status: "failed", endedAt: Date.now(), note: e instanceof Error ? e.message : String(e) });
  }
}

function settleQueue(threadId: string, ok: boolean) {
  const item = state.queue.items.find((i) => i.threadId === threadId && i.status === "running");
  if (!item) return;
  const v = state.verified[threadId];
  const status: QueueItem["status"] = sessionOf(threadId)?.state === "needs-you" ? "needs-you" : ok && (!v || v.ok) ? "done" : "failed";
  saveQueue({ ...state.queue, items: state.queue.items.map((i) => (i.id === item.id ? { ...i, status, endedAt: Date.now(), ...(v && !v.ok ? { note: "checks fail" } : {}) } : i)) });
  pumpQueue();
}

function pumpQueue() {
  const q = state.queue;
  if (!q.running && q.startAt) {
    const at = nextStartTime(q.startAt, new Date(Date.now() - 60_000));
    if (at !== null && at <= Date.now()) { saveQueue({ ...q, running: true, startAt: null }); return pumpQueue(); }
  }
  for (const item of queueToStart(state.queue)) void startItem(item);
  if (state.queue.running && !state.queue.items.some((i) => i.status === "waiting" || i.status === "running")) {
    saveQueue({ ...state.queue, running: false });
    toast("The queue is finished. Your morning report is in the Queue panel.");
  }
}
export function runQueueNow() { saveQueue({ ...state.queue, running: true }); pumpQueue(); }
export function pauseQueue() { saveQueue({ ...state.queue, running: false }); }

// ---------- 9. merge helper ----------

export async function mergeSession(threadId: string): Promise<void> {
  const s = sessionOf(threadId);
  if (!s?.cwd) return;
  type Merge = { ok: boolean; stage: string; into?: string; branch?: string; files?: string[]; reason?: string };
  const out: Merge = await api<Merge>("/api/kerr/ops/merge", { method: "POST", body: JSON.stringify({ cwd: s.cwd }) })
    .catch((e: Error): Merge => ({ ok: false, stage: "blocked", reason: e.message }));
  if (out.ok) { set({ merging: without(state.merging, threadId) }); toast(`Merged ${out.branch} into ${out.into}`); return; }
  if (out.stage === "conflicts" && out.files?.length) {
    set({ merging: { ...state.merging, [threadId]: out.into ?? "main" } });
    toast(`${out.files.length} ${out.files.length === 1 ? "file conflicts" : "files conflict"} with ${out.into}: the agent is resolving ${out.files.length === 1 ? "it" : "them"}`);
    await followUp(threadId, `Merging ${out.into} into this branch left conflicts in: ${out.files.join(", ")}. Resolve each one keeping what both sides meant, run the project's checks, then commit the merge with git (git add, then git commit --no-edit). Kerr finishes the merge after.`, "conflict resolution");
    return;
  }
  set({ merging: without(state.merging, threadId) });
  toast(out.reason ?? "The merge could not run", { tone: "error" });
}

// ---------- 10. GitHub loop ----------

export async function startIssue(input: { cwd: string; profileId: string; issue: { number: number; title: string; body: string; url: string }; prompt: string }): Promise<string> {
  const folder = await isolatedCodeFolder(input.cwd, `issue-${input.issue.number}-${input.issue.title}`);
  const threadId = await createSession(input.profileId, `#${input.issue.number} ${input.issue.title}`.slice(0, 80), folder);
  await markCodeThreads([threadId]).catch(() => undefined);
  set({ ci: { ...state.ci, [threadId]: { cwd: folder, state: "pushing", rounds: 0 } } });
  await send(input.profileId, threadId, input.prompt);
  return threadId;
}

async function shipAndWatch(threadId: string) {
  const watch = state.ci[threadId], s = sessionOf(threadId);
  if (!watch || !s) return;
  const put = (patch: Partial<CiWatch>) => set({ ci: { ...state.ci, [threadId]: { ...state.ci[threadId]!, ...patch } } });
  put({ state: "pushing" });
  await api("/api/kerr/git/commit", { method: "POST", body: JSON.stringify({ cwd: watch.cwd, message: s.title }) }).catch(() => undefined);
  type Opened = { ok: boolean; pr?: { number: number; url: string }; reason?: string };
  const pr: Opened = await api<Opened>("/api/kerr/git/pr", { method: "POST", body: JSON.stringify({ cwd: watch.cwd, title: s.title, body: `Opened by Kerr for ${s.title}.` }) }).catch((e: Error): Opened => ({ ok: false, reason: e.message }));
  if (!pr.ok) { put({ state: "error", note: pr.reason }); return; }
  put({ state: "pending", ...(pr.pr ? { pr: pr.pr } : {}) });
  const started = Date.now();
  while (Date.now() - started < 45 * 60_000) {
    await settle(60_000);
    const out = await api<{ ok: boolean; ci?: { state: string; failed: { name: string; url: string; log: string }[] }; reason?: string }>(`/api/kerr/ops/ci?cwd=${encodeURIComponent(watch.cwd)}`).catch(() => null);
    if (!out?.ok || !out.ci) continue;
    if (out.ci.state === "passing" || out.ci.state === "none") { put({ state: "passing" }); toast(`"${s.title}": GitHub checks pass. The PR is ready for you.`); return; }
    if (out.ci.state === "failing") {
      const rounds = (state.ci[threadId]?.rounds ?? 0) + 1;
      put({ state: "failing", rounds });
      if (rounds > 3) { toast(`"${s.title}": GitHub checks still fail after 3 fixes. It needs you.`, { tone: "error" }); return; }
      await followUp(threadId, ciFailurePrompt(out.ci.failed), "a fix for the failing GitHub checks");
      return; // the next finished turn ships and watches again
    }
  }
  put({ state: "error", note: "Checks took over 45 minutes" });
}

// ---------- 13. budget guard, live ----------

let lastBudgetSig = "";
async function guardBudget() {
  if (state.budget.perDay === null && state.budget.perSession === null) { if (state.blocked) set({ blocked: null }); lastBudgetSig = ""; return; }
  const sessions = rosterNow().sessions;
  const running = sessions.filter((s) => s.state === "running");
  const sig = `${state.budget.perDay ?? ""}|${state.budget.perSession ?? ""}|${sessions.map((s) => `${s.threadId}:${s.updatedAt}`).join(",")}`;
  if (running.length === 0 && sig === lastBudgetSig) return;
  lastBudgetSig = sig;
  const spent = await spentToday();
  let blocked: string | null = null;
  for (const s of running) {
    const out = budgetCheck(state.budget, { session: spent.byThread.get(s.threadId) ?? 0, day: spent.day });
    if (!out.ok) { blocked = out.reason; await interrupt(s.profileId, s.threadId).catch(() => undefined); toast(`Stopped "${s.title}": ${out.reason}`, { tone: "error" }); }
  }
  const day = budgetCheck({ perSession: null, perDay: state.budget.perDay }, { session: 0, day: spent.day });
  set({ blocked: blocked ?? (day.ok ? null : day.reason) });
}

// ---------- 17. Kerr Bench ----------

export function startBench(label: string) {
  if (!state.bench.tasks.length || !state.bench.configs.length) { toast("Add at least one task and one setup to compare first."); return; }
  const run: BenchRun = { id: `run-${Date.now().toString(36)}`, at: Date.now(), label: label || new Date().toLocaleString(), results: [] };
  saveBench({ ...state.bench, runs: [run, ...state.bench.runs].slice(0, 30) });
  set({ benchRunning: run.id });
  void benchNext();
}
export const stopBench = () => set({ benchRunning: null });

async function benchNext() {
  const run = state.bench.runs.find((r) => r.id === state.benchRunning);
  if (!run) return;
  const pair = nextBenchPair(state.bench, run);
  if (!pair) { set({ benchRunning: null }); const top = benchScores(run, state.bench.configs).sort((a, b) => b.passRate - a.passRate)[0]; toast(`Kerr Bench finished${top ? `: ${top.label} passed ${top.passed} of ${top.tasks}` : ""}`); return; }
  const { task, config } = pair;
  const owner = rosterNow().profiles.find((p) => p.id === config.profileId);
  const ran = config.model ?? (owner?.engine && owner.model ? { instanceId: owner.engine, model: owner.model } : null);
  const contextWindow = ran ? cachedModels().find((m) => m.instanceId === ran.instanceId && m.model === ran.model)?.contextWindow ?? null : null;
  const result = { taskId: task.id, configId: config.id, startedAt: Date.now(), passed: null, interventions: 0, tokens: 0, cost: 0, fixture: fixtureRevision(task), ...(ran ? { fingerprint: fingerprintOf({ ...ran, contextWindow }) } : {}) } as BenchRun["results"][number];
  const put = (patch: Partial<BenchRun["results"][number]>) => saveBench({ ...state.bench, runs: state.bench.runs.map((r) => (r.id === run.id ? { ...r, results: r.results.some((x) => x.taskId === task.id && x.configId === config.id) ? r.results.map((x) => (x.taskId === task.id && x.configId === config.id ? { ...x, ...patch } : x)) : [...r.results, { ...result, ...patch }] } : r)) });
  put({});
  try {
    const folder = await isolatedCodeFolder(task.cwd, `bench-${task.title}`);
    const threadId = await createSession(config.profileId, `Bench: ${task.title}`, folder);
    await markCodeThreads([threadId]).catch(() => undefined);
    if (config.model) await switchModel(config.profileId, threadId, config.model).catch(() => undefined);
    put({ threadId });
    await send(config.profileId, threadId, task.prompt);
  } catch (e) {
    put({ passed: false, endedAt: Date.now(), note: e instanceof Error ? e.message : String(e) });
    void benchNext();
  }
}

async function settleBench(threadId: string) {
  const run = state.bench.runs.find((r) => r.id === state.benchRunning);
  const result = run?.results.find((r) => r.threadId === threadId && !r.endedAt);
  if (!run || !result) return;
  const task = state.bench.tasks.find((t) => t.id === result.taskId);
  const s = sessionOf(threadId);
  let passed: boolean | null = null;
  if (task?.check.trim() && s?.cwd) {
    const out = await runInFolder(s.cwd, task.check).catch(() => ({ code: null, timedOut: false, output: "" }));
    passed = out.code === 0 && !out.timedOut;
  } else {
    const v = state.verified[threadId];
    passed = v ? v.ok : s?.state !== "failed";
  }
  const usage = await api<{ usage?: { input?: number; output?: number; cost?: number } }>(`/api/kerr/usage/thread?threadId=${encodeURIComponent(threadId)}`).catch(() => ({ usage: undefined }));
  const patch = { endedAt: Date.now(), passed, interventions: interventions(rowsOf(threadId) ?? []), tokens: (usage.usage?.input ?? 0) + (usage.usage?.output ?? 0), cost: usage.usage?.cost ?? 0 };
  saveBench({ ...state.bench, runs: state.bench.runs.map((r) => (r.id === run.id ? { ...r, results: r.results.map((x) => (x === result || (x.threadId === threadId && !x.endedAt) ? { ...x, ...patch } : x)) } : r)) });
  void benchNext();
}

/** Saves a finished session as a bench task: its first message, its folder, and a check command. */
export function benchTaskFrom(session: Session, firstMessage: string, check: string) {
  const cwd = (session.cwd ?? "").replace(/[\\/](\.kerr-worktrees|worktrees)[\\/].*$/i, "");
  if (!cwd) { toast("Only sessions in a project folder can become bench tasks."); return; }
  saveBench({ ...state.bench, tasks: [...state.bench.tasks, { id: `t-${Date.now().toString(36)}`, title: session.title.slice(0, 80), prompt: firstMessage, cwd, check }] });
  toast(`Added "${session.title}" to Kerr Bench`);
}

// ---------- start ----------

let started = false;
export function startOps(): () => void {
  if (started) return () => undefined;
  started = true;
  void readAllStores().then(([settings, queue, bench, commands, budget]) => {
    set({
      loaded: true,
      settings: { ...defaultOpsSettings(), ...settings },
      // A queue item that was running when Kerr closed is picked up by the crash resume, not started twice.
      queue: queue ? { ...emptyQueue(), ...queue } : emptyQueue(),
      bench: bench ? { ...emptyBench(), ...bench } : emptyBench(),
      commands: Array.isArray(commands) ? commands : STARTER_COMMANDS,
      budget: budget ?? noBudget(),
    });
    // Pick up cut-off work once the roster is in; avoid redundant /api/bots refresh when SSE already populated it.
    setTimeout(() => {
      if (rosterNow().sessions.length > 0) void resumeInterrupted();
      else void refresh().then(resumeInterrupted);
    }, 6_000);
  }, () => set({ loaded: true }));
  const offTurn = onTurnDone((threadId, ok) => { invalidateSpentCache(); void afterTurn(threadId, ok); });
  const inflight = setInterval(rememberInflight, 15_000);
  const pump = setInterval(() => { if (state.loaded && (state.queue.running || state.queue.startAt)) pumpQueue(); }, 30_000);
  const guard = setInterval(() => { void guardBudget(); }, 60_000);
  return () => { offTurn(); clearInterval(inflight); clearInterval(pump); clearInterval(guard); started = false; };
}
