// Deterministic content hashing for files (tracked, modified, deleted, and untracked outputs) and approved plans.
// Same-line-count edits ALWAYS produce a different digest so stale verification passes are invalidated reliably.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const DEFAULT_IGNORES = new Set([".git", "node_modules", ".next", "dist", "dist-server", "release"]);

export interface TreeHashResult {
  digest: string;
  fileCount: number;
  files: Array<{ path: string; sha256: string; bytes: number }>;
}

/**
 * Hashes every file's normalized relative path and raw bytes under `rootDir` (or a specific list of relative paths),
 * including additions, deletions, and untracked outputs.
 */
export function hashWorkspacePaths(
  rootDir: string,
  options: { paths?: readonly string[]; planSpec?: string; ignoreDirs?: ReadonlySet<string> } = {},
): TreeHashResult {
  const ignore = options.ignoreDirs ?? DEFAULT_IGNORES;
  const files: Array<{ path: string; sha256: string; bytes: number }> = [];

  const collectDir = (dir: string) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (ignore.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        collectDir(full);
      } else if (entry.isFile()) {
        const rel = relative(rootDir, full).split(sep).join("/");
        const buf = readFileSync(full);
        const sha = createHash("sha256").update(buf).digest("hex");
        files.push({ path: rel, sha256: sha, bytes: buf.byteLength });
      }
    }
  };

  if (options.paths && options.paths.length > 0) {
    const sorted = [...new Set(options.paths.map((p) => p.replace(/\\/g, "/")))].sort();
    for (const rel of sorted) {
      const full = join(rootDir, rel);
      if (!existsSync(full)) {
        files.push({ path: rel, sha256: "DELETED", bytes: 0 });
        continue;
      }
      const st = statSync(full);
      if (st.isDirectory()) {
        collectDir(full);
      } else {
        const buf = readFileSync(full);
        files.push({ path: rel, sha256: createHash("sha256").update(buf).digest("hex"), bytes: buf.byteLength });
      }
    }
  } else if (existsSync(rootDir)) {
    collectDir(rootDir);
  }

  files.sort((a, b) => a.path.localeCompare(b.path));
  const h = createHash("sha256");
  if (options.planSpec !== undefined) {
    h.update("PLAN\0");
    h.update(options.planSpec, "utf8");
    h.update("\0");
  }
  for (const file of files) {
    h.update(`${file.path}\0${file.bytes}\0${file.sha256}\n`, "utf8");
  }
  return {
    digest: h.digest("hex"),
    fileCount: files.length,
    files,
  };
}

export function hashStrings(parts: readonly (string | undefined | null)[]): string {
  const h = createHash("sha256");
  for (const part of parts) {
    h.update(part ?? "", "utf8");
    h.update("\0");
  }
  return h.digest("hex");
}
