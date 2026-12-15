// Phase 4: Bounded read-only project evidence tools ("During the job").
// Keeps large logs and documents in the project and returns bounded search, count, and excerpt rows
// with exact source paths and line numbers so workers recover cleanly after context is shortened.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

const SKIP_DIRS = new Set([".git", "node_modules", "dist", "dist-server", ".next", "build", "coverage"]);
const SENSITIVE_NAME_RE = /^(?:\.env(?:\..+)?|config\.json|secrets?\..*|credentials?\..*|id_rsa.*|.*\.pem|.*\.key)$/i;
const LEARNER_CHECK_RE = /(?:^|\/)(?:tests?|__tests__|evals?|checks?|spec)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const MAX_SCAN_FILES = 600;
const MAX_FILE_BYTES = 1_500_000;

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function isSafeRelativeFile(rootReal: string, fullPath: string): boolean {
  try {
    const lst = lstatSync(fullPath);
    if (lst.isSymbolicLink()) return false;
    const real = realpathSync(fullPath);
    if (real !== rootReal && !real.startsWith(`${rootReal}${sep}`)) return false;
    const name = basename(real);
    if (SENSITIVE_NAME_RE.test(name)) return false;
    return true;
  } catch {
    return false;
  }
}

function collectCandidateFiles(rootDir: string, subdir?: string): { rootReal: string; files: string[] } | null {
  if (!rootDir || !isAbsolute(rootDir) || !existsSync(rootDir)) return null;
  const rootReal = realpathSync(resolve(rootDir));
  const startDir = subdir ? resolve(rootReal, subdir) : rootReal;
  if (startDir !== rootReal && !startDir.startsWith(`${rootReal}${sep}`)) return null;
  if (!existsSync(startDir)) return null;

  const files: string[] = [];
  const stack = [startDir];
  while (stack.length > 0 && files.length < MAX_SCAN_FILES) {
    const current = stack.pop()!;
    let entries;
    try { entries = readdirSync(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name) || SENSITIVE_NAME_RE.test(entry.name)) continue;
      const full = join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        if (!isSafeRelativeFile(rootReal, full)) continue;
        try {
          if (statSync(full).size <= MAX_FILE_BYTES) files.push(full);
        } catch {
          // ignore
        }
      }
      if (files.length >= MAX_SCAN_FILES) break;
    }
  }
  files.sort();
  return { rootReal, files };
}

export interface EvidenceSearchRow {
  source: string;
  line: number;
  text: string;
}

export interface EvidenceSearchResult {
  query: string;
  rows: EvidenceSearchRow[];
  totalMatched: number;
  truncated: boolean;
  documentHashes?: Record<string, string>;
  handles?: string[];
}

/** Bounded substring search across project documents/logs returning exact source + line rows. */
export function searchProjectEvidence(
  rootDir: string,
  query: string,
  options?: { subdir?: string; maxRows?: number; maxChars?: number; caseSensitive?: boolean; excludeChecks?: boolean; excludedPaths?: readonly string[]; projectId?: string },
): { ok: true; result: EvidenceSearchResult } | { ok: false; error: string } {
  const cleanQuery = query.trim();
  if (!cleanQuery) return { ok: false, error: "query is required" };
  const collected = collectCandidateFiles(rootDir, options?.subdir);
  if (!collected) return { ok: false, error: "Project folder is unavailable or outside root" };

  const maxRows = Math.max(1, Math.min(100, options?.maxRows ?? 25));
  const maxChars = Math.max(40, Math.min(500, options?.maxChars ?? 240));
  const needle = options?.caseSensitive ? cleanQuery : cleanQuery.toLowerCase();
  const excludedSet = new Set((options?.excludedPaths ?? []).map((p) => p.replace(/\\/g, "/").trim()));
  const rows: EvidenceSearchRow[] = [];
  const documentHashes: Record<string, string> = {};
  const handles: string[] = [];
  let totalMatched = 0;

  for (const full of collected.files) {
    const source = relative(collected.rootReal, full).replace(/\\/g, "/");
    if (excludedSet.has(source) || (options?.excludeChecks && LEARNER_CHECK_RE.test(source))) continue;
    let text: string;
    try { text = readFileSync(full, "utf8"); } catch { continue; }
    if (text.includes("\u0000")) continue; // skip binary files
    const lines = text.split(/\r?\n/);
    let fileHash: string | null = null;
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i]!;
      const hay = options?.caseSensitive ? lineText : lineText.toLowerCase();
      if (hay.includes(needle)) {
        totalMatched += 1;
        if (rows.length < maxRows) {
          if (fileHash === null) {
            fileHash = sha256Text(text);
            documentHashes[source] = fileHash;
          }
          const trimmed = lineText.length > maxChars ? `${lineText.slice(0, maxChars - 1)}…` : lineText;
          rows.push({ source, line: i + 1, text: trimmed });
          handles.push(`ev:${options?.projectId ?? "project"}:${source}:${i + 1}-${i + 1}:${fileHash.slice(0, 12)}`);
        }
      }
    }
  }

  return {
    ok: true,
    result: {
      query: cleanQuery,
      rows,
      totalMatched,
      truncated: totalMatched > rows.length,
      documentHashes,
      handles,
    },
  };
}

