// Round six, the logic: pure readings behind Kerr's visual features, tested without a window. Blast radius of a
// permission ask, what fills the context, a session's health score, the plan as lanes, the Dynamic Island's line,
// where an agent's edit lands in a file, which brain region a tool lights, the branch map's lanes, the atlas treemap
// and the day recap.
import type { Row, Session, Todo } from "./client";
import type { ContextBreakdown } from "../shared/context-breakdown";

// ---------- 4. blast radius ----------

export type Risk = "low" | "medium" | "high";
export type Blast = { risk: Risk; files: string[]; commands: string[]; hosts: string[]; flags: string[] };

const DESTRUCTIVE: [RegExp, string][] = [
  [/\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r|\bRemove-Item\b[^|]*-Recurse|\brmdir\s+\/s|\bdel\s+\/[sq]/i, "Deletes files recursively"],
  [/\bgit\s+push\b[^|]*(--force|-f\b|--force-with-lease)/i, "Force-pushes over remote history"],
  [/\bgit\s+reset\s+--hard|\bgit\s+clean\s+-[a-z]*f/i, "Throws away local work"],
  [/\bdrop\s+(table|database)\b|\btruncate\s+table\b/i, "Drops database data"],
  [/\b(sudo|runas)\b|Start-Process[^|]*-Verb\s+RunAs/i, "Runs as administrator"],
  [/\b(curl|wget|iwr|Invoke-WebRequest)\b[^|]*\|\s*(sh|bash|iex|Invoke-Expression)\b/i, "Runs a script straight from the internet"],
  [/\bformat\s+[a-z]:|\bmkfs\b|\bdiskpart\b/i, "Formats a disk"],
  [/\bchmod\s+-R\s+777\b/i, "Opens permissions on everything"],
];
const NETWORK = /\b(git\s+(push|pull|fetch|clone)|npm\s+(publish|install|i)\b|pnpm\s+(add|install|publish)|pip\s+install|curl|wget|Invoke-WebRequest|iwr|ssh|scp|gh\s+)/i;
const SHELL_TOOL = /bash|shell|command|exec|powershell|terminal|run/i;

export function blastRadius(tool: string, summary: string, cwd: string | null = null): Blast {
  const text = summary ?? "";
  const shell = SHELL_TOOL.test(tool);
  const commands = shell && text.trim() ? [text.trim().split(/\r?\n/)[0]!.slice(0, 160)] : [];
  const hosts = [...new Set([...text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1]!.toLowerCase()))];
  if (shell && /\bgit\s+(push|pull|fetch)\b/i.test(text) && !hosts.length) hosts.push("git remote");
  if (shell && /\b(npm|pnpm)\s+(publish)\b/i.test(text)) hosts.push("npm registry");
  const files = [...new Set([...text.matchAll(/(?:[A-Za-z]:[\\/]|\.{0,2}\/|[\w.-]+\/)?[\w.\-\\/]+\.[a-z0-9]{1,6}\b/gi)].map((m) => m[0]).filter((f) => !/^https?/i.test(f) && !/^\d+(\.\d+)+$/.test(f)))].slice(0, 8);
  const flags = DESTRUCTIVE.filter(([re]) => re.test(text)).map(([, why]) => why);
  const outside = cwd ? files.filter((f) => /^[A-Za-z]:[\\/]|^\//.test(f) && !f.toLowerCase().replace(/\\/g, "/").startsWith(cwd.toLowerCase().replace(/\\/g, "/"))) : [];
  if (outside.length) flags.push("Touches files outside the project");
  const risk: Risk = flags.length ? "high" : shell && (NETWORK.test(text) || hosts.length) ? "medium" : shell ? "medium" : "low";
  return { risk, files, commands, hosts, flags };
}

// ---------- 3. context x-ray ----------

export type Slice = { id: "you" | "replies" | "tools" | "system"; label: string; tokens: number; share: number };

/** What fills the context, estimated from the transcript (about four characters a token); the rest of what the engine
 *  reported is the system prompt, rules and tool definitions. */
