// Which sessions belong in the Code tab (Emilio, 2026-12-01): chats with agents stay in Agents and never turn into Code
// projects on their own. A session is Code's when it was started from Code, or promoted to it from Agents.
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, normalize } from "node:path";
import { savedProjects } from "./projects.ts";

export type CodeThreads = { threads: string[]; seeded: boolean };
const file = (dataDir: string) => join(dataDir, "kerr", "code-threads.json");
const key = (path: string) => normalize(path).replace(/[\\/]+$/, "").toLowerCase();
/** Where Kerr makes its per-session copies of a repo; a session there was started from Code. */
export const worktreeRoot = (dataDir: string) => join(dataDir, "kerr", "worktrees");

type CachedCodeThreads = { mtimeMs: number; size: number; value: CodeThreads };
const cache = new Map<string, CachedCodeThreads>();
const MAX_CACHE = 32;

function remember(path: string, entry: CachedCodeThreads): void {
  cache.delete(path);
  cache.set(path, entry);
  while (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function readCodeThreads(dataDir: string): CodeThreads {
  const path = file(dataDir);
  try {
    const st = statSync(path);
    const hit = cache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      return { threads: [...hit.value.threads], seeded: hit.value.seeded };
    }
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<CodeThreads>;
    const value: CodeThreads = {
      threads: Array.isArray(raw.threads) ? raw.threads.filter((t): t is string => typeof t === "string") : [],
      seeded: raw.seeded === true,
    };
    remember(path, { mtimeMs: st.mtimeMs, size: st.size, value });
    return { threads: [...value.threads], seeded: value.seeded };
  } catch {
    cache.delete(path);
    return { threads: [], seeded: false };
  }
}

function write(dataDir: string, next: CodeThreads): CodeThreads {
  mkdirSync(join(dataDir, "kerr"), { recursive: true });
  const path = file(dataDir);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2));
  renameSync(tmp, path);
  try {
    const st = statSync(path);
    remember(path, { mtimeMs: st.mtimeMs, size: st.size, value: { threads: [...next.threads], seeded: next.seeded } });
  } catch {
    cache.delete(path);
  }
  return next;
}

export function markCodeThreads(dataDir: string, threadIds: readonly string[]): CodeThreads {
  const current = readCodeThreads(dataDir);
  const threads = [...current.threads];
  for (const id of threadIds) if (id && !threads.includes(id)) threads.push(id);
  return write(dataDir, { ...current, threads });
}

/** Once, on the first run of this version: sessions that already ran in a saved project or a Kerr worktree were Code's. */
export function seedCodeThreads(dataDir: string, sessions: readonly { threadId: string; cwd: string | null }[]): CodeThreads {
  const current = readCodeThreads(dataDir);
  if (current.seeded) return current;
  const projects = savedProjects(dataDir).map(key);
  const root = key(worktreeRoot(dataDir));
  const isCode = (cwd: string) => { const k = key(cwd); return projects.includes(k) || k.startsWith(`${root}/`) || k.startsWith(`${root}\\`); };
  const found = sessions.filter((s) => s.cwd && isCode(s.cwd)).map((s) => s.threadId);
  return write(dataDir, { threads: [...new Set([...current.threads, ...found])], seeded: true });
}