export interface EvidenceCountResult {
  query: string;
  totalMatches: number;
  filesMatched: number;
  byFile: Array<{ source: string; count: number }>;
  truncated: boolean;
}

/** Bounded match counter across project documents/logs. */
export function countProjectEvidence(
  rootDir: string,
  query: string,
  options?: { subdir?: string; maxFiles?: number; caseSensitive?: boolean },
): { ok: true; result: EvidenceCountResult } | { ok: false; error: string } {
  const cleanQuery = query.trim();
  if (!cleanQuery) return { ok: false, error: "query is required" };
  const collected = collectCandidateFiles(rootDir, options?.subdir);
  if (!collected) return { ok: false, error: "Project folder is unavailable or outside root" };

  const maxFiles = Math.max(1, Math.min(100, options?.maxFiles ?? 30));
  const needle = options?.caseSensitive ? cleanQuery : cleanQuery.toLowerCase();
  const counts: Array<{ source: string; count: number }> = [];
  let totalMatches = 0;

  for (const full of collected.files) {
    let text: string;
    try { text = readFileSync(full, "utf8"); } catch { continue; }
    if (text.includes("\u0000")) continue;
    const hay = options?.caseSensitive ? text : text.toLowerCase();
    let idx = 0;
    let count = 0;
    while ((idx = hay.indexOf(needle, idx)) !== -1) {
      count += 1;
      idx += needle.length;
    }
    if (count > 0) {
      totalMatches += count;
      counts.push({ source: relative(collected.rootReal, full).replace(/\\/g, "/"), count });
    }
  }

  counts.sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));
  return {
    ok: true,
    result: {
      query: cleanQuery,
      totalMatches,
      filesMatched: counts.length,
      byFile: counts.slice(0, maxFiles),
      truncated: counts.length > maxFiles,
    },
  };
}

export interface EvidenceExcerptResult {
  source: string;
  documentHash: string;
  handle: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  rows: Array<{ line: number; text: string }>;
  truncated: boolean;
}

/** Bounded, root-confined line-range excerpt from one project document/log. */
export function excerptProjectEvidence(
  rootDir: string,
  relPath: string,
  startLine = 1,
  endLine = 80,
  options?: { maxLines?: number; maxChars?: number; excludeChecks?: boolean; excludedPaths?: readonly string[]; projectId?: string },
): { ok: true; result: EvidenceExcerptResult } | { ok: false; error: string } {
  if (!rootDir || !isAbsolute(rootDir) || !existsSync(rootDir)) {
    return { ok: false, error: "Project folder is unavailable" };
  }
  const cleanRel = relPath.trim();
  if (!cleanRel || isAbsolute(cleanRel) || cleanRel.includes("..")) {
    return { ok: false, error: "Invalid relative path" };
  }
  const rootReal = realpathSync(resolve(rootDir));
  const full = resolve(rootReal, cleanRel);
  if (!existsSync(full) || !isSafeRelativeFile(rootReal, full)) {
    return { ok: false, error: "File not found or not accessible inside project root" };
  }
  const source = relative(rootReal, full).replace(/\\/g, "/");
  const excludedSet = new Set((options?.excludedPaths ?? []).map((p) => p.replace(/\\/g, "/").trim()));
  if (excludedSet.has(source) || (options?.excludeChecks && LEARNER_CHECK_RE.test(source))) {
    return { ok: false, error: "Check or protected evaluation file is outside learner access" };
  }
  try {
    if (statSync(full).size > MAX_FILE_BYTES) return { ok: false, error: "File exceeds bounded excerpt size limit" };
  } catch {
    return { ok: false, error: "Could not stat file" };
  }

  const content = readFileSync(full, "utf8");
  if (content.includes("\u0000")) return { ok: false, error: "Binary files are not excerptable" };
  const documentHash = sha256Text(content);
  const allLines = content.split(/\r?\n/);
  const maxLines = Math.max(1, Math.min(200, options?.maxLines ?? 80));
  const maxChars = Math.max(40, Math.min(500, options?.maxChars ?? 280));
  const start = Math.max(1, Math.min(allLines.length, Math.round(startLine)));
  const requestedEnd = Math.max(start, Math.min(allLines.length, Math.round(endLine)));
  const clampedEnd = Math.min(requestedEnd, start + maxLines - 1);

  const rows: Array<{ line: number; text: string }> = [];
  for (let ln = start; ln <= clampedEnd; ln++) {
    const rawLine = allLines[ln - 1] ?? "";
    rows.push({ line: ln, text: rawLine.length > maxChars ? `${rawLine.slice(0, maxChars - 1)}…` : rawLine });
  }
  const handle = `ev:${options?.projectId ?? "project"}:${source}:${start}-${clampedEnd}:${documentHash.slice(0, 12)}`;
  return {
    ok: true,
    result: {
      source,
      documentHash,
      handle,
      startLine: start,
      endLine: clampedEnd,
      totalLines: allLines.length,
      rows,
      truncated: clampedEnd < requestedEnd,
    },
  };
}

