export type Mode = "ask" | "edits" | "plan";
export const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: "ask", label: "Ask", hint: "Use the engine’s Ask permission" },
  { id: "edits", label: "Auto-edit", hint: "Edits files without asking; still asks for commands" },
  { id: "plan", label: "Plan", hint: "Ask permission with a planning instruction" },
];

/** The server's per-thread approval mode for a composer mode. Plan runs as Ask and adds the plan instruction. */
export const approvalFor = (mode: Mode): "ask" | "edits" => (mode === "edits" ? "edits" : "ask");
export const PLAN_PREFIX = "Plan mode: read and investigate only. Do not edit files or run commands that change anything. Reply with a numbered plan, then stop and wait for approval.\n\n";

export type SlashCommand =
  | { kind: "model" }
  | { kind: "review" }
  | { kind: "compact" }
  | { kind: "clear" }
  | { kind: "init" }
  | { kind: "help" }
  | { kind: "unknown"; name: string };

export const SLASH: { name: string; hint: string }[] = [
  { name: "model", hint: "Switch this session's model" },
  { name: "review", hint: "Open the change review" },
  { name: "compact", hint: "Summarize the conversation to free context" },
  { name: "clear", hint: "Start a fresh session in this project" },
  { name: "init", hint: "Write the project instruction file (AGENTS.md and CLAUDE.md)" },
  { name: "help", hint: "List commands and keys" },
];

/** A message that is only a slash command (`/compact`, ` /model `). Anything else is sent as text. */
export function parseSlash(text: string): SlashCommand | null {
  const match = /^\s*\/([a-z-]+)\s*$/i.exec(text);
  if (!match) return null;
  const name = match[1]!.toLowerCase();
  return SLASH.some((s) => s.name === name) ? ({ kind: name } as SlashCommand) : { kind: "unknown", name };
}

export const slashMatches = (text: string) => {
  const match = /^\/([a-z-]*)$/i.exec(text.trim());
  return match ? SLASH.filter((s) => s.name.startsWith(match[1]!.toLowerCase())) : [];
};

export const INIT_PROMPT = "Read this project and write one project instruction file with: what the project is, how to build, test and lint it, the code style and conventions you observed, and anything an agent must never do here. Save it as AGENTS.md and put the same content in CLAUDE.md so every engine reads it. If either exists, update it instead of replacing what a person wrote.";

/** The `@word` the caret is in, if any: where it starts and what was typed after the @. */
export function atToken(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return null;
  return { start: caret - match[2]!.length - 1, query: match[2]! };
}

/** Best file matches for an @ query: basename prefix first, then path substring, then in-order letters. */
export function fileMatches(files: string[], query: string, limit = 8): string[] {
  const q = query.toLowerCase().replaceAll("\\", "/");
  if (!q) return files.slice(0, limit);
  const scored: { file: string; score: number }[] = [];
  for (const file of files) {
    const f = file.toLowerCase();
    const base = f.slice(f.lastIndexOf("/") + 1);
    let score = -1;
    if (base.startsWith(q)) score = 0;
    else if (f.includes(q)) score = 1;
    else {
      let i = 0;
      for (const ch of f) if (ch === q[i]) i++;
      if (i === q.length) score = 2;
    }
    if (score >= 0) scored.push({ file, score });
  }
  return scored.sort((a, b) => a.score - b.score || a.file.length - b.file.length || a.file.localeCompare(b.file)).slice(0, limit).map((s) => s.file);
}

/** Replaces the @token at `start` with the picked file and a trailing space; returns the text and the new caret. */
export function insertFile(text: string, start: number, caret: number, file: string): { text: string; caret: number } {
  const inserted = `@${file} `;
  return { text: text.slice(0, start) + inserted + text.slice(caret), caret: start + inserted.length };
}

/** `!command` runs a shell command in the session folder, like Claude Code's bash mode. */
export function parseBang(text: string): string | null {
  const match = /^\s*!\s*(\S[\s\S]*?)\s*$/.exec(text);
  return match ? match[1]! : null;
}

/** A `!command` result, sent to the agent with the next message. */
export function shellBlock(r: { command: string; code: number | null; output: string; timedOut: boolean }): string {
  const how = r.timedOut ? "stopped after the time limit" : `exit ${r.code ?? "unknown"}`;
  return `I ran \`${r.command}\` in the session folder (${how}):\n\`\`\`\n${r.output.trimEnd() || "(no output)"}\n\`\`\``;
}

const TAG = /<attached-(image|file) path="[^"]*" name="([^"]*)" \/>/g;
const unescape = (v: string) => v.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&#9;", "\t").replaceAll("&#10;", "\n").replaceAll("&amp;", "&");

/** A sent message without its attachment tags, and the attachments it named, for the transcript. */
export function splitAttachments(text: string): { text: string; files: { kind: "image" | "file"; name: string }[] } {
  const files = [...text.matchAll(TAG)].map((m) => ({ kind: m[1] as "image" | "file", name: unescape(m[2]!) }));
  return { text: files.length ? text.replace(TAG, "").trim() : text, files };
}
