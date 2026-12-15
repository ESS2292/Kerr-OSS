// Kerr's work-while-you're-away layer, server side: small JSON stores the window drives (the overnight queue, Kerr
// Bench, your commands, budgets), the project's own check commands, the merge helper, and GitHub issues and CI logs.
// Everything here runs only on the admin's own request; nothing pushes, merges or runs on its own.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitStatus, type GithubDeps } from "./git-actions.ts";

// ---------- stores ----------

export const STORES = ["queue", "bench", "commands", "budget", "memory", "ops", "health"] as const;
export type StoreName = (typeof STORES)[number];
export const STORE_LIMIT = 1_000_000;
const storeFile = (dir: string, name: StoreName) => join(dir, "kerr", `ops-${name}.json`);

type CachedStore = { mtimeMs: number; size: number; value: unknown };
const storeCache = new Map<string, CachedStore>();
const MAX_STORE_CACHE = 64;

function rememberStore(path: string, entry: CachedStore): void {
  storeCache.delete(path);
  storeCache.set(path, entry);
  while (storeCache.size > MAX_STORE_CACHE) {
    const oldest = storeCache.keys().next().value;
    if (oldest === undefined) break;
    storeCache.delete(oldest);
  }
}

export function readStore(dir: string, name: StoreName): unknown {
  const path = storeFile(dir, name);
  try {
    const st = statSync(path);
    const hit = storeCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return structuredClone(hit.value);
    const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
    rememberStore(path, { mtimeMs: st.mtimeMs, size: st.size, value });
    return structuredClone(value);
  } catch {
    storeCache.delete(path);
    return null;
  }
}

export function writeStore(dir: string, name: StoreName, value: unknown): { ok: true } | { ok: false; error: string } {
  const normalized = value ?? null;
  const text = JSON.stringify(normalized);
  if (text.length > STORE_LIMIT) return { ok: false, error: `Too big: ${STORE_LIMIT.toLocaleString()} characters at most` };
  mkdirSync(join(dir, "kerr"), { recursive: true });
  const path = storeFile(dir, name);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
  try {
    const st = statSync(path);
    rememberStore(path, { mtimeMs: st.mtimeMs, size: st.size, value: structuredClone(normalized) });
  } catch {
    storeCache.delete(path);
  }
  return { ok: true };
}

// ---------- the project's own checks ----------

export type Check = { label: string; command: string };

/** The project's own test, lint and type checks, read from the files it already has. Order: types, lint, tests. */
export function detectChecks(files: { packageJson?: string | null; has: (name: string) => boolean }): Check[] {
  const out: Check[] = [];
  if (files.packageJson) {
    let scripts: Record<string, unknown> = {};
    try { scripts = ((JSON.parse(files.packageJson) as { scripts?: Record<string, unknown> }).scripts) ?? {}; } catch { /* no scripts */ }
    const runner = files.has("pnpm-lock.yaml") ? "pnpm" : files.has("yarn.lock") ? "yarn" : files.has("bun.lockb") || files.has("bun.lock") ? "bun" : "npm";
    const run = (name: string) => (runner === "npm" ? `npm run ${name}` : `${runner} ${name}`);
    const typecheck = ["typecheck", "type-check", "check-types", "tsc"].find((s) => typeof scripts[s] === "string");
    if (typecheck) out.push({ label: "Types", command: run(typecheck) });
    else if (files.has("tsconfig.json")) out.push({ label: "Types", command: "npx --no-install tsc --noEmit" });
    if (typeof scripts.lint === "string") out.push({ label: "Lint", command: run("lint") });
    const test = typeof scripts.test === "string" && !/no test specified/i.test(scripts.test as string);
    if (test) out.push({ label: "Tests", command: runner === "npm" ? "npm test" : `${runner} test` });
    return out;
  }
  if (files.has("Cargo.toml")) return [{ label: "Build", command: "cargo check" }, { label: "Tests", command: "cargo test" }];
  if (files.has("go.mod")) return [{ label: "Vet", command: "go vet ./..." }, { label: "Tests", command: "go test ./..." }];
  if (files.has("pyproject.toml") || files.has("pytest.ini") || files.has("setup.cfg")) return [{ label: "Tests", command: "python -m pytest -q" }];
  if (files.has("build.gradle") || files.has("build.gradle.kts")) return [{ label: "Tests", command: process.platform === "win32" ? ".\\gradlew.bat test" : "./gradlew test" }];
  return out;
}

