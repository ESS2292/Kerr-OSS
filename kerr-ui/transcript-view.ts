// Transcript view modes, styled after the Claude Code desktop app: Verbose shows every tool call open, Normal folds
// runs of tool calls into one row, Summary keeps what was asked, what needs you, and each turn's final answer.
import type { Row } from "./client";

export { workedFor } from "./thinking";

export type ViewMode = "verbose" | "normal" | "summary";
export const VIEW_MODES: { id: ViewMode; label: string }[] = [
  { id: "summary", label: "Thinking" },
  { id: "normal", label: "Normal" },
  { id: "verbose", label: "Verbose" },
];

export function viewModeOrDefault(value: string | null): ViewMode {
  return value === "verbose" || value === "normal" || value === "summary" ? value : "summary";
}

/** Summary mode needs its own quiet row until a tool group or final answer appears. */
export function needsThinkingRow(mode: ViewMode, running: boolean, last: Item | undefined): boolean {
  if (mode !== "summary" || !running) return false;
  return !last || (last.kind === "row" && last.row.kind === "user");
}

type ToolRow = Extract<Row, { kind: "tool" }>;
export type Item =
  | { kind: "row"; row: Row; open?: boolean }
  | { kind: "tools"; id: string; tools: ToolRow[]; failed: number; running: number; seconds: number };

/** A run of tool calls, timed from its first call to the row that follows it (or its last call when nothing does). */
const group = (tools: ToolRow[], endAt?: number): Item => ({
  kind: "tools",
  id: `tools-${tools[0]!.id}`,
  tools,
  failed: tools.filter((t) => t.tool.done && t.tool.ok === false).length,
  running: tools.filter((t) => !t.tool.done).length,
  seconds: Math.max(0, Math.round(((endAt ?? tools.at(-1)!.at) - tools[0]!.at) / 1000)),
});

/** Turns end at a "turn" row; the last one may still be running. */
function turns(rows: Row[]): Row[][] {
  const out: Row[][] = [[]];
  for (const row of rows) {
    out[out.length - 1]!.push(row);
    if (row.kind === "turn") out.push([]);
  }
  return out.filter((t) => t.length);
}

export function shapeTranscript(rows: Row[], mode: ViewMode): Item[] {
  if (mode === "verbose") return rows.map((row) => ({ kind: "row", row, open: row.kind === "tool" }));
  const items: Item[] = [];
  if (mode === "normal") {
    let run: ToolRow[] = [];
    const flush = (endAt?: number) => {
      if (run.length === 1) items.push({ kind: "row", row: run[0]! });
      else if (run.length > 1) items.push(group(run, endAt));
      run = [];
    };
    for (const row of rows) {
      if (row.kind === "tool") run.push(row);
      else { flush(row.at); items.push({ kind: "row", row }); }
    }
    flush();
    return items;
  }
  for (const turn of turns(rows)) {
    const tools = turn.filter((r): r is ToolRow => r.kind === "tool");
    const lastAgent = [...turn].reverse().find((r) => r.kind === "agent");
    for (const row of turn) {
      if (row.kind === "user" || (row.kind === "ask" && !row.resolved) || row === lastAgent) items.push({ kind: "row", row });
    }
    if (tools.length) {
      const at = lastAgent ? items.findIndex((i) => i.kind === "row" && i.row === lastAgent) : items.length;
      items.splice(at === -1 ? items.length : at, 0, group(tools, lastAgent?.at));
    }
  }
  return items;
}

/** "Read 3 · Edited 2 · Ran 1": a run of tool calls counted by title's first word, in first-seen order. */
export function toolsLabel(tools: ToolRow[]): string {
  const counts = new Map<string, number>();
  for (const t of tools) {
    const verb = (t.tool.title.trim().split(/\s+/)[0] || "Tool").replace(/[^\w-]/g, "") || "Tool";
    counts.set(verb, (counts.get(verb) ?? 0) + 1);
  }
  return [...counts].map(([verb, n]) => (n > 1 ? `${verb} ${n}` : verb)).join(" · ");
}