export function contextXray(rows: readonly Row[], reported: number | null): Slice[] {
  let you = 0; let replies = 0; let tools = 0;
  for (const r of rows) {
    if (r.kind === "user") you += r.text.length;
    else if (r.kind === "agent") replies += r.text.length;
    else if (r.kind === "tool") tools += r.tool.input.length + r.tool.summary.length;
  }
  const est = { you: Math.round(you / 4), replies: Math.round(replies / 4), tools: Math.round(tools / 4) };
  const sum = est.you + est.replies + est.tools;
  const total = Math.max(reported ?? 0, sum, 1);
  const scale = reported && sum > reported ? reported / sum : 1;
  const parts: Omit<Slice, "share">[] = [
    { id: "system", label: "System, rules and tools", tokens: Math.max(0, total - Math.round(sum * scale)) },
    { id: "you", label: "Your messages", tokens: Math.round(est.you * scale) },
    { id: "replies", label: "Agent replies", tokens: Math.round(est.replies * scale) },
    { id: "tools", label: "Tool calls and output", tokens: Math.round(est.tools * scale) },
  ];
  return parts.map((p) => ({ ...p, share: p.tokens / total }));
}

export interface ExactSlice {
  id: string;
  label: string;
  tokens: number;
  share: number;
}

const CONTEXT_LABELS: Record<string, string> = {
  system_prompt: "System prompt",
  system_tools: "Tool definitions",
  mcp_tools: "MCP tools",
  mcp_instructions: "MCP instructions",
  custom_agents: "Subagent definitions",
  memory_files: "Memory files",
  skills: "Skills",
  messages: "Messages",
  autocompact_buffer: "Autocompact buffer",
  compact_buffer: "Compact buffer",
  free_space: "Free",
};

/** The engine's own categories, which are more truthful than the transcript estimate. Null when it reports none. */
export function contextXrayExact(breakdown: ContextBreakdown | null): ExactSlice[] | null {
  if (!breakdown || !Number.isFinite(breakdown.window) || breakdown.window <= 0 || !Array.isArray(breakdown.categories)) return null;
  const slices = breakdown.categories
    .filter((entry) => Number.isFinite(entry.tokens) && entry.tokens > 0)
    .map((entry) => ({
      id: entry.id,
      label: CONTEXT_LABELS[entry.id] ?? entry.id.replaceAll("_", " "),
      tokens: entry.tokens,
      share: entry.tokens / breakdown.window,
    }));
  return slices.length ? slices : null;
}

// ---------- 20. session health ----------

export type HealthScore = { score: number; tone: "good" | "fair" | "poor"; why: string[] };

export function sessionHealth(rows: readonly Row[], verified: { ok: boolean } | null | undefined): HealthScore {
  let score = 72;
  const why: string[] = [];
  const failed = rows.filter((r) => r.kind === "tool" && r.tool.done && r.tool.ok === false);
  const recovered = new Set<string>();
  for (const f of failed) {
    if (f.kind !== "tool") continue;
    const later = rows.find((r) => r.kind === "tool" && r.at > f.at && r.tool.title === f.tool.title && r.tool.ok === true);
    if (later) recovered.add(f.id);
  }
  const stuck = failed.length - recovered.size;
  if (stuck) { score -= Math.min(24, stuck * 6); why.push(`${stuck} failed step${stuck === 1 ? "" : "s"}`); }
  const turns = rows.filter((r) => r.kind === "turn");
  const badTurns = turns.filter((r) => r.kind === "turn" && !r.ok).length;
  if (badTurns) { score -= Math.min(20, badTurns * 10); why.push(`${badTurns} failed turn${badTurns === 1 ? "" : "s"}`); }
  const nudges = Math.max(0, rows.filter((r) => r.kind === "user").length - 1);
  if (nudges > 2) { score -= Math.min(15, (nudges - 2) * 3); why.push(`${nudges} follow-ups`); }
  const denied = rows.filter((r) => r.kind === "ask" && r.resolved?.startsWith("Denied")).length;
  if (denied) { score -= denied * 5; why.push(`${denied} denied`); }
  if (verified) {
    if (verified.ok) { score += 22; why.unshift("checks pass"); } else { score -= 22; why.unshift("checks fail"); }
  } else {
    const ran = [...rows].reverse().find((r) => r.kind === "tool" && /test|vitest|jest|pytest|cargo test|go test|gradlew/i.test(`${r.tool.title} ${r.tool.summary}`));
    if (ran?.kind === "tool" && ran.tool.done) { score += ran.tool.ok ? 14 : -14; why.unshift(ran.tool.ok ? "tests passed" : "tests failed"); }
  }
  if (turns.length && turns.every((t) => t.kind === "turn" && t.ok) && !stuck) score += 6;
  score = Math.max(0, Math.min(100, Math.round(score)));
  // A session with nothing wrong sits at the 72 baseline, so "good" starts at 70: normal must not read as a warning.
  return { score, tone: score >= 70 ? "good" : score >= 50 ? "fair" : "poor", why: why.slice(0, 3) };
}

