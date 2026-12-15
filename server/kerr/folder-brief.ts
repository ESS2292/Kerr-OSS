// Auto-loads the nearest AGENTS.md (or HANDOFF.md) for a bot's working folder so bots start Turn 1 knowing
// project build, test, and style rules without burning turns searching. Cached by path + mtimeMs (0 ms on repeat).
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { readRoutinesPilotStore } from "./routines-pilot.ts";

const BRIEF_FILENAMES = ["AGENTS.md", "HANDOFF.md"] as const;
const MAX_BRIEF_CHARS = 2_400;
const MAX_ASCENT = 3;

const cache = new Map<string, { mtimeMs: number; text: string }>();

function findNearestBriefFile(cwd: string): string | null {
  if (!cwd || !isAbsolute(cwd)) return null;
  const home = resolve(homedir());
  let dir = resolve(cwd);
  for (let depth = 0; depth <= MAX_ASCENT; depth++) {
    for (const name of BRIEF_FILENAMES) {
      const candidate = join(dir, name);
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
      } catch {}
    }
    // Stop at repo root or user home directory so unrelated parent folders are never read.
    if (existsSync(join(dir, ".git")) || dir.toLowerCase() === home.toLowerCase()) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Returns a compact stable prompt section containing the nearest AGENTS.md or HANDOFF.md, or "" if none found. */
export function folderBriefPrompt(cwd: string | undefined, maxChars = MAX_BRIEF_CHARS): string {
  if (!cwd) return "";
  const file = findNearestBriefFile(cwd);
  if (!file) return "";
  try {
    const stat = statSync(file);
    const cacheKey = `${file}::${maxChars}`;
    const hit = cache.get(cacheKey);
    if (hit && hit.mtimeMs === stat.mtimeMs) return hit.text;
    const raw = readFileSync(file, "utf8").trim();
    if (!raw) return "";
    const clipped = raw.length > maxChars ? `${raw.slice(0, maxChars - 1).trimEnd()}…` : raw;
    const label = relative(resolve(cwd), file) || basename(file);
    const text = `\n\n[Project guide from ${label.replace(/\\/g, "/")} — follow these repo rules]\n${clipped}`;
    if (cache.size > 64) cache.clear();
    cache.set(cacheKey, { mtimeMs: stat.mtimeMs, text });
    return text;
  } catch {
    return "";
  }
}

/**
 * Proposal 35: Surfaces selectively refreshed project field-guide sections (with linked evidence paths
 * and preserved owner notes) alongside the nearest AGENTS.md / HANDOFF.md folder briefing.
 */
export function folderBriefPromptWithFieldGuide(
  cwd: string | undefined,
  dataDir: string | undefined,
  projectId: string | undefined,
  maxChars = MAX_BRIEF_CHARS,
): string {
  const base = folderBriefPrompt(cwd, maxChars);
  if (!dataDir || !projectId?.trim()) return base;
  const guide = readRoutinesPilotStore(dataDir).fieldGuides[projectId.trim()];
  if (!guide || guide.sections.length === 0) return base;
  const lines: string[] = ["", "", `[Project field guide for ${guide.projectId}]`];
  for (const sec of guide.sections) {
    const sources = sec.linkedFiles.length ? ` (evidence: ${sec.linkedFiles.join(", ")})` : "";
    lines.push(`- ${sec.title}${sources}: ${sec.generatedContent}`);
    if (sec.ownerNotes.trim()) {
      lines.push(`  Owner note: ${sec.ownerNotes.trim()}`);
    }
  }
  const guideBlock = lines.join("\n");
  return `${base}${guideBlock.slice(0, maxChars)}`;
}
