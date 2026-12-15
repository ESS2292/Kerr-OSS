// Code tab sessions run in their own git worktree by default, like the Claude Code desktop and Codex apps: the repo's
// own checkout is never touched, and parallel sessions cannot step on each other. Worktrees live under Kerr's data
// folder (never inside the repo, so nothing is added to it and .gitignore is left alone), on a `kerr/<slug>-<id>` branch.
import { execFile } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, join, normalize } from "node:path";

type Entry = { repo: string; branch: string; createdAt: number };
type Index = Record<string, Entry>;
export type WorktreeResult = { ok: true; path: string; branch: string } | { ok: false; reason: string };

const indexFile = (dataDir: string) => join(dataDir, "kerr", "worktrees.json");
const key = (path: string) => normalize(path).replace(/[\\/]+$/, "");
const indexCache = new Map<string, { mtimeMs: number; size: number; value: Index }>();

function readIndex(dataDir: string): Index {
  const path = indexFile(dataDir);
  try {
    const st = statSync(path);
    const hit = indexCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return structuredClone(hit.value);
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Index;
    const value = parsed && typeof parsed === "object" ? parsed : {};
    indexCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, value });
    return structuredClone(value);
  } catch {
    indexCache.delete(path);
    return {};
  }
}

function writeIndex(dataDir: string, next: Index): void {
  mkdirSync(join(dataDir, "kerr"), { recursive: true });
  const path = indexFile(dataDir);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2));
  renameSync(tmp, path);
  try {
    const st = statSync(path);
    indexCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, value: structuredClone(next) });
  } catch {
    indexCache.delete(path);
  }
}

function git(cwd: string, args: string[], timeout = 60_000): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) =>
      resolve({ ok: !error, out: String(stdout).trim(), err: String(stderr).trim() || (error?.message ?? "") }));
  });
}

export function worktreeSlug(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return slug || "session";
}

/** The repo a Kerr worktree was made from, or null when Kerr did not make it. */
export function repoOfWorktree(dataDir: string, path: string): string | null {
  return readIndex(dataDir)[key(path)]?.repo ?? null;
}

/** Every worktree Kerr made, keyed by folder. */
export function listSessionWorktrees(dataDir: string): Record<string, Entry> {
  return readIndex(dataDir);
}

export async function createSessionWorktree(dataDir: string, repo: string, title: string, baseCommit?: string): Promise<WorktreeResult> {
  if (baseCommit !== undefined && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(baseCommit)) return { ok: false, reason: "Invalid pinned commit" };
  const top = await git(repo, ["rev-parse", "--show-toplevel"], 5000);
  if (!top.ok) return { ok: false, reason: "This folder is not a Git repo." };
  const head = await git(repo, ["rev-parse", "--verify", `${baseCommit ?? "HEAD"}^{commit}`], 5000);
  if (!head.ok) return { ok: false, reason: "This repo has no commit to copy yet." };
  const id = randomBytes(3).toString("hex");
  const slug = worktreeSlug(title);
  const branch = `kerr/${slug}-${id}`;
  const repoDir = `${worktreeSlug(basename(key(repo)))}-${createHash("sha256").update(key(repo)).digest("hex").slice(0, 8)}`;
  const path = join(dataDir, "kerr", "worktrees", repoDir, `${slug}-${id}`);
  mkdirSync(join(dataDir, "kerr", "worktrees", repoDir), { recursive: true });
  const add = await git(repo, ["worktree", "add", "-b", branch, path, head.out]);
  if (!add.ok) return { ok: false, reason: `Could not make a separate copy: ${add.err}` };
  const index = readIndex(dataDir);
  index[key(path)] = { repo, branch, createdAt: Date.now() };
  writeIndex(dataDir, index);
  return { ok: true, path, branch };
}

/** Removes a worktree Kerr made. Its branch and commits stay in the repo; uncommitted work needs `force`. */
export async function removeSessionWorktree(dataDir: string, path: string, opts: { force?: boolean } = {}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const index = readIndex(dataDir);
  const entry = index[key(path)];
  if (!entry) return { ok: false, reason: "Kerr did not create this folder." };
  // A copy whose folder was deleted by hand: tell git to forget it, then drop it from the list.
  if (!existsSync(path)) {
    await git(entry.repo, ["worktree", "prune"]);
    delete index[key(path)];
    writeIndex(dataDir, index);
    return { ok: true };
  }
  if (!opts.force) {
    const status = await git(path, ["status", "--porcelain"], 10_000);
    if (status.ok && status.out) return { ok: false, reason: "This copy has changes that are not committed. Commit them or remove it anyway." };
  }
  const removed = await git(entry.repo, ["worktree", "remove", ...(opts.force ? ["--force"] : []), path]);
  if (!removed.ok) return { ok: false, reason: `Could not remove the copy: ${removed.err}` };
  delete index[key(path)];
  writeIndex(dataDir, index);
  return { ok: true };
}

export type WorktreeInfo = { path: string; repo: string; branch: string; createdAt: number; exists: boolean; dirty: boolean; bytes: number };

/** Size of a folder, skipping `.git` and `node_modules`, stopping after `limit` entries so a huge copy cannot stall the list. */
async function folderBytes(dir: string, limit = 50_000): Promise<number> {
  let total = 0, seen = 0;
  const stack = [dir];
  const files: string[] = [];
  const flush = async () => {
    if (!files.length) return;
    const batch = files.splice(0, files.length);
    const sizes = await Promise.all(batch.map((p) => stat(p).then((s) => s.size, () => 0)));
    for (const s of sizes) total += s;
  };
  while (stack.length && seen < limit) {
    const at = stack.pop()!;
    let entries: import("node:fs").Dirent[];
    try { entries = await readdir(at, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (++seen > limit) break;
      if (e.name === ".git" || e.name === "node_modules") continue;
      const full = join(at, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) {
        files.push(full);
        if (files.length >= 32) await flush();
      }
    }
  }
  await flush();
  return total;
}

/** Every copy Kerr made, for the Worktrees settings page. */
export async function describeWorktrees(dataDir: string): Promise<WorktreeInfo[]> {
  const index = readIndex(dataDir);
  return Promise.all(Object.entries(index).map(async ([path, e]) => {
    const exists = existsSync(path);
    const [dirty, bytes] = exists
      ? await Promise.all([git(path, ["status", "--porcelain"], 10_000).then((r) => r.out !== ""), folderBytes(path)])
      : [false, 0];
    return { path, repo: e.repo, branch: e.branch, createdAt: e.createdAt, exists, dirty, bytes };
  }));
}
