// Small pure readings that make Kerr feel alive: what an agent is doing right now, the latest step a working session
// took, which failed steps were later recovered, which approvals are risky enough to need a hold, and where the
// transcript's notable moments are.
import type { Row, Session } from "./client";
import type { Item } from "./transcript-view";

export type LiveMood = "idle" | "thinking" | "writing" | "needs-you";

/** An agent's mood from its sessions: needs-you wins, then writing (a reply is streaming), then thinking (working). */
export function agentMood(id: string, sessions: readonly Session[], streaming: ReadonlySet<string>): LiveMood {
  const mine = sessions.filter((s) => s.profileId === id);
  if (mine.some((s) => s.state === "needs-you")) return "needs-you";
  const running = mine.filter((s) => s.state === "running");
  if (running.some((s) => streaming.has(s.threadId))) return "writing";
  return running.length ? "thinking" : "idle";
}

/** The threads whose reply is streaming now, as one stable string, so a subscriber re-renders only when the set changes. */
export function streamingKey(live: Record<string, string>): string {
  return Object.keys(live).filter((k) => live[k]).sort().join("\n");
}

/** What a working session is doing, for the title bar strip: its latest step if its rows are loaded, else its task. */
export function latestStep(session: Session, rows: readonly Row[] | undefined, streaming: boolean): string {
  if (streaming) return "Writing a reply";
  const last = rows ? [...rows].reverse().find((r) => r.kind === "tool" || r.kind === "agent" || r.kind === "user") : undefined;
  if (last?.kind === "tool") return [last.tool.title, last.tool.summary].filter(Boolean).join(" ").slice(0, 90);
  return `Working on ${session.title}`.slice(0, 90);
}

/** Failed tool calls that a later call of the same tool got through: shown green rather than red. */
export function recoveredFailures(rows: readonly Row[]): Set<string> {
  const out = new Set<string>();
  rows.forEach((row, index) => {
    if (row.kind !== "tool" || !row.tool.done || row.tool.ok !== false) return;
    const verb = row.tool.title.trim().split(/\s+/)[0];
    if (rows.slice(index + 1).some((r) => r.kind === "tool" && r.tool.done && r.tool.ok !== false && r.tool.title.trim().split(/\s+/)[0] === verb)) out.add(row.id);
  });
  return out;
}

const RISKY = /\b(rm|rmdir|del|delete|remove|unlink|drop|truncate|wipe|format|shred)\b|git\s+(push|reset\s+--hard|clean|checkout\s+--|branch\s+-D|rebase)|--force\b|\bforce[- ]push|\bdeploy|\bpublish|\bnpm\s+publish|\bchmod\s+-R|\bsudo\b|>\s*\/dev\/|\bshutdown|\bkill\b/i;

/** An approval that can destroy or publish something: Allow needs a press-and-hold, so it cannot be clicked by accident. */
export function isRiskyAsk(tool: string, summary: string): boolean {
  return RISKY.test(`${tool} ${summary}`);
}

export type MarkKind = "fail" | "ask" | "edit" | "you";
/** Notable moments in a transcript, by item index: your messages, edits, failures and questions for you. */
export function transcriptMarks(items: readonly Item[]): { index: number; kind: MarkKind }[] {
  const marks: { index: number; kind: MarkKind }[] = [];
  const isEdit = (title: string) => /^(edit|write|multiedit|patch|apply|create)/i.test(title.trim());
  items.forEach((item, index) => {
    if (item.kind === "tools") {
      if (item.failed) marks.push({ index, kind: "fail" });
      else if (item.tools.some((t) => isEdit(t.tool.title))) marks.push({ index, kind: "edit" });
      return;
    }
    const row = item.row;
    if (row.kind === "ask" && !row.resolved) marks.push({ index, kind: "ask" });
    else if (row.kind === "tool" && row.tool.done && row.tool.ok === false) marks.push({ index, kind: "fail" });
    else if (row.kind === "tool" && isEdit(row.tool.title)) marks.push({ index, kind: "edit" });
    else if (row.kind === "user") marks.push({ index, kind: "you" });
  });
  return marks;
}

/** When a transcript item happened. */
export const itemAt = (item: Item): number => (item.kind === "tools" ? item.tools[0]!.at : item.row.at);

/** The first item at or after a moment (a checkpoint), or the last item. */
export function itemIndexAt(items: readonly Item[], at: number): number {
  const i = items.findIndex((item) => itemAt(item) >= at);
  return i === -1 ? items.length - 1 : i;
}
