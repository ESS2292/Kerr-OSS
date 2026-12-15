// Round five, the logic: what Kerr does on its own between your messages. Pure, so all of it is tested without a window.
// The driver that runs it is ops-driver.ts; the panels are OpsPanels.tsx.
import type { Row, Session, Todo } from "./client";
import type { CatalogModel } from "./switch-preview";

// ---------- 1. Checks itself before saying done ----------

/** A tool call that changes a file (the same test the transcript marks use). */
const EDIT = /^(edit|write|multiedit|patch|apply|create|str_replace)/i;

export type Check = { label: string; command: string };
export type CheckRun = { label: string; command: string; ok: boolean; output: string; timedOut: boolean };
export type Verified = { at: number; ok: boolean; runs: CheckRun[]; attempt: number };

/** Did this turn change anything worth checking: a file edit or write, not just reads and searches. */
export function turnChangedFiles(rows: readonly Row[]): boolean {
  let start = rows.length - 1;
  while (start > 0 && rows[start - 1]!.kind !== "turn") start--;
  return rows.slice(start).some((r) => r.kind === "tool" && r.tool.done && r.tool.ok !== false && EDIT.test(r.tool.title.trim()));
}

const tail = (text: string, max = 2500) => (text.length > max ? `…${text.slice(-max)}` : text);

/** What the agent hears when its checks fail: which, the end of each failing output, and what to do. */
export function checkFailurePrompt(runs: readonly CheckRun[]): string {
  const failed = runs.filter((r) => !r.ok);
  return [
    "Kerr ran this project's checks after your last turn and some failed:",
    ...failed.map((r) => `\n### ${r.label}: \`${r.command}\`${r.timedOut ? " (timed out)" : ""}\n\`\`\`\n${tail(r.output.trim())}\n\`\`\``),
    "\nFix the cause (not the checks), run them again yourself, and say what you changed.",
  ].join("\n");
}

// ---------- 2. Repairs its own edits ----------

/** Edits in the last turn that failed and were never redone: the agent gave up on them without saying so. */
export function unrepairedEdits(rows: readonly Row[]): string[] {
  let start = rows.length - 1;
  while (start > 0 && rows[start - 1]!.kind !== "turn") start--;
  const turn = rows.slice(start);
  const out: string[] = [];
  turn.forEach((row, i) => {
    if (row.kind !== "tool" || !row.tool.done || row.tool.ok !== false || !EDIT.test(row.tool.title.trim())) return;
    const target = row.tool.summary || row.tool.title;
    const redone = turn.slice(i + 1).some((r) => r.kind === "tool" && r.tool.done && r.tool.ok !== false && EDIT.test(r.tool.title.trim()) && (r.tool.summary || r.tool.title) === target);
    if (!redone && !out.includes(target)) out.push(target);
  });
  return out;
}

