// Built-in git for Code sessions, styled after the Claude Code desktop and Codex apps: commit, push the branch, open a
// pull request and follow its status. Git runs with the person's own git setup (their credential helper pushes);
// GitHub calls use the server's GitHub sign-in (server/github/token.ts), never put in a route's answer.
// Pushing the repo's default branch is refused unless the caller passes allowDefault (the UI asks first).
import { execFile } from "node:child_process";
import { githubRepoOf } from "../github/git-repos.ts";

export type GitStatus = {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  changed: number;
  defaultBranch: string | null;
  github: string | null;
  head: string | null;
};
export type PrSummary = { number: number; url: string; state: "open" | "merged" | "closed"; draft: boolean; checks: "passing" | "failing" | "pending" | "none" };
export type Result<T = object> = ({ ok: true } & T) | { ok: false; reason: string };
export type GithubDeps = { token: () => Promise<string | null>; fetch: typeof fetch };

function git(cwd: string, args: string[], timeout = 60_000): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (error, stdout, stderr) =>
      resolve({ ok: !error, out: String(stdout).trim(), err: (String(stderr).trim() || error?.message) ?? "" }));
  });
}

const GIT_STATUS_TTL_MS = 5_000;
const REMOTE_META_TTL_MS = 5 * 60_000;
const gitStatusCache = new Map<string, { at: number; value: GitStatus | null }>();
const gitStatusInflight = new Map<string, Promise<GitStatus | null>>();
const remoteMetaCache = new Map<string, { at: number; defaultBranch: string | null; github: string | null }>();

export function invalidateGitStatus(cwd?: string): void {
  if (!cwd) {
    gitStatusCache.clear();
    remoteMetaCache.clear();
    return;
  }
  gitStatusCache.delete(cwd);
  remoteMetaCache.delete(cwd);
}