// ---------- 6. plan board ----------

export function planLanes(todos: readonly Todo[]): { todo: Todo[]; doing: Todo[]; done: Todo[] } {
  return {
    todo: todos.filter((t) => t.status === "pending"),
    doing: todos.filter((t) => t.status === "in_progress"),
    done: todos.filter((t) => t.status === "completed"),
  };
}

// ---------- 8. dynamic island ----------

export type Island = { tone: "needs" | "failed" | "live" | "done" | "quiet"; text: string; threadId: string | null; extra: number };

export function islandOf(sessions: readonly Session[], steps: Record<string, string>, finished: readonly { threadId: string; ok: boolean; at: number }[], now = Date.now()): Island {
  const needs = sessions.filter((s) => s.state === "needs-you");
  if (needs.length) return { tone: "needs", text: `${needs[0]!.title || "A session"} needs you`, threadId: needs[0]!.threadId, extra: needs.length - 1 };
  const failed = sessions.filter((s) => s.state === "failed" && now - s.updatedAt < 10 * 60_000);
  if (failed.length) return { tone: "failed", text: `${failed[0]!.title || "A session"} failed`, threadId: failed[0]!.threadId, extra: failed.length - 1 };
  const running = sessions.filter((s) => s.state === "running").sort((a, b) => b.updatedAt - a.updatedAt);
  if (running.length) {
    const s = running[0]!;
    return { tone: "live", text: steps[s.threadId] ? `${s.title || "Working"}: ${steps[s.threadId]}` : `${s.title || "A session"} is working`, threadId: s.threadId, extra: running.length - 1 };
  }
  const recent = finished.filter((f) => now - f.at < 5 * 60_000);
  if (recent.length) return { tone: "done", text: recent.length === 1 ? "1 finished" : `${recent.length} finished`, threadId: recent[recent.length - 1]!.threadId, extra: 0 };
  return { tone: "quiet", text: "All quiet", threadId: null, extra: 0 };
}

// ---------- 19. agent cursors ----------

/** The lines an agent's edit covers in a file, found by the text it is writing (or replacing). */
export function locateEdit(fileText: string, toolInput: string): { start: number; end: number } | null {
  let input: Record<string, unknown>;
  try { input = JSON.parse(toolInput) as Record<string, unknown>; } catch { return null; }
  const candidates = [input.new_string, input.newString, input.old_string, input.oldString, input.content]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  const edits = Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : [];
  for (const e of edits) for (const v of [e.new_string, e.old_string]) if (typeof v === "string" && v.trim()) candidates.push(v);
  const lines = fileText.split("\n");
  for (const text of candidates) {
    const first = text.split("\n").find((l) => l.trim().length > 3)?.trim();
    if (!first) continue;
    const at = lines.findIndex((l) => l.trim() === first || (first.length > 12 && l.includes(first)));
    if (at < 0) continue;
    const span = Math.max(1, text.split("\n").length);
    return { start: at + 1, end: Math.min(lines.length, at + span) };
  }
  return null;
}

// ---------- 2. brain regions ----------

export type Region = "read" | "edit" | "run" | "test" | "web" | "plan";

export function regionOf(title: string, summary = ""): Region {
  const t = `${title} ${summary}`;
  if (/todo|plan/i.test(title)) return "plan";
  if (/web|fetch|search|browser|http/i.test(title)) return "web";
  if (/edit|write|patch|create|replace/i.test(title)) return "edit";
  if (/bash|shell|command|exec|run|terminal|powershell/i.test(title)) return /\b(test|vitest|jest|pytest|gradlew|cargo test|go test|tsc|lint)\b/i.test(t) ? "test" : "run";
  return "read";
}

// ---------- 7. branch map ----------

export type LaneCommit = { sha: string; lane: number; parents: { sha: string; lane: number }[] };