export function checksFor(cwd: string): Check[] {
  let packageJson: string | null = null;
  try { packageJson = readFileSync(join(cwd, "package.json"), "utf8"); } catch { /* none */ }
  return detectChecks({ packageJson, has: (name) => existsSync(join(cwd, name)) });
}

// ---------- merge helper ----------

function git(cwd: string, args: string[], timeout = 60_000): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (error, stdout, stderr) =>
      resolve({ ok: !error, out: String(stdout).trim(), err: (String(stderr).trim() || error?.message) ?? "" }));
  });
}

/** The main checkout a worktree belongs to: `git worktree list` names it first. */
export function mainWorktreeOf(porcelain: string): string | null {
  const first = porcelain.split(/\r?\n/).find((line) => line.startsWith("worktree "));
  return first ? first.slice("worktree ".length).trim() : null;
}

export type MergeResult =
  | { ok: true; stage: "merged"; into: string; branch: string; main: string }
  | { ok: false; stage: "conflicts"; files: string[]; branch: string; into: string }
  | { ok: false; stage: "blocked"; reason: string };

/**
 * Merges a session's worktree branch into the project's main branch without ever leaving the person's checkout in a
 * half-merged state: first the main branch is merged into the worktree (conflicts stay there for the agent to fix), then
 * the main checkout fast-forwards to the result. A dirty or diverged main checkout stops it with a reason.
 */
export async function mergeWorktree(cwd: string): Promise<MergeResult> {
  const status = await gitStatus(cwd);
  if (!status?.branch) return { ok: false, stage: "blocked", reason: "This folder is not on a git branch." };
  if (status.changed > 0) return { ok: false, stage: "blocked", reason: "Commit this session's changes first (Commit on the review card)." };
  const list = await git(cwd, ["worktree", "list", "--porcelain"], 10_000);
  const main = list.ok ? mainWorktreeOf(list.out) : null;
  if (!main) return { ok: false, stage: "blocked", reason: "Could not find the project's main checkout." };
  if (main.replace(/\\/g, "/").toLowerCase() === cwd.replace(/\\/g, "/").toLowerCase()) return { ok: false, stage: "blocked", reason: "This session works in the main checkout itself: there is nothing to merge." };
  const mainStatus = await gitStatus(main);
  if (!mainStatus?.branch) return { ok: false, stage: "blocked", reason: "The main checkout is not on a branch." };
  if (mainStatus.changed > 0) return { ok: false, stage: "blocked", reason: `The main checkout (${mainStatus.branch}) has uncommitted changes. Commit or stash them, then merge.` };
  const into = mainStatus.branch;
  const merged = await git(cwd, ["merge", "--no-edit", into], 120_000);
  if (!merged.ok) {
    const conflicted = await git(cwd, ["diff", "--name-only", "--diff-filter=U"], 10_000);
    const files = conflicted.out ? conflicted.out.split(/\r?\n/).filter(Boolean) : [];
    if (files.length) return { ok: false, stage: "conflicts", files, branch: status.branch, into };
    await git(cwd, ["merge", "--abort"], 10_000);
    return { ok: false, stage: "blocked", reason: merged.err || "The merge failed." };
  }
  const ff = await git(main, ["merge", "--ff-only", status.branch], 120_000);
  if (!ff.ok) return { ok: false, stage: "blocked", reason: `Could not fast-forward ${into}: ${ff.err}` };
  return { ok: true, stage: "merged", into, branch: status.branch, main };
}

// ---------- GitHub: issues and failed checks ----------

