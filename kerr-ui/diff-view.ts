// Pure shaping for the Code tab's diff review (styled after the Claude Code desktop and Codex apps): the +N -M counter,
// line numbers, the split view's paired rows, and the message that sends line comments back to the agent.
export interface Hunk { id: string; header: string; lines: string[] }
export interface FileChange { path: string; status: "added" | "deleted" | "modified"; binary: boolean; hunks: Hunk[] }

export type LineKind = "add" | "del" | "ctx";
export interface NumberedLine { kind: LineKind; text: string; oldNo: number | null; newNo: number | null }
export interface SplitRow { left: NumberedLine | null; right: NumberedLine | null }
export interface LineComment { path: string; line: number; side: "new" | "old"; quote: string; text: string }

export function diffStats(files: FileChange[]): { added: number; removed: number; files: number } {
  let added = 0;
  let removed = 0;
  for (const file of files) {
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.startsWith("+")) added++;
        else if (line.startsWith("-")) removed++;
      }
    }
  }
  return { added, removed, files: files.length };
}

const HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const numberedCache = new WeakMap<Hunk, NumberedLine[]>();
const splitCache = new WeakMap<Hunk, SplitRow[]>();

/** Each line with its old and new line number, read from the hunk header. "\ No newline" markers are dropped. */
export function numberLines(hunk: Hunk): NumberedLine[] {
  const hit = numberedCache.get(hunk);
  if (hit) return hit;
  const m = HEADER.exec(hunk.header);
  let oldNo = m ? Number(m[1]) : 1;
  let newNo = m ? Number(m[2]) : 1;
  const out: NumberedLine[] = [];
  for (const raw of hunk.lines) {
    if (raw.startsWith("\\")) continue;
    const text = raw.slice(1);
    if (raw.startsWith("+")) out.push({ kind: "add", text, oldNo: null, newNo: newNo++ });
    else if (raw.startsWith("-")) out.push({ kind: "del", text, oldNo: oldNo++, newNo: null });
    else out.push({ kind: "ctx", text, oldNo: oldNo++, newNo: newNo++ });
  }
  numberedCache.set(hunk, out);
  return out;
}

/** Side by side: context on both sides; a run of removals pairs row by row with the additions that follow it. */
export function splitRows(hunk: Hunk): SplitRow[] {
  const hit = splitCache.get(hunk);
  if (hit) return hit;
  const lines = numberLines(hunk);
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.kind === "ctx") {
      rows.push({ left: line, right: line });
      i++;
      continue;
    }
    const dels: NumberedLine[] = [];
    const adds: NumberedLine[] = [];
    while (i < lines.length && lines[i]!.kind === "del") dels.push(lines[i++]!);
    while (i < lines.length && lines[i]!.kind === "add") adds.push(lines[i++]!);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) rows.push({ left: dels[k] ?? null, right: adds[k] ?? null });
  }
  splitCache.set(hunk, rows);
  return rows;
}

/** The message the agent gets when the person sends their line comments, grouped by file in the order given. */
export function commentMessage(comments: LineComment[]): string {
  const byFile = new Map<string, LineComment[]>();
  for (const c of comments) byFile.set(c.path, [...(byFile.get(c.path) ?? []), c]);
  const parts = ["Review comments on your changes. Address each one, then say what you changed."];
  for (const [path, list] of byFile) {
    parts.push("", path);
    for (const c of list) {
      const where = c.side === "old" ? `removed line ${c.line}` : `line ${c.line}`;
      parts.push(`- ${where} \`${c.quote.trim().slice(0, 120)}\`: ${c.text.trim()}`);
    }
  }
  return parts.join("\n");
}