/** Assigns each commit (newest first, topological order) a lane, the way git log --graph does. */
export function branchLanes(commits: readonly { sha: string; parents: string[] }[]): { rows: LaneCommit[]; lanes: number } {
  const active: (string | null)[] = [];
  const rows: LaneCommit[] = [];
  let width = 0;
  for (const c of commits) {
    let lane = active.indexOf(c.sha);
    if (lane < 0) { lane = active.indexOf(null); if (lane < 0) { lane = active.length; active.push(null); } }
    for (let i = 0; i < active.length; i++) if (i !== lane && active[i] === c.sha) active[i] = null;
    const parents: { sha: string; lane: number }[] = [];
    c.parents.forEach((p, i) => {
      let pl = active.indexOf(p);
      if (pl < 0) {
        if (i === 0) { pl = lane; } else { pl = active.indexOf(null); if (pl < 0 || pl === lane) { pl = active.length; active.push(null); } }
      }
      active[pl] = p;
      parents.push({ sha: p, lane: pl });
    });
    if (!c.parents.length) active[lane] = null;
    width = Math.max(width, active.length);
    rows.push({ sha: c.sha, lane, parents });
  }
  return { rows, lanes: Math.max(1, width) };
}

// ---------- 11. atlas treemap ----------

export type Box = { x: number; y: number; w: number; h: number };

/** Squarified treemap: rectangles for each value inside the box, in the order given (sort big first for best shapes). */
export function treemap(values: readonly number[], box: Box): Box[] {
  const out: Box[] = Array.from({ length: values.length }, () => ({ x: box.x, y: box.y, w: 0, h: 0 }));
  const total = values.reduce((a, b) => a + Math.max(0, b), 0);
  if (!total) return values.map(() => ({ x: box.x, y: box.y, w: 0, h: 0 }));
  const scale = (box.w * box.h) / total;
  let rect = { ...box };
  let row: number[] = [];
  const worst = (r: number[], side: number) => {
    const s = r.reduce((a, i) => a + values[i]! * scale, 0);
    const max = Math.max(...r.map((i) => values[i]! * scale)); const min = Math.min(...r.map((i) => values[i]! * scale));
    return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min));
  };
  const lay = (r: number[]) => {
    const s = r.reduce((a, i) => a + values[i]! * scale, 0);
    const wide = rect.w >= rect.h;
    const thick = wide ? s / rect.h : s / rect.w;
    let off = 0;
    for (const i of r) {
      const len = (values[i]! * scale) / thick;
      out[i] = wide ? { x: rect.x, y: rect.y + off, w: thick, h: len } : { x: rect.x + off, y: rect.y, w: len, h: thick };
      off += len;
    }
    rect = wide ? { x: rect.x + thick, y: rect.y, w: rect.w - thick, h: rect.h } : { x: rect.x, y: rect.y + thick, w: rect.w, h: rect.h - thick };
  };
  values.forEach((v, i) => {
    if (v <= 0) { out[i] = { x: rect.x, y: rect.y, w: 0, h: 0 }; return; }
    const side = Math.min(rect.w, rect.h);
    if (!row.length || worst([...row, i], side) <= worst(row, side)) row.push(i);
    else { lay(row); row = [i]; }
  });
  if (row.length) lay(row);
  return out;
}

// ---------- 12. day recap ----------

export type Recap = { finished: number; failed: number; sessions: number; hours: number; checksPassed: number; checksFailed: number; commits: number; added: number; removed: number };

export function dayRecap(input: {
  finished: readonly { ok: boolean; at: number }[];
  samples: readonly { at: number; running: number }[];
  verified: readonly { ok: boolean; at: number }[];
  git: readonly { commits: number; added: number; removed: number }[];
  since: number;
}): Recap {
  const today = <T extends { at: number }>(list: readonly T[]) => list.filter((x) => x.at >= input.since);
  const fin = today(input.finished);
  const busyMinutes = today(input.samples).filter((s) => s.running > 0).length;
  const checks = today(input.verified);
  return {
    finished: fin.filter((f) => f.ok).length,
    failed: fin.filter((f) => !f.ok).length,
    sessions: fin.length,
    hours: Math.round((busyMinutes / 60) * 10) / 10,
    checksPassed: checks.filter((c) => c.ok).length,
    checksFailed: checks.filter((c) => !c.ok).length,
    commits: input.git.reduce((a, g) => a + g.commits, 0),
    added: input.git.reduce((a, g) => a + g.added, 0),
    removed: input.git.reduce((a, g) => a + g.removed, 0),
  };
}

// ---------- 13. find the moment ----------

/** The transcript row whose text contains the search words, newest first, for jumping to the exact moment. */
export function findMoment(rows: readonly Row[], query: string): string | null {
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  if (!words.length) return null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    const text = (r.kind === "user" || r.kind === "agent" ? r.text : r.kind === "tool" ? `${r.tool.title} ${r.tool.summary} ${r.tool.input}` : "").toLowerCase();
    if (text && words.every((w) => text.includes(w))) return r.id;
  }
  return null;
}
