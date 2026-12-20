// Code tab projects: folders Kerr saved plus folders sessions already run in, each with its branch and dirty state.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, normalize } from "node:path";
import { listSessionWorktrees } from "./worktrees.ts";
import { DATA_DIR } from "../config.ts";

/** `worktrees`: session copies Kerr made of this repo; sessions running in them belong to this project. */
export type Project = { path: string; name: string; branch: string | null; dirty: boolean | null; git: boolean; scratch?: boolean; worktrees?: { path: string; branch: string }[] };
type Saved = { saved: string[]; hidden: string[] };

const file = (dataDir: string) => join(dataDir, "kerr", "projects.json");
const key = (path: string) => normalize(path).replace(/[\\/]+$/, "");
const savedCache = new Map<string, { mtimeMs: number; size: number; value: Saved }>();

function readSaved(dataDir: string): Saved {
  const path = file(dataDir);
  try {
    const st = statSync(path);
    const hit = savedCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      return { saved: [...hit.value.saved], hidden: [...hit.value.hidden] };
    }
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<Saved>;
    const value: Saved = { saved: Array.isArray(raw.saved) ? raw.saved : [], hidden: Array.isArray(raw.hidden) ? raw.hidden : [] };
    savedCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, value });
    return { saved: [...value.saved], hidden: [...value.hidden] };
  } catch {
    savedCache.delete(path);
    return { saved: [], hidden: [] };
  }
}

/** Folders the person saved as projects. */
export const savedProjects = (dataDir: string): string[] => readSaved(dataDir).saved;

function writeSaved(dataDir: string, next: Saved): void {
  mkdirSync(join(dataDir, "kerr"), { recursive: true });
  const path = file(dataDir);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2));
  renameSync(tmp, path);
  try {
    const st = statSync(path);
    savedCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, value: { saved: [...next.saved], hidden: [...next.hidden] } });
  } catch {
    savedCache.delete(path);
  }
}

let gitMissing = false;
function git(cwd: string, args: string[]): Promise<string | null> {
  if (gitMissing) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout: 3000, windowsHide: true }, (error, stdout) => {
      if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") gitMissing = true;
      resolve(error ? null : stdout);
    });
  });
}

/** Without a git program, a folder with .git still shows its branch, read from .git/HEAD; dirty is then unknown. */
function branchFromHead(path: string): string | null {
  try {
    const head = readFileSync(join(path, ".git", "HEAD"), "utf8").trim();
    return head.startsWith("ref: refs/heads/") ? head.slice("ref: refs/heads/".length) : head.slice(0, 7);
  } catch {
    return null;
  }
}

const PROJECT_STATE_TTL_MS = 10_000;
const pendingState = new Map<string, Promise<Project>>();
const stateCache = new Map<string, { at: number; value: Project }>();

/** For tests: pretend the git program is (not) installed. */
export function setGitMissingForTests(missing: boolean): void { gitMissing = missing; pendingState.clear(); stateCache.clear(); }

export function scratchWorkspaceRoot(dataDir: string = DATA_DIR): string {
  return join(dataDir, "kerr", "scratch");
}

export function isScratchWorkspace(path: string, dataDir: string = DATA_DIR): boolean {
  const own = normalize(path).toLowerCase();
  const root = normalize(scratchWorkspaceRoot(dataDir)).toLowerCase();
  return own.startsWith(root + "\\") || own.startsWith(root + "/");
}

/** An agent's private folder lives under Kerr's data folder and is named by an id nobody should have to read. */
export function projectDisplayName(path: string, dataDir: string = DATA_DIR): string {
  const own = normalize(path).toLowerCase();
  for (const kind of ["workspaces", "task-workspaces"]) {
    const root = normalize(join(dataDir, kind)).toLowerCase();
    if (own.startsWith(root + "\\") || own.startsWith(root + "/")) return "Agent's own folder";
  }
  if (isScratchWorkspace(path, dataDir)) {
    const base = basename(key(path));
    return base ? `Scratch · ${base}` : "Scratch";
  }
  return basename(key(path)) || path;
}

async function computeProjectState(path: string): Promise<Project> {
  const name = projectDisplayName(path);
  const status = await git(path, ["status", "--porcelain=v2", "--branch"]);
  if (status === null) {
    const fromHead = gitMissing ? branchFromHead(path) : null;
    return fromHead ? { path, name, branch: fromHead, dirty: null, git: true } : { path, name, branch: null, dirty: null, git: false };
  }
  let branch = "HEAD";
  let dirty = false;
  for (const line of status.split("\n")) {
    if (line.startsWith("# branch.head ")) {
      const head = line.slice("# branch.head ".length).trim();
      branch = head === "(detached)" ? "HEAD" : head;
    } else if (line && !line.startsWith("#")) dirty = true;
  }
  return { path, name, branch, dirty, git: true };
}

export function projectState(path: string, fresh = false): Promise<Project> {
  const k = key(path);
  if (!fresh) {
    const hit = stateCache.get(k);
    if (hit && Date.now() - hit.at < PROJECT_STATE_TTL_MS) return Promise.resolve(hit.value);
  }
  const inflight = pendingState.get(k);
  if (inflight) return inflight;
  const req = computeProjectState(path).then((value) => {
    stateCache.set(k, { at: Date.now(), value });
    if (stateCache.size > 128) stateCache.delete(stateCache.keys().next().value!);
    return value;
  }).finally(() => { if (pendingState.get(k) === req) pendingState.delete(k); });
  pendingState.set(k, req);
  return req;
}

