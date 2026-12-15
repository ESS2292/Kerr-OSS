// One rules file per project for every coder, whatever engine it runs on. The text lives in AGENTS.md (read by Codex,
// OpenCode and most agents); CLAUDE.md gets an `@AGENTS.md` import line so Claude Code reads the same rules. A CLAUDE.md
// with its own content keeps it: only the import line is added at the top. Nothing else in the repo is touched.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveConditionalGuidance, type ConditionalGuidanceResult, type ConditionalGuidanceRule } from "../../shared/context-pilot.ts";

export { resolveConditionalGuidance };
export type { ConditionalGuidanceResult, ConditionalGuidanceRule };

export const IMPORT_LINE = "@AGENTS.md";
const MAX_BYTES = 256 * 1024;

export type Rules = { text: string; exists: boolean; claude: "linked" | "missing" | "own-content" };

function atomicWrite(path: string, text: string): void {
  const tmp = `${path}.kerr-${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

const claudeState = (cwd: string): Rules["claude"] => {
  const path = join(cwd, "CLAUDE.md");
  if (!existsSync(path)) return "missing";
  return readFileSync(path, "utf8").split(/\r?\n/).some((l) => l.trim() === IMPORT_LINE) ? "linked" : "own-content";
};

export function readRules(cwd: string): Rules | null {
  try { if (!statSync(cwd).isDirectory()) return null; } catch { return null; }
  const path = join(cwd, "AGENTS.md");
  const exists = existsSync(path);
  return { text: exists ? readFileSync(path, "utf8") : "", exists, claude: claudeState(cwd) };
}

export function writeRules(cwd: string, text: string): { ok: true; rules: Rules } | { ok: false; reason: string } {
  try { if (!statSync(cwd).isDirectory()) throw new Error(); } catch { return { ok: false, reason: "That folder does not exist." }; }
  if (Buffer.byteLength(text) > MAX_BYTES) return { ok: false, reason: "The rules file is too long (256 KB at most)." };
  const body = text.replace(/\r\n/g, "\n").replace(/\s*$/, "\n");
  atomicWrite(join(cwd, "AGENTS.md"), body);
  const claude = join(cwd, "CLAUDE.md");
  if (!existsSync(claude)) {
    atomicWrite(claude, `${IMPORT_LINE}\n`);
  } else {
    const current = readFileSync(claude, "utf8");
    if (!current.split(/\r?\n/).some((l) => l.trim() === IMPORT_LINE)) atomicWrite(claude, `${IMPORT_LINE}\n\n${current}`);
  }
  return { ok: true, rules: readRules(cwd)! };
}

/** Proposal 14: Reads optional conditional guidance rules from `.kerr/guidance.json` beside the project. */
export function readConditionalRules(cwd: string): ConditionalGuidanceRule[] {
  try {
    const path = join(cwd, ".kerr", "guidance.json");
    if (!existsSync(path)) return [];
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : (parsed && typeof parsed === "object" && Array.isArray((parsed as { rules?: unknown }).rules))
        ? (parsed as { rules: unknown[] }).rules
        : [];
    return list.flatMap((item): ConditionalGuidanceRule[] => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const r = item as Record<string, unknown>;
      if (typeof r.id !== "string" || typeof r.title !== "string" || typeof r.content !== "string") return [];
      return [{
        id: r.id.trim(),
        title: r.title.trim(),
        content: r.content,
        source: typeof r.source === "string" && r.source.trim() ? r.source.trim() : ".kerr/guidance.json",
        ...(Array.isArray(r.matchPaths) ? { matchPaths: r.matchPaths.filter((p): p is string => typeof p === "string") } : {}),
        ...(Array.isArray(r.matchTasks) ? { matchTasks: r.matchTasks.filter((t): t is string => typeof t === "string") } : {}),
        ...(typeof r.conflictGroup === "string" ? { conflictGroup: r.conflictGroup.trim() } : {}),
        ...(r.required === true ? { required: true } : {}),
      }];
    });
  } catch {
    return [];
  }
}

interface CachedProjectRules {
  revisionKey: string;
  revisionHash: string;
  base: Rules | null;
  conditional: ConditionalGuidanceRule[];
  loadCount: number;
}

const rulesRevisionCache = new Map<string, CachedProjectRules>();

function statStamp(filePath: string): string {
  try {
    const s = statSync(filePath);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return "missing";
  }
}

/**
 * Proposal 14: Loads project base rules and conditional guidance ONCE per revision,
 * matches optional guidance to current paths and task via resolveConditionalGuidance,
 * removes unmatched extras on switch, and holds disputed steps on active conflicts.
 */
export function resolveProjectGuidanceForTask(
  cwd: string,
  input: { files?: readonly string[]; task?: string } = {},
): ConditionalGuidanceResult & {
  rulesRevision: string;
  baseSource: string;
  baseRulesText: string;
  heldForConflict: boolean;
  loadCount: number;
} {
  const agentsPath = join(cwd, "AGENTS.md");
  const guidancePath = join(cwd, ".kerr", "guidance.json");
  const revisionKey = `${statStamp(agentsPath)}|${statStamp(guidancePath)}`;
  let entry = rulesRevisionCache.get(cwd);
  if (!entry || entry.revisionKey !== revisionKey) {
    const base = readRules(cwd);
    const conditional = readConditionalRules(cwd);
    const revisionHash = createHash("sha256")
      .update(`${base?.text ?? ""}\0${JSON.stringify(conditional)}`)
      .digest("hex")
      .slice(0, 16);
    entry = {
      revisionKey,
      revisionHash,
      base,
      conditional,
      loadCount: (entry?.loadCount ?? 0) + 1,
    };
    rulesRevisionCache.set(cwd, entry);
  }
  const baseRulesText = entry.base?.text ?? "";
  const resolved = resolveConditionalGuidance({
    baseRulesText,
    rules: entry.conditional,
    files: input.files,
    task: input.task,
  });
  return {
    ...resolved,
    rulesRevision: entry.revisionHash,
    baseSource: "AGENTS.md",
    baseRulesText,
    heldForConflict: resolved.conflicts.length > 0,
    loadCount: entry.loadCount,
  };
}