export const editRepairPrompt = (targets: readonly string[]) =>
  `${targets.length === 1 ? "An edit" : `${targets.length} edits`} failed and ${targets.length === 1 ? "was" : "were"} not redone: ${targets.map((t) => `\`${t}\``).join(", ")}. Read the file again as it is now, then make the change again. Do not skip it.`;

// ---------- 3. Survives a crash ----------

/** A session that was mid-turn: it has rows, its last row is not a finished turn or a question for you. */
export function wasInterrupted(rows: readonly Row[] | undefined): boolean {
  if (!rows?.length) return false;
  const last = rows[rows.length - 1]!;
  if (last.kind === "turn") return false;
  if (last.kind === "ask") return false;
  return true;
}

export const RESUME_PROMPT = "Kerr restarted while you were working. Check the folder for what you already did, then carry on from where you left off.";

// ---------- 4. Context meter and handoff ----------

export type ContextLevel = { used: number; window: number; ratio: number; tone: "ok" | "high" | "full" } | null;
export function contextLevel(session: Pick<Session, "contextTokens" | "contextWindow">): ContextLevel {
  const used = session.contextTokens ?? 0, window = session.contextWindow ?? 0;
  if (!used || !window) return null;
  const ratio = Math.min(1.5, used / window);
  return { used, window, ratio, tone: ratio >= 0.85 ? "full" : ratio >= 0.65 ? "high" : "ok" };
}

/** A written handoff for the next model when a session moves to another engine: what was asked, the plan, what changed. */
export function handoffNote(rows: readonly Row[], todos: Todo[] | null, files: readonly string[]): string {
  const asks = rows.filter((r): r is Extract<Row, { text: string }> => r.kind === "user").slice(-3).map((r) => `- ${r.text.replace(/\s+/g, " ").slice(0, 300)}`);
  const lastReply = [...rows].reverse().find((r) => r.kind === "agent") as Extract<Row, { text: string }> | undefined;
  return [
    "Context from the model that worked on this session before you (Kerr wrote this handoff):",
    asks.length ? `\nWhat was asked most recently:\n${asks.join("\n")}` : "",
    todos?.length ? `\nThe plan:\n${todos.map((t) => `- [${t.status === "completed" ? "x" : t.status === "in_progress" ? "~" : " "}] ${t.content}`).join("\n")}` : "",
    files.length ? `\nFiles changed so far: ${files.slice(0, 30).join(", ")}${files.length > 30 ? "…" : ""}` : "",
    lastReply ? `\nIts last reply ended:\n${tail(lastReply.text.trim(), 1200)}` : "",
    "\nRead what you need from the folder before changing anything.",
  ].filter(Boolean).join("\n");
}

// ---------- 5. Plan, then step by step ----------

/** The next step of a plan to run, or null when everything is done. */
export function nextStep(todos: readonly Todo[] | null): { index: number; todo: Todo } | null {
  if (!todos?.length) return null;
  const index = todos.findIndex((t) => t.status !== "completed");
  return index < 0 ? null : { index, todo: todos[index]! };
}

export const stepPrompt = (todos: readonly Todo[], index: number) =>
  `Do step ${index + 1} of ${todos.length} only: ${todos[index]!.content}\nWhen it is done, mark it completed in your to-do list, run the checks that apply, and stop. Do not start the next step.`;

// ---------- 6. Tests in the browser ----------

export const browserCheckPrompt = (url: string) =>
  `Open ${url} with your browser tool. Look at the page like a user would: take a screenshot, read the console for errors and warnings, and try the main thing this page is for. Fix anything broken or ugly you find, then check again and report what you saw and changed.`;

// ---------- 7. Project memory ----------

export const MEMORY_HEADING = "## Kerr project notes";
export const memoryPrompt = () =>
  `Before you finish: update the "${MEMORY_HEADING}" section of AGENTS.md in the project root (create the file or the section if it is missing; keep everything else in the file as it is). Keep the section under 40 lines: how to build, test and run this project, where the important code lives, conventions, and gotchas you hit this session. Replace stale lines instead of only adding. Then commit nothing; just say "Notes updated."`;

// ---------- 8. Overnight queue ----------

export type QueueItem = {
  id: string; title: string; prompt: string; cwd: string | null; profileId: string;
  status: "waiting" | "running" | "done" | "failed" | "needs-you";
  threadId?: string; startedAt?: number; endedAt?: number; note?: string;
};
export type Queue = { items: QueueItem[]; running: boolean; parallel: number; startAt: string | null };
export const emptyQueue = (): Queue => ({ items: [], running: false, parallel: 1, startAt: null });

/** The background inbox: finished work to review, work in flight, and failures. */
export function partitionQueue(items: QueueItem[]): { ready: QueueItem[]; active: QueueItem[]; history: QueueItem[] } {
  return {
    ready: items.filter((i) => i.status === "done" || i.status === "needs-you"),
    active: items.filter((i) => i.status === "waiting" || i.status === "running"),
    history: items.filter((i) => i.status === "failed"),
  };
}

export function nextReview(items: QueueItem[]): QueueItem | null {
  return partitionQueue(items).ready[0] ?? null;
}

export function inboxCounts(items: QueueItem[]): { ready: number; active: number; failed: number } {
  const groups = partitionQueue(items);
  return { ready: groups.ready.length, active: groups.active.length, failed: groups.history.length };
}

export function handoffChecklist(kind: string): string[] {
  if (kind === "engine") return ["Thread and tool history", "Current plan", "Changed files", "Written handoff"];
  return ["Same conversation", "Same model settings"];
}

/** Items to start now: waiting ones, up to the parallel limit minus those already running, in order. */
export function queueToStart(q: Queue): QueueItem[] {
  if (!q.running) return [];
  const busy = q.items.filter((i) => i.status === "running").length;
  return q.items.filter((i) => i.status === "waiting").slice(0, Math.max(0, q.parallel - busy));
}

/** "23:30" today, or tomorrow when that time has passed: when a scheduled queue starts. */
export function nextStartTime(hhmm: string, now = new Date()): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  const at = new Date(now);
  at.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at.getTime();
}

// ---------- 10. GitHub loop ----------

export const issuePrompt = (issue: { number: number; title: string; body: string; url: string }) =>
  `Fix GitHub issue #${issue.number}: ${issue.title}\n${issue.url}\n\n${issue.body.trim().slice(0, 5000) || "(no description)"}\n\nReproduce it first if you can, fix the cause, add a test, and run the project's checks.`;