async function readRemoteMeta(cwd: string, fresh: boolean): Promise<{ defaultBranch: string | null; github: string | null }> {
  if (!fresh) {
    const hit = remoteMetaCache.get(cwd);
    if (hit && Date.now() - hit.at < REMOTE_META_TTL_MS) return { defaultBranch: hit.defaultBranch, github: hit.github };
  }
  const [origin, remote] = await Promise.all([
    git(cwd, ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"], 5000),
    git(cwd, ["remote", "get-url", "origin"], 5000),
  ]);
  const meta = {
    defaultBranch: origin.ok && origin.out ? origin.out.replace(/^origin\//, "") : null,
    github: remote.ok ? githubRepoOf(remote.out) : null,
  };
  remoteMetaCache.delete(cwd);
  remoteMetaCache.set(cwd, { at: Date.now(), ...meta });
  if (remoteMetaCache.size > 64) remoteMetaCache.delete(remoteMetaCache.keys().next().value!);
  return meta;
}

async function computeGitStatus(cwd: string, fresh: boolean): Promise<GitStatus | null> {
  // porcelain=v2 --branch returns branch, head oid, upstream, ahead/behind, and dirty files in ONE git spawn;
  // stable remote metadata (origin/HEAD + github URL) is cached for 5m to avoid 2 extra git.exe spawns every 5s.
  const porcelain = await git(cwd, ["status", "--porcelain=v2", "--branch"], 10_000);
  if (!porcelain.ok) return null;
  const meta = await readRemoteMeta(cwd, fresh);
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  let changed = 0;
  let head: string | null = null;
  for (const line of porcelain.out.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith("# branch.oid ")) {
      const oid = line.slice("# branch.oid ".length).trim();
      head = oid && oid !== "(initial)" ? oid : null;
    } else if (line.startsWith("# branch.head ")) {
      const b = line.slice("# branch.head ".length).trim();
      branch = b && b !== "(detached)" ? b : null;
    } else if (line.startsWith("# branch.upstream ")) {
      upstream = line.slice("# branch.upstream ".length).trim() || null;
    } else if (line.startsWith("# branch.ab ")) {
      const m = /\+(\d+)\s+-(\d+)/.exec(line);
      if (m) { ahead = Number(m[1]) || 0; behind = Number(m[2]) || 0; }
    } else if (!line.startsWith("#")) {
      changed++;
    }
  }
  return {
    branch,
    upstream,
    ahead,
    behind,
    changed,
    defaultBranch: meta.defaultBranch,
    github: meta.github,
    head,
  };
}

export async function gitStatus(cwd: string, fresh = false): Promise<GitStatus | null> {
  if (!fresh) {
    const hit = gitStatusCache.get(cwd);
    if (hit && Date.now() - hit.at < GIT_STATUS_TTL_MS) return hit.value;
    const inflight = gitStatusInflight.get(cwd);
    if (inflight) return inflight;
  }
  const req = computeGitStatus(cwd, fresh).then((value) => {
    gitStatusCache.set(cwd, { at: Date.now(), value });
    if (gitStatusCache.size > 64) gitStatusCache.delete(gitStatusCache.keys().next().value!);
    return value;
  }).finally(() => {
    if (gitStatusInflight.get(cwd) === req) gitStatusInflight.delete(cwd);
  });
  gitStatusInflight.set(cwd, req);
  return req;
}

const isDefault = (s: GitStatus) => s.branch !== null && (s.branch === s.defaultBranch || (s.defaultBranch === null && /^(main|master)$/.test(s.branch)));

/** Stages everything in the folder and commits it. */
export async function commitAll(cwd: string, message: string): Promise<Result<{ hash: string }>> {
  const text = message.trim();
  if (!text) return { ok: false, reason: "Write a commit message first." };
  const status = await gitStatus(cwd, true);
  if (!status) return { ok: false, reason: "Not a git repo." };
  if (status.changed === 0) return { ok: false, reason: "Nothing to commit." };
  const add = await git(cwd, ["add", "-A"]);
  if (!add.ok) return { ok: false, reason: add.err };
  const commit = await git(cwd, ["commit", "-m", text]);
  if (!commit.ok) return { ok: false, reason: commit.err };
  invalidateGitStatus(cwd);
  const hash = await git(cwd, ["rev-parse", "--short", "HEAD"], 5000);
  return { ok: true, hash: hash.out };
}

export async function pushBranch(cwd: string, opts: { allowDefault?: boolean } = {}): Promise<Result<{ branch: string }>> {
  const status = await gitStatus(cwd, true);
  if (!status?.branch) return { ok: false, reason: "Not on a branch." };
  if (isDefault(status) && !opts.allowDefault) return { ok: false, reason: `This is ${status.branch}, the repo's main branch. Pushing it needs your OK.` };
  const remote = await git(cwd, ["remote"], 5000);
  if (!remote.out.split("\n").includes("origin")) return { ok: false, reason: "This repo has no origin remote to push to." };
  const pushed = await git(cwd, ["push", "-u", "origin", status.branch], 120_000);
  if (pushed.ok) invalidateGitStatus(cwd);
  return pushed.ok ? { ok: true, branch: status.branch } : { ok: false, reason: pushed.err };
}

async function gh<T>(deps: GithubDeps, path: string, init?: RequestInit): Promise<{ ok: true; body: T } | { ok: false; status: number; reason: string }> {
  const token = await deps.token();
  if (!token) return { ok: false, status: 401, reason: "Connect GitHub in the Fuel tab first." };
  const res = await deps.fetch(`https://api.github.com${path}`, {
    ...init,
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28", "content-type": "application/json", "user-agent": "Kerr" },
  });
  const body = await res.json().catch(() => ({})) as T & { message?: string };
  return res.ok ? { ok: true, body } : { ok: false, status: res.status, reason: (body as { message?: string }).message ?? `GitHub answered ${res.status}` };
}

type GhPull = { number: number; html_url: string; state: "open" | "closed"; merged_at: string | null; draft?: boolean; head: { sha: string } };

async function checksOf(deps: GithubDeps, repo: string, sha: string): Promise<PrSummary["checks"]> {
  const runs = await gh<{ check_runs: { status: string; conclusion: string | null }[] }>(deps, `/repos/${repo}/commits/${sha}/check-runs?per_page=100`);
  if (!runs.ok || runs.body.check_runs.length === 0) return "none";
  const list = runs.body.check_runs;
  if (list.some((r) => r.status !== "completed")) return "pending";
  return list.every((r) => ["success", "neutral", "skipped"].includes(r.conclusion ?? "")) ? "passing" : "failing";
}

const summary = (p: GhPull, checks: PrSummary["checks"]): PrSummary => ({
  number: p.number, url: p.html_url, state: p.merged_at ? "merged" : p.state, draft: Boolean(p.draft), checks,
});

/** The newest pull request for this folder's branch, or null when there is none (or no GitHub remote). */
export async function prFor(cwd: string, deps: GithubDeps, knownStatus?: GitStatus | null): Promise<PrSummary | null> {
  const status = knownStatus !== undefined ? knownStatus : await gitStatus(cwd);
  if (!status?.github || !status.branch) return null;
  const [owner] = status.github.split("/");
  const pulls = await gh<GhPull[]>(deps, `/repos/${status.github}/pulls?state=all&head=${encodeURIComponent(`${owner}:${status.branch}`)}&per_page=1`);
  if (!pulls.ok || pulls.body.length === 0) return null;
  const pr = pulls.body[0]!;
  return summary(pr, pr.state === "open" ? await checksOf(deps, status.github, pr.head.sha) : "none");
}

/** Pushes the branch if it has commits GitHub has not seen, then opens a pull request (or returns the open one). */
export async function openPr(cwd: string, input: { title: string; body?: string }, deps: GithubDeps): Promise<Result<{ pr: PrSummary }>> {
  const status = await gitStatus(cwd);
  if (!status?.branch) return { ok: false, reason: "Not on a branch." };
  if (!status.github) return { ok: false, reason: "This repo has no GitHub remote." };
  if (isDefault(status)) return { ok: false, reason: `A pull request needs a branch other than ${status.branch}.` };
  if (!input.title.trim()) return { ok: false, reason: "Give the pull request a title." };
  if (!status.upstream || status.ahead > 0) {
    const pushed = await pushBranch(cwd);
    if (!pushed.ok) return pushed;
  }
  const existing = await prFor(cwd, deps, status);
  if (existing?.state === "open") return { ok: true, pr: existing };
  const base = status.defaultBranch ?? "main";
  const made = await gh<GhPull>(deps, `/repos/${status.github}/pulls`, { method: "POST", body: JSON.stringify({ title: input.title.trim(), body: input.body ?? "", head: status.branch, base }) });
  if (!made.ok) return { ok: false, reason: made.reason };
  return { ok: true, pr: summary(made.body, "pending") };
}

export type DiffStat = { branch: string | null; files: number; added: number; removed: number };
const diffStatCache = new Map<string, { at: number; value: DiffStat | null }>();
const DIFF_STAT_TTL_MS = 15_000;

/** Lines added and removed against HEAD, untracked files counted by their lines too. */
export async function diffStat(cwd: string): Promise<DiffStat | null> {
  const hit = diffStatCache.get(cwd);
  if (hit && Date.now() - hit.at < DIFF_STAT_TTL_MS) return hit.value;
  const status = await gitStatus(cwd);
  let value: DiffStat | null = null;
  if (status) {
    let added = 0;
    let removed = 0;
    let files = 0;
    const tracked = status.head ? await git(cwd, ["diff", "--numstat", "HEAD"], 10_000) : { ok: true, out: "", err: "" };
    if (tracked.ok) {
      for (const line of tracked.out.split(/\r?\n/)) {
        const m = /^(\d+|-)\t(\d+|-)\t/.exec(line);
        if (!m) continue;
        files++;
        added += m[1] === "-" ? 0 : Number(m[1]);
        removed += m[2] === "-" ? 0 : Number(m[2]);
      }
    }
    const untracked = await git(cwd, ["ls-files", "--others", "--exclude-standard"], 10_000);
    if (untracked.ok) files += untracked.out.split(/\r?\n/).filter(Boolean).length;
    value = { branch: status.branch, files, added, removed };
  }
  diffStatCache.set(cwd, { at: Date.now(), value });
  if (diffStatCache.size > 64) diffStatCache.delete(diffStatCache.keys().next().value!);
  return value;
}

/** Merges a worktree's branch into the main checkout's current branch. Both must be clean; a conflict is aborted and reported. */
export async function mergeIntoMain(cwd: string): Promise<Result<{ branch: string; into: string; main: string }>> {
  const status = await gitStatus(cwd, true);
  if (!status?.branch) return { ok: false, reason: "This folder is not on a git branch." };
  if (status.changed > 0) return { ok: false, reason: "Commit or discard this session's changes before merging." };
  const list = await git(cwd, ["worktree", "list", "--porcelain"], 10_000);
  if (!list.ok) return { ok: false, reason: list.err };
  const main = /^worktree (.+)$/m.exec(list.out)?.[1]?.trim();
  if (!main) return { ok: false, reason: "Could not find the main checkout." };
  if (main.replace(/[\\/]+$/, "").toLowerCase() === cwd.replace(/[\\/]+$/, "").toLowerCase()) return { ok: false, reason: "This session already runs in the main checkout; there is nothing to merge." };
  const mainStatus = await gitStatus(main, true);
  if (!mainStatus?.branch) return { ok: false, reason: "The main checkout is not on a branch." };
  if (mainStatus.changed > 0) return { ok: false, reason: `The main checkout (${mainStatus.branch}) has uncommitted changes. Commit or stash them first.` };
  const merged = await git(main, ["merge", "--no-ff", "-m", `Merge ${status.branch} from Kerr`, status.branch]);
  if (!merged.ok) {
    await git(main, ["merge", "--abort"]);
    return { ok: false, reason: `Merge conflict; nothing was changed. ${merged.err.slice(0, 300)}` };
  }
  invalidateGitStatus(main);
  invalidateGitStatus(cwd);
  diffStatCache.delete(cwd);
  return { ok: true, branch: status.branch, into: mainStatus.branch, main };
}
