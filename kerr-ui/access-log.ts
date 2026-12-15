// What an agent did with its access in one session, in plain words: files it edited or created, commands it ran, pages
// it fetched, and times it worked your computer's apps. Built from the session's own tool calls. Engines name their
// tools differently ("bash" with the command in the summary; Kiro's run_command_call with the command as the title;
// "Fetch URL"; "@computer/click"), so both the call id and the title are read.
import type { Row } from "./client";

export type AccessKind = "edit" | "command" | "web" | "computer";
/** Calls of one kind: `attempted` always equals succeeded + denied + failed + unfinished. */
export type Outcomes = { attempted: number; succeeded: number; denied: number; failed: number; unfinished: number };
export type Access = { edited: string[]; commands: string[]; web: string[]; computer: number; failed: number; outcomes: Record<AccessKind, Outcomes> };

const none = (): Outcomes => ({ attempted: 0, succeeded: 0, denied: 0, failed: 0, unfinished: 0 });

const EDIT = /^(edit|multi_?edit|apply|patch|str_replace|write|create|replace)\b|(edit|write)_file/i;
const COMMAND_TOOL = /^(bash|shell|run|exec|command|terminal|powershell|cmd)\b/i;
const COMMAND_ID = /^(run_command|bash|shell|exec|terminal)/i;
const SHELL_TEXT = /^(pnpm|npm|npx|yarn|git|node|python3?|pip|cargo|go|dotnet|cd|ls|dir|cat|rm|mv|cp|mkdir|curl|wget|[A-Z][a-z]+-[A-Z][A-Za-z]+|\$|if \(|&|\.\\|\.\/)/;
const WEB = /^(web|fetch|browse|http)|^@browser\//i;
const COMPUTER = /^@computer\//i;

const fileOf = (summary: string) => summary.trim().split(/\s+/)[0]?.replace(/^["'`]|["'`:,]$/g, "") ?? "";

export function sessionAccess(rows: readonly Row[]): Access {
  const edited = new Set<string>();
  const commands: string[] = [];
  const web: string[] = [];
  let computer = 0;
  let failed = 0;
  const outcomes: Record<AccessKind, Outcomes> = { edit: none(), command: none(), web: none(), computer: none() };
  for (const row of rows) {
    if (row.kind !== "tool") continue;
    const { id, summary, ok, done, denied } = row.tool;
    const title = row.tool.title.trim();
    if (ok === false && !denied) failed++;
    let kind: AccessKind | null = null;
    if (COMPUTER.test(title)) { computer++; kind = "computer"; }
    else if (WEB.test(title)) { web.push(summary.trim() || title); kind = "web"; }
    else if (COMMAND_ID.test(id) || COMMAND_TOOL.test(title) || SHELL_TEXT.test(title)) { commands.push(COMMAND_TOOL.test(title) ? summary.trim() || title : title); kind = "command"; }
    else if (EDIT.test(title)) { const f = fileOf(summary); if (f) edited.add(f); kind = "edit"; }
    if (!kind) continue;
    const o = outcomes[kind];
    o.attempted++;
    if (denied) o.denied++;
    else if (ok === false) o.failed++;
    else if (!done) o.unfinished++;
    else o.succeeded++;
  }
  return { edited: [...edited], commands, web, computer, failed, outcomes };
}

/** "3 tried · 2 ran · 1 denied", for one kind or all of them; null when nothing of that kind was tried. */
export function outcomeLine(a: Access, kind?: AccessKind | null): string | null {
  const kinds: AccessKind[] = kind ? [kind] : ["edit", "command", "web", "computer"];
  const t = kinds.reduce((sum, k) => { const o = a.outcomes[k]; return { attempted: sum.attempted + o.attempted, succeeded: sum.succeeded + o.succeeded, denied: sum.denied + o.denied, failed: sum.failed + o.failed, unfinished: sum.unfinished + o.unfinished }; }, none());
  if (!t.attempted) return null;
  return [`${t.attempted} tried`, `${t.succeeded} ran`, t.denied ? `${t.denied} denied` : "", t.failed ? `${t.failed} failed` : "", t.unfinished ? `${t.unfinished} unfinished` : ""].filter(Boolean).join(" \u00b7 ");
}

export function hasAccess(a: Access, kind?: AccessKind | null): boolean {
  return kind ? a.outcomes[kind].attempted > 0 : Object.values(a.outcomes).some(o => o.attempted > 0);
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Claude edited 4 files and ran 2 commands in m785", or "Claude didn't touch any files or run anything". */
export function accessLine(agent: string, folder: string | null, a: Access, kind?: AccessKind | null): string {
  const includes = (k: AccessKind) => !kind || kind === k;
  const edits = a.outcomes.edit;
  const commands = a.outcomes.command;
  const web = a.outcomes.web;
  const computer = a.outcomes.computer;
  const parts = [
    includes("edit") && edits.attempted ? edits.succeeded === edits.attempted && a.edited.length
      ? `edited ${count(a.edited.length, "file", "files")}` : `attempted ${count(edits.attempted, "edit", "edits")}` : "",
    includes("command") && commands.attempted
      ? `${commands.succeeded === commands.attempted ? "ran" : "tried"} ${count(commands.attempted, "command", "commands")}` : "",
    includes("web") && web.attempted
      ? `${web.succeeded === web.attempted ? "read" : "tried to read"} ${count(web.attempted, "web page", "web pages")}` : "",
    includes("computer") && computer.attempted
      ? computer.succeeded === computer.attempted ? `worked your computer's apps ${count(computer.attempted, "time", "times")}`
        : `attempted ${count(computer.attempted, "action", "actions")} in your apps` : "",
  ].filter(Boolean);
  if (!parts.length) return `${agent} didn't touch any files or run anything`;
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]!;
  return `${agent} ${list}${folder ? ` in ${folder}` : ""}`;
}

type EventEntry = { kind: string; at?: string | number; data?: { type?: string; itemType?: string; itemId?: string; title?: string; summary?: string; ok?: boolean; status?: string; error?: unknown } };

/** A session's tool calls from its event log (a reopened transcript keeps only its messages, not its tool calls). */
export function toolRowsFromEvents(entries: readonly EventEntry[]): Row[] {
  const failed = new Set<string>();
  const denied = new Set<string>();
  const finished = new Set<string>();
  for (const e of entries) {
    const d = e.data;
    if (e.kind !== "runtime" || d?.type !== "item.completed" || !d.itemId) continue;
    finished.add(d.itemId);
    if (d.status === "denied" || d.status === "declined" || d.status === "rejected" || /\b(denied|declined|not approved)\b/i.test(String(d.error ?? ""))) denied.add(d.itemId);
    else if (d.ok === false || d.status === "failed" || d.error) failed.add(d.itemId);
  }
  const rows: Row[] = [];
  for (const e of entries) {
    const d = e.data;
    if (e.kind !== "runtime" || d?.type !== "item.started" || d.itemType !== "tool" || !d.itemId) continue;
    rows.push({ kind: "tool", id: d.itemId, at: 0, tool: { id: d.itemId, title: d.title ?? "Tool", summary: d.summary ?? "", input: "", done: finished.has(d.itemId), ok: !failed.has(d.itemId) && !denied.has(d.itemId), ...(denied.has(d.itemId) ? { denied: true } : {}) } });
  }
  return rows;
}

/** One session's access, read from the server's event log for that thread. */
export async function loadSessionAccess(threadId: string, fetcher: typeof fetch = fetch): Promise<Access> {
  const response = await fetcher(`/api/threads/${encodeURIComponent(threadId)}/events?limit=2000`);
  if (!response.ok) throw new Error(`events ${response.status}`);
  const body = (await response.json()) as { entries?: EventEntry[] };
  return sessionAccess(toolRowsFromEvents(body.entries ?? []));
}
