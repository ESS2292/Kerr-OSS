// Round four of ease-of-use rules, pure: what a finished turn did (tests, changes), how long a run has gone and has left,
// what a command will do, the "while you were away" digest, friendly model names, project rule presets, your own
// starters and what each project remembers.
import type { Row, Session, Todo } from "./client";
import type { Finished } from "./UxPanels";
import type { Starter } from "./ux";

// ---------- A finished turn ----------

const TEST_CMD = /\b(test|tests|vitest|jest|pytest|mocha|cargo test|go test|npm t\b|pnpm t\b|playwright|rspec|phpunit|dotnet test)\b/i;
/** The rows of the latest turn (after your last message). */
export function lastTurn(rows: readonly Row[]): Row[] {
  const i = [...rows].map((r) => r.kind).lastIndexOf("user");
  return rows.slice(i === -1 ? 0 : i + 1);
}
/** Whether the latest turn ran the tests and how they went: the last test command decides. */
export function testsResult(rows: readonly Row[]): "passed" | "failed" | "not-run" {
  const runs = lastTurn(rows).filter((r): r is Extract<Row, { kind: "tool" }> => r.kind === "tool" && r.tool.done && TEST_CMD.test(`${r.tool.summary} ${r.tool.input}`));
  const last = runs.at(-1);
  return !last ? "not-run" : last.tool.ok === false ? "failed" : "passed";
}

// ---------- Time ----------

export const duration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};
/** How long the current run has gone, and a rough time left from its plan: the pace so far times the steps still open. */
export function runTime(rows: readonly Row[], todos: Todo[] | null, now = Date.now()): { elapsed: string; left: string | null } | null {
  const lastUser = [...rows].reverse().find((r) => r.kind === "user");
  if (!lastUser) return null;
  const spent = now - lastUser.at;
  const done = todos?.filter((t) => t.status === "completed").length ?? 0;
  const total = todos?.length ?? 0;
  const left = total && done && done < total ? `about ${duration((spent / done) * (total - done))} left` : null;
  return { elapsed: `${duration(spent)} in`, left };
}

// ---------- What will this command do? ----------

type Explained = { says: string; risk: "low" | "medium" | "high" };
const RULES: [RegExp, Explained][] = [
  [/\brm\s+(-\w*r\w*f|-\w*f\w*r)\b|\bRemove-Item\b.*-Recurse/i, { says: "Deletes files and folders for good, including everything inside them.", risk: "high" }],
  [/\bgit\s+push\b.*(--force|-f\b)/i, { says: "Overwrites the branch on the remote with this copy. Others' commits there can be lost.", risk: "high" }],
  [/\bgit\s+reset\s+--hard\b/i, { says: "Throws away uncommitted changes and moves the branch back. Not undoable for uncommitted work.", risk: "high" }],
  [/\bgit\s+push\b/i, { says: "Sends these commits to the shared remote, where others can see them.", risk: "medium" }],
  [/\bgit\s+(clean|checkout\s+--|restore)\b/i, { says: "Discards local changes or untracked files.", risk: "high" }],
  [/\b(curl|wget|iwr|irm)\b.*\|\s*(sh|bash|iex|powershell)/i, { says: "Downloads a script from the internet and runs it straight away.", risk: "high" }],
  [/\bsudo\b|\brunas\b/i, { says: "Runs with administrator rights, which can change anything on the computer.", risk: "high" }],
  [/\b(npm|pnpm|yarn|bun)\s+(publish)\b/i, { says: "Publishes this package to the public registry.", risk: "high" }],
  [/\b(npm|pnpm|yarn|bun)\s+(i|install|add)\b|\bpip\s+install\b|\bcargo\s+add\b/i, { says: "Downloads and installs packages into the project.", risk: "medium" }],
  [/\b(deploy|vercel|netlify|fly\s+deploy|kubectl\s+apply|terraform\s+apply)\b/i, { says: "Deploys or changes live infrastructure.", risk: "high" }],
  [/\b(drop\s+table|truncate|delete\s+from)\b/i, { says: "Deletes data from a database.", risk: "high" }],
  [TEST_CMD, { says: "Runs the project's tests. Reads code, changes nothing.", risk: "low" }],
  [/\b(npm|pnpm|yarn)\s+run\s+(build|lint|typecheck)|\btsc\b|\beslint\b|\boxlint\b/i, { says: "Builds or checks the code. Changes only build output.", risk: "low" }],
  [/\bgit\s+(status|diff|log|show|branch)\b|\b(ls|dir|cat|type|Get-ChildItem|Get-Content|grep|rg|find)\b/i, { says: "Only reads: lists or shows files and history.", risk: "low" }],
  [/\bgit\s+(commit|add)\b/i, { says: "Records changes in this branch's history (local only until pushed).", risk: "low" }],
];
/** A plain-English reading of what an approval will do, and how risky it is. */
export function explainAsk(tool: string, summary: string): Explained {
  const text = `${tool} ${summary}`;
  for (const [re, out] of RULES) if (re.test(text)) return out;
  if (/^(edit|write|multiedit|patch|apply)/i.test(tool.trim())) return { says: "Changes the file shown. You can review or reject it in Changes afterwards.", risk: "low" };
  if (/^(web|fetch|http)/i.test(tool.trim())) return { says: "Reads a web page. Nothing on the computer changes.", risk: "low" };
  return { says: "Kerr doesn't recognise this one. Read the command above before allowing it.", risk: "medium" };
}

