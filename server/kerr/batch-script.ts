// Sandboxed Programmatic Tool Calling (PTC) batch script runner for read-only codebase inspection.
// Runs a short JS snippet inside Node's `vm` with ZERO access to fs/net/process/require, exposing only
// four workspace-jailed primitives (readFile, listDir, grep, stat) so models can batch dozens of file
// searches and reads in one turn without flooding context with raw logs.
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import vm from "node:vm";

export interface BatchScriptResult {
  ok: boolean;
  output?: unknown;
  error?: string;
  durationMs: number;
  truncated?: boolean;
}

const MAX_TIMEOUT_MS = 5_000;
const MAX_OUTPUT_BYTES = 32_768;
const MAX_FILE_BYTES = 256 * 1024;
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "dist-server", "build", ".next", ".venv", "venv", "coverage"]);
const SECRET_FILE_RE = /^(?:\.env(?:\..+)?|config\.json|.*\.(?:pem|key|p12|pfx|jks))$/i;

function safeResolve(rootReal: string, relPath: string): string {
  if (typeof relPath !== "string" || !relPath.trim()) throw new Error("path is required");
  if (isAbsolute(relPath)) throw new Error("absolute paths are not allowed");
  const candidate = resolve(rootReal, relPath);
  const rel = relative(rootReal, candidate);
  if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("path escapes workspace");
  const real = realpathSync(candidate);
  const realRel = relative(rootReal, real);
  if (realRel.startsWith("..") || isAbsolute(realRel)) throw new Error("symlink escapes workspace");
  const name = basename(real);
  if (SECRET_FILE_RE.test(name)) throw new Error("access to secret/config files is blocked");
  for (const part of realRel.split(sep)) {
    if (part === ".git") throw new Error("access to .git is blocked");
  }
  return real;
}

export function runBatchScript(cwd: string, code: string, timeoutMs = MAX_TIMEOUT_MS): BatchScriptResult {
  const startedAt = Date.now();
  if (!cwd || !isAbsolute(cwd)) return { ok: false, error: "absolute cwd is required", durationMs: 0 };
  if (typeof code !== "string" || !code.trim()) return { ok: false, error: "code is required", durationMs: 0 };
  let rootReal: string;
  try {
    rootReal = realpathSync(cwd);
  } catch {
    return { ok: false, error: "workspace folder not found", durationMs: Date.now() - startedAt };
  }

  const readFile = (relPath: string, maxLines = 200): string => {
    const file = safeResolve(rootReal, relPath);
    const st = lstatSync(file);
    if (!st.isFile()) throw new Error("not a file");
    if (st.size > MAX_FILE_BYTES) throw new Error("file exceeds 256 KB limit");
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    const cap = Math.max(1, Math.min(1_000, Math.floor(maxLines)));
    return lines.slice(0, cap).join("\n");
  };

  const listDir = (relPath = "."): Array<{ name: string; type: "file" | "dir" }> => {
    const dir = relPath === "." ? rootReal : safeResolve(rootReal, relPath);
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => !SKIP_DIRS.has(d.name) && !SECRET_FILE_RE.test(d.name))
      .slice(0, 200)
      .map((d) => ({ name: d.name, type: d.isDirectory() ? "dir" : "file" }));
  };

  const stat = (relPath: string): { size: number; isDir: boolean; mtimeMs: number } | null => {
    try {
      const target = safeResolve(rootReal, relPath);
      const st = lstatSync(target);
      return { size: st.size, isDir: st.isDirectory(), mtimeMs: st.mtimeMs };
    } catch {
      return null;
    }
  };

  const grep = (pattern: string, relDir = ".", maxHits = 40): Array<{ file: string; line: number; text: string }> => {
    if (typeof pattern !== "string" || !pattern) throw new Error("pattern is required");
    const re = new RegExp(pattern, "i");
    const startDir = relDir === "." ? rootReal : safeResolve(rootReal, relDir);
    const hits: Array<{ file: string; line: number; text: string }> = [];
    const cap = Math.max(1, Math.min(100, Math.floor(maxHits)));
    let scanned = 0;

    const walk = (dir: string) => {
      if (hits.length >= cap || scanned > 400) return;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (hits.length >= cap || scanned > 400) return;
        if (SKIP_DIRS.has(entry.name) || SECRET_FILE_RE.test(entry.name)) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        if (!entry.isFile()) continue;
        scanned++;
        try {
          const st = lstatSync(full);
          if (st.size > MAX_FILE_BYTES) continue;
          const relFile = relative(rootReal, full).replace(/\\/g, "/");
          const lines = readFileSync(full, "utf8").split(/\r?\n/);
          for (let i = 0; i < lines.length && hits.length < cap; i++) {
            if (re.test(lines[i]!)) {
              hits.push({ file: relFile, line: i + 1, text: lines[i]!.trim().slice(0, 200) });
            }
          }
        } catch {}
      }
    };
    walk(startDir);
    return hits;
  };

  const sandbox = vm.createContext(Object.freeze({
    readFile,
    listDir,
    grep,
    stat,
    JSON,
    Math,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Map,
    Set,
  }), { codeGeneration: { strings: false, wasm: false } });

  try {
    const script = new vm.Script(`(() => {\n${code}\n})()`, { filename: "kerr-batch-script.js" });
    const rawOut = script.runInContext(sandbox, { timeout: Math.min(timeoutMs, MAX_TIMEOUT_MS) });
    const jsonText = JSON.stringify(rawOut ?? null);
    if (Buffer.byteLength(jsonText, "utf8") > MAX_OUTPUT_BYTES) {
      return {
        ok: true,
        output: `${jsonText.slice(0, MAX_OUTPUT_BYTES - 32)}…`,
        truncated: true,
        durationMs: Date.now() - startedAt,
      };
    }
    return { ok: true, output: rawOut ?? null, durationMs: Date.now() - startedAt };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - startedAt,
    };
  }
}