export const ciFailurePrompt = (failed: { name: string; url: string; log: string }[]) => [
  "The pull request's checks on GitHub failed:",
  ...failed.map((f) => `\n### ${f.name}\n${f.url}${f.log ? `\n\`\`\`\n${tail(f.log.trim(), 3000)}\n\`\`\`` : "\n(no log available: open the link)"}`),
  "\nFix the cause here, run the same checks locally, and commit the fix. Kerr pushes it and watches the checks again.",
].join("\n");

// ---------- 11. Smart model router ----------

export type Effort = "light" | "normal" | "heavy";
const HEAVY = /\b(refactor|architect|migrat|redesign|rewrite|security|race condition|concurren|performance|optimi[sz]e|debug|root cause|across the (code|repo)|whole (app|repo|codebase)|crew)\b/i;
const LIGHT = /\b(typo|rename|explain|what does|summari[sz]e|comment|readme|format|lint fix|small|quick|one line)\b/i;
export function effortOf(text: string): Effort {
  if (HEAVY.test(text) || text.length > 1200) return "heavy";
  if (LIGHT.test(text) && text.length < 400) return "light";
  return "normal";
}

/** A rough rank of a model's strength by name: frontier families high, minis and small locals low. */
export function strength(m: Pick<CatalogModel, "model" | "label" | "local">): number {
  const s = `${m.model} ${m.label}`.toLowerCase();
  if (m.local) return /\b(70b|72b|405b|235b)\b/.test(s) ? 3 : 1;
  if (/(mini|nano|flash-lite|haiku|small|lite|8b|7b)/.test(s)) return 2;
  if (/(opus|gpt-5(?!.*mini)|o3|gemini.*pro|grok-4|fable|mythos|sonnet|kimi-k2|glm-4\.6|qwen3-coder|deepseek-v3|codex)/.test(s)) return 4;
  return 3;
}

/**
 * Picks a model for a task: heavy work gets the strongest usable model, light work the cheapest usable one, normal work
 * something in between. Usable means signed in, available, not out of quota, and not billed per token unless allowed.
 */
export function routeModel(text: string, models: readonly CatalogModel[], opts: { outOfQuota?: (m: CatalogModel) => boolean; allowMetered?: boolean } = {}): { pick: CatalogModel; effort: Effort; why: string } | null {
  const usable = models.filter((m) => m.available !== false && (m.local || m.signedIn !== false) && !opts.outOfQuota?.(m) && (opts.allowMetered || m.access !== "api"));
  if (!usable.length) return null;
  const effort = effortOf(text);
  const ranked = [...usable].sort((a, b) => strength(b) - strength(a) || Number(b.access === "subscription") - Number(a.access === "subscription"));
  const pick = effort === "heavy" ? ranked[0]! : effort === "light" ? [...ranked].reverse().find((m) => strength(m) >= 2) ?? ranked[ranked.length - 1]! : ranked.find((m) => strength(m) <= 3) ?? ranked[0]!;
  const why = effort === "heavy" ? "a big job: the strongest model you can use" : effort === "light" ? "a small job: a lighter model, so your best limits last" : "an ordinary job: a solid everyday model";
  return { pick, effort, why };
}

// ---------- 13. Budget guard ----------

export type Budget = { perSession: number | null; perDay: number | null };
export const noBudget = (): Budget => ({ perSession: null, perDay: null });
export type BudgetCheck = { ok: true } | { ok: false; reason: string };
export function budgetCheck(budget: Budget, spent: { session: number; day: number }): BudgetCheck {
  if (budget.perSession !== null && spent.session >= budget.perSession) return { ok: false, reason: `This session has spent $${spent.session.toFixed(2)} of its $${budget.perSession.toFixed(2)} cap.` };
  if (budget.perDay !== null && spent.day >= budget.perDay) return { ok: false, reason: `Kerr has spent $${spent.day.toFixed(2)} of today's $${budget.perDay.toFixed(2)} cap.` };
  return { ok: true };
}

