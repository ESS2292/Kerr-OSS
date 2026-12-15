// Ease-of-use rules, pure: where a plain request should go, what a step means in plain words, how a session is doing in
// one line, which fix fits an error, starter jobs, and the cost of a turn. The screens call these.
import type { Profile, Row, Session, Todo } from "./client";

// ---------- "Just ask": routing a request ----------

export type Route =
  | { to: "code"; cwd: string | null; profileId: string | null; why: string; inPlace?: boolean; specMode?: boolean }
  | { to: "chats"; why: string; rehearsalKey?: string }
  | { to: "agent"; profileId: string; why: string; specMode?: boolean };

const CODE = /\b(code|bug|fix|refactor|test|tests|build|compile|repo|function|component|endpoint|api|deploy|lint|type ?error|stack trace|commit|branch|merge|pr\b|pull request|css|html|typescript|javascript|python|rust|script|feature|implement)\b|\.(ts|tsx|js|py|rs|go|css|json|md)\b/i;
const ROOM = /\b(compare|which is better|what do (the )?models think|ask (every|all)|second opinion|debate|pros and cons|vote|consensus|fact[- ]check|which (model|answer))\b/i;

/** Where a plain request goes: an agent you name (@Name or "ask Name"), the Chats room for opinions and comparisons,
 * Code for software work, else your Chief of Staff (or first agent). `lastCode` is the project and agent last used in Code. */
