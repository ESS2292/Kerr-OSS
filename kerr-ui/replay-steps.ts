// Replay of an agent's run of tool calls: what each step did, read from its input. An edit shows as removed and added
// lines, a new file as added lines, a patch as its own +/- lines, a command as the command. Pure, for the scrubber.

export type ReplayLine = { kind: "add" | "del" | "ctx"; text: string };
export type StepView =
  | { kind: "diff"; path: string | null; lines: ReplayLine[]; more: number }
  | { kind: "command"; text: string }
  | { kind: "text"; text: string };

export const MAX_LINES = 60;

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const lines = (text: string, kind: ReplayLine["kind"]): ReplayLine[] => text.replace(/\n$/, "").split("\n").map((t) => ({ kind, text: t }));

function capped(path: string | null, all: ReplayLine[]): StepView {
  return { kind: "diff", path, lines: all.slice(0, MAX_LINES), more: Math.max(0, all.length - MAX_LINES) };
}

export function stepView(input: string): StepView {
  let data: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(input);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
  } catch { /* not JSON: shown as text, or read as a patch below */ }
  const patch = data ? str(data.patch) ?? str(data.input) : input;
  if (patch && /^\*\*\* Begin Patch|^(---|\+\+\+) |^@@ /m.test(patch)) {
    const out: ReplayLine[] = [];
    let path: string | null = null;
    for (const line of patch.split("\n")) {
      const file = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/.exec(line) ?? /^\+\+\+ (?:b\/)?(.+)$/.exec(line);
      if (file) { path ??= file[1]!.trim(); continue; }
      if (/^(\*\*\*|---|@@)/.test(line)) continue;
      if (line.startsWith("+")) out.push({ kind: "add", text: line.slice(1) });
      else if (line.startsWith("-")) out.push({ kind: "del", text: line.slice(1) });
      else if (line.trim()) out.push({ kind: "ctx", text: line.startsWith(" ") ? line.slice(1) : line });
    }
    return capped(path, out);
  }
  if (!data) return { kind: "text", text: input };
  const path = str(data.file_path) ?? str(data.filePath) ?? str(data.path);
  const oldText = str(data.old_string) ?? str(data.oldString);
  const newText = str(data.new_string) ?? str(data.newString);
  if (oldText !== null || newText !== null) return capped(path, [...(oldText ? lines(oldText, "del") : []), ...(newText ? lines(newText, "add") : [])]);
  if (Array.isArray(data.edits)) {
    const all = (data.edits as Record<string, unknown>[]).flatMap((e) => {
      const o = str(e?.old_string) ?? str(e?.oldString);
      const n = str(e?.new_string) ?? str(e?.newString);
      return [...(o ? lines(o, "del") : []), ...(n ? lines(n, "add") : [])];
    });
    return capped(path, all);
  }
  const content = str(data.content);
  if (content !== null && path) return capped(path, lines(content, "add"));
  const command = str(data.command) ?? str(data.cmd);
  if (command) return { kind: "command", text: command };
  return { kind: "text", text: input };
}