// ---------- 14. Chief of Staff briefing ----------

export type Briefing = { done: { threadId: string; title: string }[]; stuck: { threadId: string; title: string; why: string }[]; next: string[] };
export function briefing(sessions: readonly Session[], finished: readonly { threadId: string; ok: boolean; at: number }[], queue: Queue, since: number): Briefing {
  const title = (id: string) => sessions.find((s) => s.threadId === id)?.title ?? "A session";
  const recent = finished.filter((f) => f.at >= since);
  const lastOf = new Map<string, boolean>();
  for (const f of recent) lastOf.set(f.threadId, f.ok);
  const done = [...lastOf].filter(([, ok]) => ok).map(([threadId]) => ({ threadId, title: title(threadId) }));
  const stuck = [
    ...sessions.filter((s) => s.state === "needs-you").map((s) => ({ threadId: s.threadId, title: s.title, why: "waiting on you" })),
    ...[...lastOf].filter(([id, ok]) => !ok && !sessions.some((s) => s.threadId === id && s.state === "needs-you")).map(([threadId]) => ({ threadId, title: title(threadId), why: "failed" })),
  ];
  const waiting = queue.items.filter((i) => i.status === "waiting");
  const next = [
    ...(stuck.length ? [`Unblock ${stuck.length === 1 ? "the session that is stuck" : `the ${stuck.length} stuck sessions`}`] : []),
    ...(waiting.length ? [`Run the ${waiting.length} queued ${waiting.length === 1 ? "task" : "tasks"}`] : []),
    ...(done.length ? [`Review and merge what finished (${done.length})`] : []),
  ];
  return { done, stuck, next };
}

export const chiefPlanPrompt = (b: Briefing) => [
  "Plan my day as Chief of Staff. Here is where things stand (from Kerr):",
  b.done.length ? `\nFinished: ${b.done.map((d) => d.title).join("; ")}` : "",
  b.stuck.length ? `\nStuck: ${b.stuck.map((s) => `${s.title} (${s.why})`).join("; ")}` : "",
  "\nTell me in five lines or fewer what to do first and why, and which agent should take each thing.",
].filter(Boolean).join("\n");

// ---------- 15. Chats answer to Code ----------

/** The Chats room's "Do this in Code" and "Add to the queue": detail { question, answer, queue }. */
export const FROM_CHATS_EVENT = "kerr:from-chats";
export const fromChatsPrompt = (question: string, answer: string) =>
  `Build this. The question was:\n${question.trim().slice(0, 2000)}\n\nThe agreed answer (from Kerr's Chats room, several models voted on it):\n${answer.trim().slice(0, 8000)}\n\nRead the repo first, then do it, checking as you go.`;

// ---------- 16. Your own commands ----------

export type Command = { name: string; prompt: string };
const COMMAND_NAME = /^[a-z][a-z0-9-]{1,30}$/;
export const validCommandName = (name: string) => COMMAND_NAME.test(name);
/** "/ship fast" with a saved `ship` command becomes its prompt, with anything after the name added as extra detail. */
export function expandCommand(text: string, commands: readonly Command[]): string | null {
  const m = /^\/([a-z][a-z0-9-]*)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return null;
  const cmd = commands.find((c) => c.name === m[1]);
  if (!cmd) return null;
  return m[2]?.trim() ? `${cmd.prompt}\n\nAlso: ${m[2].trim()}` : cmd.prompt;
}

