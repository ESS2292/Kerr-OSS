// Multi-Model Council Diff Review: runs up to 3 distinct configured models in parallel
// across Bugs, Security, and Edge-Cases lenses on a Code session's current diff.
import type { FileChange } from "./change-review.ts";
import type { ChatMember } from "./engines.ts";

export type FindingSeverity = "high" | "medium" | "low";

export interface DiffFinding {
  id: string;
  reviewer: string;
  lens: string;
  severity: FindingSeverity;
  file: string;
  line?: number;
  title: string;
  detail: string;
  fixPrompt: string;
}

export interface DiffReviewResult {
  models: string[];
  findings: DiffFinding[];
  elapsedMs: number;
  truncated: boolean;
}

const LENSES = [
  {
    name: "Bugs & Logic",
    focus: "Find correctness bugs, null/undefined crashes, race conditions, wrong state transitions, off-by-one errors, or broken error paths.",
  },
  {
    name: "Security & Safety",
    focus: "Find auth/scope gaps, injection, SSRF, path traversal, secret leaks, unsafe shell/eval, or missing input validation.",
  },
  {
    name: "Edge Cases & Regressions",
    focus: "Find subtle edge cases, resource leaks, performance cliffs, broken backwards compatibility, or missing cleanup.",
  },
] as const;

const MAX_DIFF_CHARS = 24_000;
const SEAT_TIMEOUT_MS = 28_000;

export function formatDiffForReview(files: readonly FileChange[]): { text: string; truncated: boolean } {
  let out = "";
  let truncated = false;
  for (const file of files) {
    if (file.binary) continue;
    const header = `\n=== ${file.status.toUpperCase()} ${file.path} ===\n`;
    if (out.length + header.length > MAX_DIFF_CHARS) { truncated = true; break; }
    out += header;
    for (const hunk of file.hunks) {
      const chunk = `${hunk.header}\n${hunk.lines.join("\n")}\n`;
      if (out.length + chunk.length > MAX_DIFF_CHARS) {
        out += chunk.slice(0, Math.max(0, MAX_DIFF_CHARS - out.length));
        truncated = true;
        break;
      }
      out += chunk;
    }
    if (truncated) break;
  }
  return { text: out.trim(), truncated };
}

export function pickReviewSeats(candidates: readonly ChatMember[], max = 3): ChatMember[] {
  const picked: ChatMember[] = [];
  const seenInstances = new Set<string>();
  const seenModels = new Set<string>();
  // Pass 1: distinct instances (different model families/providers)
  for (const m of candidates) {
    if (picked.length >= max) break;
    if (seenInstances.has(m.instanceId)) continue;
    seenInstances.add(m.instanceId);
    seenModels.add(m.model);
    picked.push(m);
  }
  // Pass 2: distinct models if fewer than `max` instances
  for (const m of candidates) {
    if (picked.length >= max) break;
    if (seenModels.has(m.model)) continue;
    seenModels.add(m.model);
    picked.push(m);
  }
  return picked;
}

function buildLensPrompt(lens: (typeof LENSES)[number], diffText: string): string {
  return [
    `You are a senior code reviewer focused strictly on: ${lens.name}.`,
    lens.focus,
    `Report ONLY concrete, high-signal issues directly evidenced in the diff below. Skip nitpicks and style preferences. If the diff looks clean for your lens, return [].`,
    `Respond with ONLY a JSON array (no prose before/after) of at most 4 objects with keys:`,
    `{"severity":"high"|"medium"|"low","file":"relative/path","line":123,"title":"short headline","detail":"concise explanation","fixPrompt":"exact 1-2 sentence fix instruction for a coding agent"}`,
    `\nDIFF:\n${diffText}`,
  ].join("\n");
}

function normalizeSeverity(raw: unknown): FindingSeverity {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "high" || s === "critical" || s === "error") return "high";
  if (s === "medium" || s === "warning" || s === "warn") return "medium";
  return "low";
}

export function parseReviewerOutput(raw: string, reviewer: string, lens: string): DiffFinding[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const start = trimmed.indexOf("[");
  const end = trimmed.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as unknown;
    if (!Array.isArray(parsed)) return [];
    const findings: DiffFinding[] = [];
    for (let i = 0; i < parsed.length && findings.length < 4; i += 1) {
      const item = parsed[i];
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      const title = typeof obj.title === "string" ? obj.title.trim().slice(0, 140) : "";
      const detail = typeof obj.detail === "string" ? obj.detail.trim().slice(0, 420) : "";
      const file = typeof obj.file === "string" ? obj.file.trim().slice(0, 200) : "diff";
      if (!title || !detail) continue;
      const line = typeof obj.line === "number" && Number.isFinite(obj.line) && obj.line > 0 ? Math.round(obj.line) : undefined;
      const fixPrompt = typeof obj.fixPrompt === "string" && obj.fixPrompt.trim()
        ? obj.fixPrompt.trim().slice(0, 400)
        : `Fix this issue in ${file}${line ? ` around line ${line}` : ""}: ${title}. ${detail}`;
      findings.push({
        id: `${reviewer}-${lens}-${i}`,
        reviewer,
        lens,
        severity: normalizeSeverity(obj.severity),
        file,
        ...(line ? { line } : {}),
        title,
        detail,
        fixPrompt,
      });
    }
    return findings;
  } catch {
    return [];
  }
}

const SEV_RANK: Record<FindingSeverity, number> = { high: 0, medium: 1, low: 2 };

export async function runDiffCouncilReview(input: {
  files: readonly FileChange[];
  members: readonly ChatMember[];
  call: (member: ChatMember, prompt: string, signal: AbortSignal) => Promise<string>;
  signal?: AbortSignal;
}): Promise<DiffReviewResult> {
  const startedAt = Date.now();
  const { text: diffText, truncated } = formatDiffForReview(input.files);
  if (!diffText) {
    return { models: [], findings: [], elapsedMs: 0, truncated: false };
  }
  const seats = pickReviewSeats(input.members, LENSES.length);
  if (seats.length === 0) {
    throw new Error("No connected AI engines are available to review this diff.");
  }

  const settled = await Promise.allSettled(
    seats.map(async (member, idx) => {
      const lens = LENSES[idx % LENSES.length]!;
      const timeout = AbortSignal.timeout(SEAT_TIMEOUT_MS);
      const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
      const raw = await input.call(member, buildLensPrompt(lens, diffText), signal);
      return {
        model: member.label || member.model,
        findings: parseReviewerOutput(raw, member.label || member.model, lens.name),
      };
    }),
  );

  const models: string[] = [];
  const findings: DiffFinding[] = [];
  const seenKeys = new Set<string>();
  for (const res of settled) {
    if (res.status !== "fulfilled") continue;
    models.push(res.value.model);
    for (const f of res.value.findings) {
      const dedupeKey = `${f.file.toLowerCase()}::${f.title.toLowerCase().slice(0, 48)}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      findings.push(f);
    }
  }

  findings.sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity]);
  return {
    models,
    findings,
    elapsedMs: Date.now() - startedAt,
    truncated,
  };
}