// ---------- While you were away ----------

export type Away = { since: number; finished: { threadId: string; title: string; ok: boolean }[]; needsYou: { threadId: string; title: string }[] };
/** What happened since `since`: finished and failed runs, and what waits on you now. Null when nothing did. */
export function awayDigest(since: number, sessions: readonly Session[], finished: readonly Finished[]): Away | null {
  const latest = new Map<string, Finished>();
  for (const f of finished) if (f.at > since) latest.set(f.threadId, f);
  const fin = [...latest.values()].map((f) => ({ threadId: f.threadId, ok: f.ok, title: sessions.find((s) => s.threadId === f.threadId)?.title ?? "A session" }));
  const needsYou = sessions.filter((s) => s.state === "needs-you").map((s) => ({ threadId: s.threadId, title: s.title }));
  return fin.length || needsYou.length ? { since, finished: fin, needsYou } : null;
}

// ---------- Friendly model names ----------

export type ModelInfo = { label: string; access: "local" | "subscription" | "pay-per-use" | null };
type Instance = { instanceId: string; driverKind?: string; serverKind?: string; access?: string; models?: { options?: { id: string; label?: string }[] } };
/** A model's readable name and how it is paid for, from the engine list; falls back to a tidied id. */
export function modelInfo(instances: readonly Instance[], instanceId: string | null | undefined, model: string): ModelInfo {
  const id = model.includes("::") ? model.split("::").slice(1).join("::") : model;
  const engine = instanceId ?? (model.includes("::") ? model.split("::")[0] : undefined);
  const inst = instances.find((i) => i.instanceId === engine) ?? instances.find((i) => i.models?.options?.some((o) => o.id === id));
  const label = inst?.models?.options?.find((o) => o.id === id)?.label ?? tidy(id);
  const local = inst?.serverKind === "ollama" || inst?.serverKind === "lmstudio"
    || /ollama|lmstudio|llama\.?cpp|local/i.test(`${engine ?? ""} ${inst?.driverKind ?? ""}`);
  const access = local ? "local" : inst?.access === "subscription" ? "subscription" : inst?.access === "api" ? "pay-per-use" : inst?.access ? "pay-per-use" : null;
  return { label, access };
}
const tidy = (id: string) => id.replace(/^[\w-]+\//, "").replace(/[-_:]+/g, " ").replace(/\b(\w)/g, (c) => c.toUpperCase()).replace(/\s+/g, " ").trim();
export const accessLabel = (a: ModelInfo["access"]) => (a === "local" ? "Local" : a === "subscription" ? "Subscription" : a === "pay-per-use" ? "API key" : "");

// ---------- Project rules wizard ----------

export const RULE_PRESETS: { id: string; label: string; text: string }[] = [
  { id: "tests", label: "Run the tests before saying it's done", text: "Run the project's tests before you say a task is done, and fix what fails." },
  { id: "main", label: "Never push to main", text: "Never push to the main or master branch. Work on your branch and let me merge." },
  { id: "packages", label: "Ask before adding packages", text: "Ask me before adding or upgrading any dependency." },
  { id: "secrets", label: "Don't touch secrets", text: "Never read, print or change .env files, keys or credentials." },
  { id: "small", label: "Keep changes small", text: "Keep each change small and focused on the task; no drive-by refactors." },
  { id: "style", label: "Follow the existing style", text: "Match the code style, naming and patterns already used in this repo." },
  { id: "explain", label: "Explain what changed at the end", text: "End every task with a short summary of what changed and why." },
];
const RULES_HEAD = "## Kerr house rules";
/** Adds (or replaces) the house-rules section in a rules file. */
export function withHouseRules(text: string, picked: string[]): string {
  const body = RULE_PRESETS.filter((r) => picked.includes(r.id)).map((r) => `- ${r.text}`).join("\n");
  const start = text.indexOf(RULES_HEAD);
  const before = start === -1 ? text.trimEnd() : text.slice(0, start).trimEnd();
  let after = "";
  if (start !== -1) { const next = text.indexOf("\n## ", start + RULES_HEAD.length); after = next === -1 ? "" : text.slice(next); }
  const section = body ? `${RULES_HEAD}\n\n${body}\n` : "";
  return [before, section, after.trim()].filter(Boolean).join("\n\n").trimEnd() + "\n";
}
export function pickedHouseRules(text: string): string[] {
  const start = text.indexOf(RULES_HEAD);
  if (start === -1) return [];
  const section = text.slice(start);
  return RULE_PRESETS.filter((r) => section.includes(r.text)).map((r) => r.id);
}

// ---------- Your own starters ----------

const MINE = "kerr.myStarters";
const PREFS = "kerr.projectPrefs";
let startersCache: Starter[] | null = null;
let prefsCache: Record<string, ProjectPrefs> | null = null;
let uxStorageBound = false;

function bindUxStorage(): void {
  if (uxStorageBound || typeof window === "undefined") return;
  uxStorageBound = true;
  window.addEventListener("storage", (e) => {
    if (e.key === null || e.key === MINE) startersCache = null;
    if (e.key === null || e.key === PREFS) prefsCache = null;
  });
}

export function myStarters(): Starter[] {
  bindUxStorage();
  if (startersCache) return startersCache;
  try {
    const raw = JSON.parse(localStorage.getItem(MINE) ?? "[]") as unknown;
    startersCache = Array.isArray(raw) ? (raw as Starter[]) : [];
  } catch { startersCache = []; }
  return startersCache;
}
export function saveStarter(label: string, prompt: string): Starter[] {
  const s: Starter = { id: `mine-${Date.now().toString(36)}`, label: label.trim().slice(0, 40), title: label.trim().slice(0, 60), blurb: prompt.trim().slice(0, 70), prompt: prompt.trim() };
  const next = [...myStarters(), s].slice(-20);
  startersCache = next;
  try { localStorage.setItem(MINE, JSON.stringify(next)); } catch { /* this session only */ }
  return next;
}
export function removeStarter(id: string): Starter[] {
  const next = myStarters().filter((s) => s.id !== id);
  startersCache = next;
  try { localStorage.setItem(MINE, JSON.stringify(next)); } catch { /* this session only */ }
  return next;
}

// ---------- What each project remembers ----------

export type ProjectPrefs = { model?: { instanceId: string; model: string }; viewMode?: "verbose" | "normal" | "summary"; panel?: boolean };
/** A project's key: its main folder, so every worktree copy of a repo shares one memory. */
export const projectKey = (cwd: string) => cwd.replace(/[\\/](\.kerr-worktrees|worktrees)[\\/].*$/i, "").replace(/[\\/]+$/, "").toLowerCase();
function readAllPrefs(): Record<string, ProjectPrefs> {
  bindUxStorage();
  if (prefsCache) return prefsCache;
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS) ?? "{}") as unknown;
    prefsCache = raw && typeof raw === "object" ? (raw as Record<string, ProjectPrefs>) : {};
  } catch { prefsCache = {}; }
  return prefsCache;
}
export function projectPrefs(cwd: string | null): ProjectPrefs {
  if (!cwd) return {};
  return readAllPrefs()[projectKey(cwd)] ?? {};
}
export function rememberProject(cwd: string | null, patch: ProjectPrefs): void {
  if (!cwd) return;
  const all = { ...readAllPrefs() };
  const k = projectKey(cwd);
  all[k] = { ...all[k], ...patch };
  prefsCache = all;
  try { localStorage.setItem(PREFS, JSON.stringify(all)); } catch { /* this session only */ }
}
/** Clears RAM caches for tests or external storage resets. */
export function resetUxStorageCache(): void {
  startersCache = null;
  prefsCache = null;
}