export const STARTER_COMMANDS: Command[] = [
  { name: "ship", prompt: "Review your changes, run all the project's checks, fix what fails, then write a short summary I can use as the commit message." },
  { name: "fix-tests", prompt: "Run the project's tests, find why the failing ones fail, fix the cause (not the tests unless they are wrong), and run them again." },
  { name: "review", prompt: "Review the uncommitted changes like a strict senior engineer: bugs, edge cases, security, naming. List problems by severity, then fix the serious ones." },
  { name: "explain", prompt: "Explain what this project does and how it is laid out, in plain words, in under 20 lines." },
];

// ---------- 17. Kerr Bench ----------

export type BenchTask = { id: string; title: string; prompt: string; cwd: string; check: string };
export type BenchConfig = { id: string; label: string; profileId: string; model: { instanceId: string; model: string } | null };
export type BenchResult = {
  taskId: string; configId: string; threadId?: string; startedAt: number; endedAt?: number;
  passed: boolean | null; interventions: number; tokens: number; cost: number; note?: string;
  /** The model as it ran (engine, model, context window) and the task as it was, so a later change marks the result stale. */
  fingerprint?: string; fixture?: string;
};
export type BenchRun = { id: string; at: number; label: string; results: BenchResult[] };
export type Bench = { tasks: BenchTask[]; configs: BenchConfig[]; runs: BenchRun[] };
export const emptyBench = (): Bench => ({ tasks: [], configs: [], runs: [] });

/** Times you had to step in after the first message: approvals, answers, and more messages of your own. */
export function interventions(rows: readonly Row[]): number {
  const users = rows.filter((r) => r.kind === "user").length;
  const asks = rows.filter((r) => r.kind === "ask").length;
  return Math.max(0, users - 1) + asks;
}

export type BenchScore = { configId: string; label: string; tasks: number; passed: number; passRate: number; avgMinutes: number | null; interventions: number; tokens: number; cost: number };
export function benchScores(run: BenchRun, configs: readonly BenchConfig[]): BenchScore[] {
  return configs.map((c) => {
    const rs = run.results.filter((r) => r.configId === c.id);
    const finished = rs.filter((r) => r.endedAt);
    const passed = rs.filter((r) => r.passed === true).length;
    const mins = finished.map((r) => (r.endedAt! - r.startedAt) / 60_000);
    return {
      configId: c.id, label: c.label, tasks: rs.length, passed,
      passRate: rs.length ? passed / rs.length : 0,
      avgMinutes: mins.length ? mins.reduce((a, b) => a + b, 0) / mins.length : null,
      interventions: rs.reduce((a, r) => a + r.interventions, 0),
      tokens: rs.reduce((a, r) => a + r.tokens, 0),
      cost: rs.reduce((a, r) => a + r.cost, 0),
    };
  }).filter((s) => s.tasks > 0);
}

/** Crew reviews: the average reviewer rating per writing model, best first. */
export function crewModelScores(jobs: readonly { crew: { id: string; model: string }[]; parts: { writer: string; score?: number; writerModel?: { model: string } }[] }[]): { model: string; average: number; parts: number }[] {
  const by = new Map<string, number[]>();
  for (const job of jobs) for (const part of job.parts) {
    if (part.score === undefined) continue;
    const model = part.writerModel?.model ?? job.crew.find((c) => c.id === part.writer)?.model ?? "unknown";
    by.set(model, [...(by.get(model) ?? []), part.score]);
  }
  return [...by].map(([model, s]) => ({ model, average: s.reduce((a, b) => a + b, 0) / s.length, parts: s.length })).sort((a, b) => b.average - a.average);
}

/** The next task to start in a run: every task for every config, one at a time. */
export function nextBenchPair(bench: Bench, run: BenchRun): { task: BenchTask; config: BenchConfig } | null {
  for (const config of bench.configs) for (const task of bench.tasks) {
    if (!run.results.some((r) => r.taskId === task.id && r.configId === config.id)) return { task, config };
  }
  return null;
}
