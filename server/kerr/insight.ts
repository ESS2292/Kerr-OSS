// Read-only git readings behind Kerr's visual features: the branch map (recent commits with parents, branches and the
// worktrees on them), the repo atlas (each folder's size and how much changed this week, and by which model), and the
// day recap (commits and lines changed since midnight). Nothing here writes; every call is a short git read with a timeout.
import { execFile } from "node:child_process";

function git(cwd: string, args: string[], timeout = 20_000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (error, stdout) =>
      resolve(error ? null : String(stdout)));
  });
}

// ---------- branch map ----------

export type GraphCommit = { sha: string; parents: string[]; subject: string; at: number; author: string; refs: string[] };
export type GraphBranch = { name: string; sha: string; current: boolean; worktree: string | null; ahead: number; behind: number };
export type BranchGraph = { commits: GraphCommit[]; branches: GraphBranch[]; base: string | null };

const SEP = "\u001f";

export function parseLog(text: string): GraphCommit[] {
  return text.split("\u001e").map((rec) => rec.trim()).filter(Boolean).map((rec) => {
    const [sha = "", parents = "", subject = "", at = "0", author = "", refs = ""] = rec.split(SEP);
    return {
      sha, parents: parents.split(" ").filter(Boolean), subject, at: Number(at) * 1000, author,
      refs: refs.split(",").map((r) => r.trim().replace(/^HEAD -> /, "")).filter((r) => r && r !== "HEAD" && !r.startsWith("tag:")),
    };
  });
}

export function parseWorktrees(porcelain: string): Map<string, string> {
  const byBranch = new Map<string, string>();
  let path: string | null = null;
  for (const line of porcelain.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) path = line.slice(9).trim();
    else if (line.startsWith("branch ") && path) byBranch.set(line.slice(7).trim().replace(/^refs\/heads\//, ""), path);
  }
  return byBranch;
}

export async function branchGraph(cwd: string, limit = 80): Promise<BranchGraph | null> {
  const log = await git(cwd, ["log", "--branches", "--topo-order", `-n${Math.min(200, Math.max(10, limit))}`, `--format=%H${SEP}%P${SEP}%s${SEP}%ct${SEP}%an${SEP}%D\u001e`]);
  if (log === null) return null;
  const [heads, current, worktrees] = await Promise.all([
    git(cwd, ["for-each-ref", "--sort=-committerdate", "--count=24", "--format=%(refname:short) %(objectname)", "refs/heads"]),
    git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
    git(cwd, ["worktree", "list", "--porcelain"]),
  ]);
  const names = (heads ?? "").split(/\r?\n/).map((l) => l.trim().split(" ")).filter((p) => p.length === 2 && p[0]);
  // Resolve base branch (main, master, origin/main, origin/master) in ONE git call instead of 4.
  const candidates = ["main", "master", "origin/main", "origin/master"];
  const baseRefs = await git(cwd, ["for-each-ref", "--format=%(refname)", "refs/heads/main", "refs/heads/master", "refs/remotes/origin/main", "refs/remotes/origin/master"], 5_000);
  const refSet = new Set((baseRefs ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
  const base = candidates.find((c) => refSet.has(c.includes("/") ? `refs/remotes/${c}` : `refs/heads/${c}`)) ?? null;
  const wt = parseWorktrees(worktrees ?? "");
  const branches: GraphBranch[] = await Promise.all(names.map(async ([name, sha]) => {
    let ahead = 0; let behind = 0;
    if (base && name !== base) {
      const counts = await git(cwd, ["rev-list", "--left-right", "--count", `${name}...${base}`], 8_000);
      const [a, b] = (counts ?? "0 0").trim().split(/\s+/).map(Number);
      ahead = a || 0; behind = b || 0;
    }
    return { name: name!, sha: sha!, current: name === current?.trim(), worktree: wt.get(name!) ?? null, ahead, behind };
  }));
  return { commits: parseLog(log), branches, base };
}

// ---------- repo atlas ----------

export type AtlasFolder = { path: string; bytes: number; files: number; churn: number; byAuthor: Record<string, number> };

/** Groups files into folders two levels deep ("src/components"); files at the root count as ".". */
export function folderOf(file: string, depth = 2): string {
  const parts = file.split("/");
  if (parts.length === 1) return ".";
  return parts.slice(0, Math.min(depth, parts.length - 1)).join("/");
}

/** Who wrote a commit, by model where the commit says (a Co-Authored-By trailer naming a model), else the author. */
export function modelOfCommit(author: string, body: string): string {
  const co = /Co-Authored-By:\s*([^<\n]+)</i.exec(body)?.[1]?.trim();
  return co || author || "unknown";
}

export function parseChurn(text: string): { folder: string; lines: number; who: string }[] {
  const out: { folder: string; lines: number; who: string }[] = [];
  for (const block of text.split("\u001e")) {
    const [head, ...rest] = block.split("\u001d");
    if (!head?.trim()) continue;
    const [author = "", body = ""] = head.split(SEP);
    const who = modelOfCommit(author.trim(), body);
    for (const line of rest.join("").split(/\r?\n/)) {
      const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line.trim());
      if (!m) continue;
      const lines = (m[1] === "-" ? 0 : Number(m[1])) + (m[2] === "-" ? 0 : Number(m[2]));
      out.push({ folder: folderOf(m[3]!.replace(/\{.* => (.*)\}/, "$1")), lines, who });
    }
  }
  return out;
}

export async function repoAtlas(cwd: string): Promise<AtlasFolder[] | null> {
  const files = await git(cwd, ["ls-files", "-z", "--format=%(objectsize) %(path)"]) ?? await git(cwd, ["ls-files", "-z"]);
  if (files === null) return null;
  const folders = new Map<string, AtlasFolder>();
  const at = (path: string) => { let f = folders.get(path); if (!f) { f = { path, bytes: 0, files: 0, churn: 0, byAuthor: {} }; folders.set(path, f); } return f; };
  for (const entry of files.split("\0")) {
    if (!entry) continue;
    const m = /^(\d+) (.+)$/.exec(entry);
    const file = m ? m[2]! : entry;
    if (/(^|\/)(node_modules|dist|build|release|\.git)\//.test(file)) continue;
    const f = at(folderOf(file));
    f.files++;
    f.bytes += m ? Number(m[1]) : 1000;
  }
  const log = await git(cwd, ["log", "--since=7.days", "--numstat", `--format=\u001e%an${SEP}%b\u001d`]);
  for (const c of parseChurn(log ?? "")) {
    const f = folders.get(c.folder);
    if (!f) continue;
    f.churn += c.lines;
    f.byAuthor[c.who] = (f.byAuthor[c.who] ?? 0) + c.lines;
  }
  return [...folders.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 60);
}

// ---------- day recap ----------

export type DayStats = { commits: number; added: number; removed: number; files: number };

export function parseShortstat(text: string): DayStats {
  const stats: DayStats = { commits: 0, added: 0, removed: 0, files: 0 };
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("commit ")) { stats.commits++; continue; }
    const files = /(\d+) files? changed/.exec(line);
    if (!files) continue;
    stats.files += Number(files[1]);
    stats.added += Number(/(\d+) insertions?/.exec(line)?.[1] ?? 0);
    stats.removed += Number(/(\d+) deletions?/.exec(line)?.[1] ?? 0);
  }
  return stats;
}

export async function dayStats(cwd: string, since: string): Promise<DayStats | null> {
  const text = await git(cwd, ["log", "--branches", `--since=${since}`, "--shortstat", "--format=commit %H"]);
  return text === null ? null : parseShortstat(text);
}