export type Issue = { number: number; title: string; body: string; url: string; labels: string[] };
export type FailedCheck = { name: string; url: string; log: string };
export type CiState = { state: "none" | "pending" | "passing" | "failing"; pr: { number: number; url: string } | null; failed: FailedCheck[] };

async function gh<T>(deps: GithubDeps, path: string): Promise<{ ok: true; body: T; text: string } | { ok: false; reason: string }> {
  const token = await deps.token();
  if (!token) return { ok: false, reason: "Connect GitHub in Settings first." };
  const res = await deps.fetch(`https://api.github.com${path}`, { headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28", "user-agent": "Kerr" } });
  const text = await res.text();
  if (!res.ok) { let message = ""; try { message = (JSON.parse(text) as { message?: string }).message ?? ""; } catch { /* plain */ } return { ok: false, reason: message || `GitHub answered ${res.status}` }; }
  let body = null as T;
  try { body = JSON.parse(text) as T; } catch { /* logs are plain text */ }
  return { ok: true, body, text };
}

export async function openIssues(cwd: string, deps: GithubDeps): Promise<{ ok: true; issues: Issue[] } | { ok: false; reason: string }> {
  const status = await gitStatus(cwd);
  if (!status?.github) return { ok: false, reason: "This folder has no GitHub remote." };
  const out = await gh<{ number: number; title: string; body: string | null; html_url: string; labels: { name: string }[]; pull_request?: unknown }[]>(deps, `/repos/${status.github}/issues?state=open&per_page=40`);
  if (!out.ok) return out;
  return { ok: true, issues: out.body.filter((i) => !i.pull_request).map((i) => ({ number: i.number, title: i.title, body: (i.body ?? "").slice(0, 6000), url: i.html_url, labels: i.labels.map((l) => l.name) })) };
}

/** The tail of a log, where a failing step says why. */
export const logTail = (text: string, max = 4000) => (text.length > max ? `…${text.slice(-max)}` : text);

export async function ciState(cwd: string, deps: GithubDeps): Promise<{ ok: true; ci: CiState } | { ok: false; reason: string }> {
  const status = await gitStatus(cwd);
  if (!status?.github || !status.branch) return { ok: false, reason: "This folder has no GitHub branch." };
  const [owner] = status.github.split("/");
  const pulls = await gh<{ number: number; html_url: string; head: { sha: string } }[]>(deps, `/repos/${status.github}/pulls?state=open&head=${encodeURIComponent(`${owner}:${status.branch}`)}&per_page=1`);
  if (!pulls.ok) return pulls;
  const pr = pulls.body[0];
  if (!pr) return { ok: true, ci: { state: "none", pr: null, failed: [] } };
  const runs = await gh<{ check_runs: { id: number; name: string; status: string; conclusion: string | null; html_url: string; app?: { slug?: string } }[] }>(deps, `/repos/${status.github}/commits/${pr.head.sha}/check-runs?per_page=100`);
  if (!runs.ok) return runs;
  const list = runs.body.check_runs;
  const ref = { number: pr.number, url: pr.html_url };
  if (list.length === 0) return { ok: true, ci: { state: "none", pr: ref, failed: [] } };
  if (list.some((r) => r.status !== "completed")) return { ok: true, ci: { state: "pending", pr: ref, failed: [] } };
  const bad = list.filter((r) => !["success", "neutral", "skipped"].includes(r.conclusion ?? ""));
  if (!bad.length) return { ok: true, ci: { state: "passing", pr: ref, failed: [] } };
  const failed: FailedCheck[] = await Promise.all(
    bad.slice(0, 4).map(async (run) => {
      // A GitHub Actions check run's id is its job id, whose log GitHub serves (through a redirect to storage).
      const log = run.app?.slug === "github-actions" ? await gh<unknown>(deps, `/repos/${status.github}/actions/jobs/${run.id}/logs`) : null;
      return { name: run.name, url: run.html_url, log: log?.ok ? logTail(log.text) : "" };
    }),
  );
  return { ok: true, ci: { state: "failing", pr: ref, failed } };
}