const isDir = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };

export async function listProjects(dataDir: string, taskCwds: string[]): Promise<Project[]> {
  const { saved, hidden } = readSaved(dataDir);
  const hiddenKeys = new Set(hidden.map(key));
  const savedKeys = new Set(saved.map(key));
  const seen = new Map<string, string>();
  const worktrees = listSessionWorktrees(dataDir);
  const repoOf = (path: string) => worktrees[key(path)]?.repo ?? path;
  for (const raw of [...saved, ...taskCwds]) {
    if (!raw || !isAbsolute(raw)) continue;
    const path = repoOf(raw);
    const k = key(path);
    if (seen.has(k) || (hiddenKeys.has(k) && !savedKeys.has(k))) continue;
    if (!isDir(path)) continue;
    seen.set(k, path);
  }
  const projects = await Promise.all([...seen.values()].map(async (path) => {
    const state = await projectState(path);
    const scratch = isScratchWorkspace(path, dataDir);
    const copies = Object.entries(worktrees).filter(([, e]) => key(e.repo) === key(path) && isDir(e.repo)).map(([wt, e]) => ({ path: wt, branch: e.branch })).filter((w) => isDir(w.path));
    return {
      ...state,
      ...(scratch ? { name: projectDisplayName(path, dataDir), scratch: true } : {}),
      ...(copies.length ? { worktrees: copies } : {}),
    };
  }));
  return projects.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
}

export function addProject(dataDir: string, path: string): { ok: true } | { ok: false; error: string } {
  if (!isAbsolute(path)) return { ok: false, error: "Use a full folder path" };
  if (!existsSync(path) || !isDir(path)) return { ok: false, error: "That folder does not exist" };
  const current = readSaved(dataDir);
  const k = key(path);
  writeSaved(dataDir, {
    saved: current.saved.some((p) => key(p) === k) ? current.saved : [...current.saved, path],
    hidden: current.hidden.filter((p) => key(p) !== k),
  });
  return { ok: true };
}

/** Creates an isolated zero-repo ("No project") scratch workspace inside Kerr's data directory and registers it. */
export function createScratchWorkspace(dataDir: string, label?: string): { ok: true; path: string; name: string } {
  const slug = (label ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  const suffix = Math.random().toString(36).slice(2, 6);
  const dirName = slug ? `${slug}-${stamp}-${suffix}` : `scratch-${stamp}-${suffix}`;
  const dir = join(scratchWorkspaceRoot(dataDir), dirName);
  mkdirSync(dir, { recursive: true });
  addProject(dataDir, dir);
  return { ok: true, path: dir, name: projectDisplayName(dir, dataDir) };
}

/** Hides a project from the sidebar. Nothing on disk is touched. */
export function removeProject(dataDir: string, path: string): void {
  const current = readSaved(dataDir);
  const k = key(path);
  writeSaved(dataDir, {
    saved: current.saved.filter((p) => key(p) !== k),
    hidden: current.hidden.some((p) => key(p) === k) ? current.hidden : [...current.hidden, path],
  });
}

const SKIP = new Set([".git", "node_modules", "dist", "build", ".next", "target", ".venv", "__pycache__", ".kerr"]);
const FILES_TTL_MS = 15_000;
const filesCache = new Map<string, { at: number; files: string[] }>();
const filesInflight = new Map<string, Promise<string[]>>();

/** Files for @ completion, relative with forward slashes: git's list (tracked plus untracked, ignoring .gitignore'd)
 * when the folder is a repo, else a bounded walk that skips build and dependency folders. Cached briefly per folder. */
export async function listProjectFiles(path: string, limit = 20_000): Promise<string[]> {
  const cacheKey = `${key(path)}::${limit}`;
  const hit = filesCache.get(cacheKey);
  if (hit && Date.now() - hit.at < FILES_TTL_MS) return hit.files;
  const inflight = filesInflight.get(cacheKey);
  if (inflight) return inflight;
  const run = (async () => {
    const listed = await git(path, ["ls-files", "--cached", "--others", "--exclude-standard"]);
    let out: string[];
    if (listed !== null) {
      out = listed.split("\n").filter(Boolean).slice(0, limit);
    } else {
      out = [];
      const walk = (dir: string, rel: string, depth: number) => {
        if (depth > 8 || out.length >= limit) return;
        let entries: import("node:fs").Dirent[];
        try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
          if (out.length >= limit) return;
          const next = rel ? `${rel}/${entry.name}` : entry.name;
          if (entry.isDirectory()) { if (!SKIP.has(entry.name)) walk(join(dir, entry.name), next, depth + 1); }
          else if (entry.isFile()) out.push(next);
        }
      };
      walk(path, "", 0);
    }
    if (filesCache.size >= 32) {
      const oldest = filesCache.keys().next().value;
      if (oldest !== undefined) filesCache.delete(oldest);
    }
    filesCache.set(cacheKey, { at: Date.now(), files: out });
    return out;
  })().finally(() => {
    if (filesInflight.get(cacheKey) === run) filesInflight.delete(cacheKey);
  });
  filesInflight.set(cacheKey, run);
  return run;
}