/** Read-only worker tool descriptors registered on the host for bounded project evidence lookups. */
export const WORKER_EVIDENCE_TOOL_DEFS = [
  { name: "searchProjectEvidence", readOnly: true, description: "Search bounded project documents/logs for exact source paths, line numbers, hashes, and handles." },
  { name: "countProjectEvidence", readOnly: true, description: "Count matches across bounded project documents/logs without loading full files." },
  { name: "excerptProjectEvidence", readOnly: true, description: "Read a bounded line range with SHA-256 document hash and compaction-safe handle." },
] as const;

export type WorkerEvidenceToolName = (typeof WORKER_EVIDENCE_TOOL_DEFS)[number]["name"];

export interface HostEvidenceToolbox {
  tools: typeof WORKER_EVIDENCE_TOOL_DEFS;
  runTool(
    toolName: WorkerEvidenceToolName,
    args: { projectId?: string; query?: string; path?: string; subdir?: string; startLine?: number; endLine?: number; maxRows?: number; maxLines?: number },
  ): { ok: true; result: unknown } | { ok: false; code: "cross_project_denied" | "invalid_tool" | "access_denied" | "invalid_args"; error: string };
  resolveHandle(handle: string): { ok: true; result: EvidenceExcerptResult; unchanged: boolean } | { ok: false; code: string; error: string };
}

/** Host-enforced read-only evidence toolbox resolving project access strictly to `activeProjectId`. */
export function createHostEvidenceToolbox(config: {
  activeProjectId: string;
  allowedProjects: Readonly<Record<string, string>>;
  learnerMode?: boolean;
  excludedCheckPaths?: readonly string[];
}): HostEvidenceToolbox {
  const resolveProjectRoot = (requestedProjectId?: string): { ok: true; projectId: string; rootDir: string } | { ok: false; code: "cross_project_denied" | "access_denied"; error: string } => {
    const targetId = requestedProjectId?.trim() || config.activeProjectId;
    if (targetId !== config.activeProjectId) {
      return { ok: false, code: "cross_project_denied", error: `Cross-project lookup denied: active project is "${config.activeProjectId}", requested "${targetId}".` };
    }
    const rootDir = config.allowedProjects[targetId];
    if (!rootDir) {
      return { ok: false, code: "access_denied", error: `Project "${targetId}" is not authorized on this host.` };
    }
    return { ok: true, projectId: targetId, rootDir };
  };

  return {
    tools: WORKER_EVIDENCE_TOOL_DEFS,
    runTool(toolName, args) {
      const resolved = resolveProjectRoot(args.projectId);
      if (!resolved.ok) return resolved;
      const sharedOpts = {
        projectId: resolved.projectId,
        excludeChecks: config.learnerMode === true,
        excludedPaths: config.excludedCheckPaths,
      };
      if (toolName === "searchProjectEvidence") {
        const out = searchProjectEvidence(resolved.rootDir, args.query ?? "", {
          ...sharedOpts,
          subdir: args.subdir,
          maxRows: args.maxRows,
        });
        return out.ok ? out : { ok: false, code: "invalid_args", error: out.error };
      }
      if (toolName === "countProjectEvidence") {
        const out = countProjectEvidence(resolved.rootDir, args.query ?? "", {
          subdir: args.subdir,
        });
        return out.ok ? out : { ok: false, code: "invalid_args", error: out.error };
      }
      if (toolName === "excerptProjectEvidence") {
        const out = excerptProjectEvidence(resolved.rootDir, args.path ?? "", args.startLine, args.endLine, {
          ...sharedOpts,
          maxLines: args.maxLines,
        });
        return out.ok ? out : { ok: false, code: "access_denied", error: out.error };
      }
      return { ok: false, code: "invalid_tool", error: `Unknown evidence tool: ${String(toolName)}` };
    },
    resolveHandle(handle) {
      const m = /^ev:([^:]+):(.+):(\d+)-(\d+):([a-f0-9]{8,64})$/.exec(handle.trim());
      if (!m) return { ok: false, code: "invalid_handle", error: "Malformed evidence handle." };
      const [, projectId, relPath, sLine, eLine, expectedHashPrefix] = m;
      const resolved = resolveProjectRoot(projectId);
      if (!resolved.ok) return resolved;
      const out = excerptProjectEvidence(resolved.rootDir, relPath!, Number(sLine), Number(eLine), {
        projectId: resolved.projectId,
        excludeChecks: config.learnerMode === true,
        excludedPaths: config.excludedCheckPaths,
      });
      if (!out.ok) return { ok: false, code: "access_denied", error: out.error };
      return {
        ok: true,
        result: out.result,
        unchanged: out.result.documentHash.startsWith(expectedHashPrefix!),
      };
    },
  };
}