export function routeAsk(text: string, profiles: readonly Profile[], chief: string | null, lastCode: { cwd: string | null; profileId: string | null }): Route {
  const t = text.trim();
  const lower = t.toLowerCase();
  const named = profiles
    .filter((p) => p.name.trim().length > 1)
    .sort((a, b) => b.name.length - a.name.length)
    .find((p) => lower.includes(`@${p.name.toLowerCase()}`) || new RegExp(`^(ask|tell|have)\\s+${p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(t));
  if (named) return { to: "agent", profileId: named.id, why: `You named ${named.name}` };
  if (ROOM.test(t)) return { to: "chats", why: "Sounds like a question for several models" };
  if (CODE.test(t)) return { to: "code", cwd: lastCode.cwd, profileId: lastCode.profileId, why: lastCode.cwd ? `Code work, in ${folderName(lastCode.cwd)}` : "Code work" };
  const fallback = profiles.find((p) => p.id === chief) ?? profiles[0];
  if (fallback) return { to: "agent", profileId: fallback.id, why: fallback.id === chief ? `Your Chief of Staff, ${fallback.name}, routes it` : `Goes to ${fallback.name}` };
  return { to: "chats", why: "No agents yet, so the room answers" };
}

/** An agent's private folder sits in Kerr's data folder under an id; people read it as the agent's own folder. */
// Any depth: an agent's folder is workspaces/<agent>, a task's is task-workspaces/<agent>/<session>.
const AGENT_FOLDER = /[\\/]\.(?:kerr|openmausbot)[\\/](?:task-)?workspaces[\\/]/i;
export const isAgentFolder = (path: string) => AGENT_FOLDER.test(path);
export const folderName = (path: string) => AGENT_FOLDER.test(path) ? "Agent's own folder" : path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

/** A short session title from a request: its first sentence, trimmed to a few words. */
export function titleFrom(text: string): string {
  const first = text.trim().split(/(?<=[.!?])\s|\n/)[0] ?? "";
  const words = first.replace(/^@\S+\s*/, "").split(/\s+/).filter(Boolean);
  const short = words.slice(0, 8).join(" ");
  return (words.length > 8 ? `${short}…` : short).replace(/[.!?]$/, "") || "New session";
}

// ---------- Plain-English status ----------

const VERBS: [RegExp, string][] = [
  [/^(edit|multiedit|apply|patch|str_replace)/i, "Editing"],
  [/^(write|create)/i, "Writing"],
  [/^(read|view|cat|open)/i, "Reading"],
  [/^(grep|glob|search|find|ls|list)/i, "Searching"],
  [/^(bash|shell|run|exec|command|terminal|powershell)/i, "Running"],
  [/^(web|fetch|browse|http)/i, "Reading the web:"],
  [/^(todo|plan)/i, "Planning"],
  [/^(task|agent|delegate)/i, "Handing off"],
];

/** A tool call in plain words: "Editing App.tsx", "Running pnpm test", "Searching for useKerr". */
export function plainStep(tool: { title: string; summary: string }): string {
  const verb = VERBS.find(([re]) => re.test(tool.title.trim()))?.[1];
  const what = tool.summary.trim().replace(/^.*[\\/]/, (m) => (/\s/.test(m) ? m : "")).slice(0, 70);
  if (!verb) return [tool.title, tool.summary].filter(Boolean).join(" ").slice(0, 90);
  if (verb === "Searching") return what ? `Searching for ${what}` : "Searching";
  return what ? `${verb} ${what}` : verb.replace(/:$/, "");
}

/** One line on how a session is doing: its plan's progress and its latest step, or its state. */
export function plainStatus(session: Session, rows: readonly Row[] | undefined, todos: Todo[] | null, streaming: boolean): string {
  const progress = todos?.length ? `${todos.filter((t) => t.status === "completed").length} of ${todos.length} steps done` : null;
  if (session.state === "needs-you") return ["Waiting on you", progress].filter(Boolean).join(" · ");
  if (session.state === "failed") return "Stopped with an error";
  if (session.state !== "running") return progress && !todos?.every((t) => t.status === "completed") ? `Paused · ${progress}` : "Idle";
  if (streaming) return ["Writing a reply", progress].filter(Boolean).join(" · ");
  const last = rows ? [...rows].reverse().find((r) => r.kind === "tool") : undefined;
  const now = last?.kind === "tool" ? plainStep(last.tool) : `Working on ${session.title}`;
  return [now, progress].filter(Boolean).join(" · ");
}

// ---------- Errors with a fix ----------

export type Fix = { label: string; kind: "settings" | "model" | "retry" | "engines" };
/** The one-click fix that fits an error message, if any. */
export function fixFor(message: string | null | undefined): Fix | null {
  if (!message) return null;
  if (/sign(ed)? ?(in|out)|log ?in|not authenticated|unauthori[sz]ed|\b401\b|expired token|credentials|re-?authenticate/i.test(message)) return { label: "Reconnect", kind: "settings" };
  if (/quota|rate limit|usage limit|out of (credits|tokens)|\b429\b|too many requests|limit reached/i.test(message)) return { label: "Switch model", kind: "model" };
  if (/not installed|command not found|ENOENT|cannot find .*(cli|executable)|no engine/i.test(message)) return { label: "Set up engines", kind: "engines" };
  if (/network|ECONNREFUSED|ECONNRESET|timed? ?out|fetch failed|offline|socket/i.test(message)) return { label: "Try again", kind: "retry" };
  return null;
}

// ---------- Starter jobs ----------

export type Starter = { id: string; label: string; title: string; blurb: string; prompt: string };
export const STARTERS: Starter[] = [
  { id: "tests", label: "Fix the failing tests", title: "Fix the failing tests", blurb: "Runs the tests, fixes the cause, reruns until green.", prompt: "Run the project's tests, find what fails and why, fix the cause (not the test), and run them again until they pass. Tell me what was wrong." },
  { id: "review", label: "Review my changes", title: "Review my changes", blurb: "A senior-engineer review of what you changed.", prompt: "Review the uncommitted changes in this repo like a senior engineer: bugs, edge cases, naming, missing tests. List findings by severity with file and line, and suggest fixes. Don't change files." },
  { id: "explain", label: "Explain this codebase", title: "Explain this codebase", blurb: "A one-page tour of the repo and where to start.", prompt: "Explore this repo and explain it to me: what it does, how it's structured, the main flows, and where to start reading. Keep it to one page." },
  { id: "bug", label: "Track down a bug", title: "Track down a bug", blurb: "Reproduce, find the root cause, fix, add a test.", prompt: "Here's the bug I'm seeing: \n\nReproduce it, find the root cause, fix it, and add a test that would have caught it." },
  { id: "feature", label: "Build a feature", title: "Build a feature", blurb: "Plan it, build it in small steps, with tests.", prompt: "Build this feature: \n\nPlan it first, then implement it in small steps with tests, and summarize what changed." },
  { id: "tidy", label: "Clean up and refactor", title: "Clean up and refactor", blurb: "Tidies the messiest part without changing behaviour.", prompt: "Find the messiest part of this codebase and refactor it for clarity without changing behaviour. Keep the tests passing and explain each change." },
];

// ---------- Cost of a turn ----------

/** What a turn costs on average in this session so far, or null when nothing is billed per token. */
export function costPerTurn(usage: { cost: number; turns: unknown[]; unpriced: number } | null): number | null {
  if (!usage || !usage.turns.length || usage.cost <= 0) return null;
  return usage.cost / usage.turns.length;
}
export const money = (v: number) => (v < 0.01 ? "under 1¢" : v < 1 ? `${Math.round(v * 100)}¢` : `$${v.toFixed(2)}`);
