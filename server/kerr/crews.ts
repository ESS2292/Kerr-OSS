// Coding crews on the server side: who is on each project's team, the job records the crew driver keeps, a lease so
// only one Kerr window drives a job, and the merge of a job's part branches. The crew logic itself is kerr-ui/crew-engine.ts.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, normalize } from "node:path";
import { createSessionWorktree, listSessionWorktrees } from "./worktrees.ts";
import { hashWorkspacePaths } from "./content-hash.ts";
import { runCommand } from "./run-command.ts";
import type { OverlappingFile, VerificationEvidence } from "../../shared/kerr-crew-engine.ts";

export type Crew = { coders: string[]; lead: string };
const key = (path: string) => normalize(path).replace(/[\\/]+$/, "");
const crewsFile = (dir: string) => join(dir, "kerr", "crews.json");
const jobsDir = (dir: string) => join(dir, "kerr", "jobs");
export const JOB_ID = /^[a-z0-9]{6,32}$/;
const LEASE_MS = 30_000;

function atomic(path: string, data: unknown): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2));
  renameSync(tmp, path);
}

const crewsCache = new Map<string, { mtimeMs: number; size: number; value: Record<string, Crew> }>();

export function readCrews(dir: string): Record<string, Crew> {
  const path = crewsFile(dir);
  try {
    const st = statSync(path);
    const hit = crewsCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return structuredClone(hit.value);
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, Crew>;
    const value = parsed && typeof parsed === "object" ? parsed : {};
    crewsCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, value });
    return structuredClone(value);
  } catch {
    crewsCache.delete(path);
    return {};
  }
}

function writeCrewsFile(dir: string, all: Record<string, Crew>): void {
  const path = crewsFile(dir);
  mkdirSync(join(dir, "kerr"), { recursive: true });
  atomic(path, all);
  try {
    const st = statSync(path);
    crewsCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, value: structuredClone(all) });
  } catch {
    crewsCache.delete(path);
  }
}

export function saveCrew(dir: string, repo: string, crew: unknown, knownBots: string[]): { ok: true; crew: Crew | null } | { ok: false; error: string } {
  const all = readCrews(dir);
  if (crew === null) {
    delete all[key(repo)];
    writeCrewsFile(dir, all);
    return { ok: true, crew: null };
  }
  const c = crew as { coders?: unknown; lead?: unknown };
  const coders = Array.isArray(c.coders) ? [...new Set(c.coders.filter((x): x is string => typeof x === "string"))] : [];
  if (coders.length === 0) return { ok: false, error: "Pick at least one coder" };
  const unknown = coders.find((id) => !knownBots.includes(id));
  if (unknown) return { ok: false, error: `Unknown agent: ${unknown}` };
  if (typeof c.lead !== "string" || !coders.includes(c.lead)) return { ok: false, error: "The lead must be on the team" };
  all[key(repo)] = { coders, lead: c.lead };
  writeCrewsFile(dir, all);
  return { ok: true, crew: all[key(repo)]! };
}

type Stored = { id: string; repo: string; lease?: { owner: string; until: number } } & Record<string, unknown>;
type CachedJob = { mtimeMs: number; size: number; value: Stored };
const jobCache = new Map<string, CachedJob>();
const MAX_JOB_CACHE = 256;

function rememberJob(path: string, mtimeMs: number, size: number, value: Stored): void {
  jobCache.delete(path);
  jobCache.set(path, { mtimeMs, size, value });
  while (jobCache.size > MAX_JOB_CACHE) {
    const oldest = jobCache.keys().next().value;
    if (oldest === undefined) break;
    jobCache.delete(oldest);
  }
}

function readJobFile(path: string): Stored | null {
  try {
    const st = statSync(path);
    const hit = jobCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return structuredClone(hit.value);
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Stored | null;
    if (!parsed || typeof parsed !== "object" || typeof parsed.id !== "string") {
      jobCache.delete(path);
      return null;
    }
    rememberJob(path, st.mtimeMs, st.size, parsed);
    return structuredClone(parsed);
  } catch {
    jobCache.delete(path);
    return null;
  }
}

export function listJobs(dir: string): Stored[] {
  if (!existsSync(jobsDir(dir))) return [];
  return readdirSync(jobsDir(dir)).filter((f) => f.endsWith(".json")).map((f) => readJobFile(join(jobsDir(dir), f)))
    .filter((j): j is Stored => j !== null && typeof j.id === "string")
    .sort((a, b) => Number(b.createdAt ?? 0) - Number(a.createdAt ?? 0));
}

export function readJob(dir: string, id: string): Stored | null {
  return JOB_ID.test(id) ? readJobFile(join(jobsDir(dir), `${id}.json`)) : null;
}

/** Saves a job the caller holds the lease for (or a new job). The lease is renewed by every save. */
export function saveJob(dir: string, job: unknown, owner: string, now = Date.now()): { ok: true } | { ok: false; status: 400 | 409; error: string } {
  const j = job as Stored | null;
  if (!j || typeof j !== "object" || typeof j.id !== "string" || !JOB_ID.test(j.id) || typeof j.repo !== "string") return { ok: false, status: 400, error: "Not a job record" };
  if (JSON.stringify(j).length > 2_000_000) return { ok: false, status: 400, error: "Job record too large" };
  const current = readJob(dir, j.id);
  if (current?.lease && current.lease.owner !== owner && current.lease.until > now) return { ok: false, status: 409, error: "Another Kerr window is driving this job" };
  mkdirSync(jobsDir(dir), { recursive: true });
  const path = join(jobsDir(dir), `${j.id}.json`);
  const next: Stored = { ...j, lease: { owner, until: now + LEASE_MS } };
  atomic(path, next);
  try {
    const st = statSync(path);
    rememberJob(path, st.mtimeMs, st.size, structuredClone(next));
  } catch {
    jobCache.delete(path);
  }
  return { ok: true };
}

/** Takes the job for `owner` when nobody else holds it. */
export function claimJob(dir: string, id: string, owner: string, now = Date.now()): boolean {
  const job = readJob(dir, id);
  if (!job) return false;
  if (job.lease && job.lease.owner !== owner && job.lease.until > now) return false;
  const path = join(jobsDir(dir), `${id}.json`);
  const next: Stored = { ...job, lease: { owner, until: now + LEASE_MS } };
  atomic(path, next);
  try {
    const st = statSync(path);
    rememberJob(path, st.mtimeMs, st.size, structuredClone(next));
  } catch {
    jobCache.delete(path);
  }
  return true;
}

function git(cwd: string, args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout: 120_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      (error, stdout, stderr) => resolve({ ok: !error, out: String(stdout).trim(), err: String(stderr).trim() || (error?.message ?? "") }));
  });
}

export type MergeResult = (
  | {
      ok: true;
      path: string;
      branch: string;
      commit?: string;
      treeHash?: string;
      treeDigest?: string;
      testedTreeHash?: string;
      testedTreeDigest?: string;
      verificationStatus?: "verified" | "unchecked";
      dependencyOrder?: string[];
      workerTips?: Record<string, string>;
      branchFiles?: Record<string, string[]>;
      overlappingFiles?: OverlappingFile[];
    }
  | {
      ok: false;
      conflict?: string;
      reason?: string;
      commit?: string;
      treeHash?: string;
      treeDigest?: string;
      verificationStatus?: "failed" | "unchecked";
      dependencyOrder?: string[];
      workerTips?: Record<string, string>;
      branchFiles?: Record<string, string[]>;
      overlappingFiles?: OverlappingFile[];
    }
) & { verification?: VerificationEvidence[] };

export type WorktreeTreeSnapshot =
  | { ok: true; commit: string; treeHash: string; treeDigest: string; clean: boolean }
  | { ok: false; reason: string };

/** Inspects a worktree's exact HEAD commit, Git tree hash, full file-content digest, and cleanliness. */
export async function inspectWorktreeTree(cwd: string): Promise<WorktreeTreeSnapshot> {
  if (!existsSync(cwd)) return { ok: false, reason: "Merged worktree folder does not exist." };
  const [head, tree, status] = await Promise.all([
    git(cwd, ["rev-parse", "--verify", "HEAD"]),
    git(cwd, ["rev-parse", "--verify", "HEAD^{tree}"]),
    git(cwd, ["status", "--porcelain"]),
  ]);
  if (!head.ok || !tree.ok || !status.ok) {
    return { ok: false, reason: head.err || tree.err || status.err || "Could not read Git tree state." };
  }
  const treeDigest = hashWorkspacePaths(cwd).digest;
  return { ok: true, commit: head.out, treeHash: tree.out, treeDigest, clean: !status.out };
}

/** Recomputes the exact tree digest at approval and invalidates any drift or unchecked merge. */
export async function verifyMergeTreeAtApproval(
  cwd: string,
  expected: { testedTreeHash?: string; testedTreeDigest?: string; mergeCommit?: string },
): Promise<{ ok: true; snapshot: Extract<WorktreeTreeSnapshot, { ok: true }> } | { ok: false; status: "unchecked" | "drifted" | "unreadable"; reason: string; snapshot?: Extract<WorktreeTreeSnapshot, { ok: true }> }> {
  if (!expected.testedTreeHash) {
    return {
      ok: false,
      status: "unchecked",
      reason: "Merged tree is Unchecked: zero required integration or journey checks passed on it.",
    };
  }
  const live = await inspectWorktreeTree(cwd);
  if (!live.ok) return { ok: false, status: "unreadable", reason: live.reason };
  const drifted = !live.clean
    || live.treeHash !== expected.testedTreeHash
    || (expected.testedTreeDigest && live.treeDigest !== expected.testedTreeDigest)
    || (expected.mergeCommit && live.commit !== expected.mergeCommit);
  if (drifted) {
    return {
      ok: false,
      status: "drifted",
      snapshot: live,
      reason: !live.clean
        ? "Merged worktree has uncommitted edits after verification. Recheck before approving."
        : `Merged tree changed after verification (tested ${expected.testedTreeHash.slice(0, 10)}, now ${live.treeHash.slice(0, 10)}). Recheck before approving.`,
    };
  }
  return { ok: true, snapshot: live };
}

/** Runs integration and user-journey checks on a merged worktree and pins them to the verified tree hash. */
export async function verifyMergedTree(
  cwd: string,
  verificationCommand?: string,
  journeyCommand?: string,
): Promise<{
  ok: boolean;
  verificationStatus: "verified" | "unchecked" | "failed";
  reason?: string;
  commit?: string;
  treeHash?: string;
  treeDigest?: string;
  testedTreeHash?: string;
  testedTreeDigest?: string;
  verification: VerificationEvidence[];
}> {
  const verification: VerificationEvidence[] = [];
  const runStage = async (stage: string, command: string): Promise<{ ok: boolean; commit?: string; treeHash?: string; treeDigest?: string; reason?: string }> => {
    const started = Date.now();
    const before = await inspectWorktreeTree(cwd);
    if (!before.ok || !before.clean) {
      verification.push({ stage, ok: false, code: 1, timedOut: false, durationMs: Date.now() - started });
      return { ok: false, reason: `${stage} refused: merged worktree has uncommitted changes. See ${cwd}.` };
    }
    const check = await runCommand(cwd, command, { timeoutMs: 300_000 });
    const after = await inspectWorktreeTree(cwd);
    const unchanged = after.ok && after.clean && after.commit === before.commit && after.treeHash === before.treeHash && after.treeDigest === before.treeDigest;
    const ok = check.code === 0 && !check.timedOut && unchanged;
    verification.push({
      stage,
      ok,
      code: check.code,
      timedOut: check.timedOut,
      durationMs: Date.now() - started,
      ...(after.ok ? { commit: after.commit, treeHash: after.treeHash } : {}),
    });
    if (!ok) {
      return {
        ok: false,
        commit: after.ok ? after.commit : before.commit,
        treeHash: after.ok ? after.treeHash : before.treeHash,
        treeDigest: after.ok ? after.treeDigest : before.treeDigest,
        reason: `${stage} failed or changed the worktree. See ${cwd}.`,
      };
    }
    return { ok: true, commit: after.commit, treeHash: after.treeHash, treeDigest: after.treeDigest };
  };

  let requiredChecksRun = 0;
  if (verificationCommand?.trim()) {
    requiredChecksRun += 1;
    const res = await runStage("User-configured integration check", verificationCommand.trim());
    if (!res.ok) return { ok: false, verificationStatus: "failed", reason: res.reason, commit: res.commit, treeHash: res.treeHash, treeDigest: res.treeDigest, verification };
  }
  if (journeyCommand?.trim()) {
    requiredChecksRun += 1;
    const res = await runStage("User journey replay check", journeyCommand.trim());
    if (!res.ok) return { ok: false, verificationStatus: "failed", reason: res.reason, commit: res.commit, treeHash: res.treeHash, treeDigest: res.treeDigest, verification };
  }

  const snap = await inspectWorktreeTree(cwd);
  if (!snap.ok || !snap.clean) {
    return {
      ok: false,
      verificationStatus: "failed",
      reason: snap.ok ? `Merged worktree is dirty after verification. See ${cwd}.` : snap.reason,
      verification,
    };
  }
  // With ZERO required checks configured/run, mark Unchecked and WITHHOLD the tested hash!
  if (requiredChecksRun === 0) {
    return {
      ok: true,
      verificationStatus: "unchecked",
      commit: snap.commit,
      treeHash: snap.treeHash,
      treeDigest: snap.treeDigest,
      verification,
    };
  }
  return {
    ok: true,
    verificationStatus: "verified",
    commit: snap.commit,
    treeHash: snap.treeHash,
    treeDigest: snap.treeDigest,
    testedTreeHash: snap.treeHash,
    testedTreeDigest: snap.treeDigest,
    verification,
  };
}

function overlapsFromBranchFiles(branchFiles: Record<string, string[]>): OverlappingFile[] {
  const byFile = new Map<string, string[]>();
  for (const [branch, files] of Object.entries(branchFiles)) {
    for (const f of files) {
      const normalized = f.replace(/\\/g, "/").trim();
      if (!normalized) continue;
      const owners = byFile.get(normalized) ?? [];
      if (!owners.includes(branch)) owners.push(branch);
      byFile.set(normalized, owners);
    }
  }
  return [...byFile.entries()]
    .filter(([, owners]) => owners.length > 1)
    .map(([file, owners]) => ({ file, owners }))
    .sort((a, b) => a.file.localeCompare(b.file));
}

/** Merges each part branch, in order, into a new worktree on its own branch. A conflict is aborted and named. */
export async function mergeParts(
  dir: string,
  repo: string,
  title: string,
  branches: string[],
  verificationCommand?: string,
  baseCommit?: string,
  expectedHeads?: Readonly<Record<string, string>>,
  journeyCommand?: string,
): Promise<MergeResult> {
  if (!branches.length || branches.some((b) => !/^kerr\/[\w.-]+$/.test(b))) return { ok: false, reason: "No part branches to merge" };
  const indexed = Object.values(listSessionWorktrees(dir));
  if (branches.some((b) => !indexed.some((entry) => entry.branch === b && key(entry.repo) === key(repo)))) return { ok: false, reason: "No part branches to merge" };
  const made = await createSessionWorktree(dir, repo, title, baseCommit);
  if (!made.ok) return { ok: false, reason: made.reason };
  const verification: VerificationEvidence[] = [];
  const branchFiles: Record<string, string[]> = {};
  const workerTips: Record<string, string> = {};
  const dependencyOrder = [...branches];
  const baseHead = await git(made.path, ["rev-parse", "HEAD"]);
  const baseRef = baseCommit || (baseHead.ok ? baseHead.out : undefined);

  for (const branch of branches) {
    const before = await git(made.path, ["rev-parse", "HEAD"]);
    if (!before.ok) return { ok: false, reason: "Could not identify the merge baseline", dependencyOrder, workerTips, verification };
    const tip = await git(made.path, ["rev-parse", "--verify", `refs/heads/${branch}`]);
    if (!tip.ok || (expectedHeads && expectedHeads[branch] !== tip.out)) return { ok: false, reason: `Approved branch changed or is missing: ${branch}`, dependencyOrder, workerTips, verification };
    workerTips[branch] = tip.out;
    if (baseRef) {
      const filesRes = await git(made.path, ["diff", "--name-only", `${baseRef}..${tip.out}`]);
      branchFiles[branch] = filesRes.ok && filesRes.out ? filesRes.out.split(/\r?\n/).filter(Boolean) : [];
    }
    const merged = await git(made.path, ["-c", "user.name=Kerr", "-c", "user.email=kerr@localhost", "merge", "--no-ff", "--no-edit", "-m", `Merge ${branch}`, tip.out]);
    if (!merged.ok) {
      const conflicts = await git(made.path, ["diff", "--name-only", "--diff-filter=U"]);
      await git(made.path, ["merge", "--abort"]);
      return conflicts.out ? { ok: false, conflict: `${branch}: ${conflicts.out.split("\n").join(", ")}` } : { ok: false, reason: merged.err };
    }
    const started = Date.now();
    const check = await git(made.path, ["diff", "--check", before.out, "HEAD"]);
    verification.push({ stage: `Diff check: ${branch}`, ok: check.ok, code: check.ok ? 0 : 1, timedOut: false, durationMs: Date.now() - started });
    if (!check.ok) return { ok: false, reason: `Diff verification failed after merging ${branch}. See ${made.path}.`, dependencyOrder, workerTips, verification };
  }

  const overlappingFiles = overlapsFromBranchFiles(branchFiles);
  const postMerge = await verifyMergedTree(made.path, verificationCommand, journeyCommand);
  verification.push(...postMerge.verification);
  if (!postMerge.ok) {
    return {
      ok: false,
      reason: postMerge.reason ?? `Integration verification failed or changed the worktree. See ${made.path}.`,
      commit: postMerge.commit,
      treeHash: postMerge.treeHash,
      treeDigest: postMerge.treeDigest,
      verificationStatus: "failed",
      dependencyOrder,
      workerTips,
      branchFiles,
      overlappingFiles,
      verification,
    };
  }
  return {
    ok: true,
    path: made.path,
    branch: made.branch,
    commit: postMerge.commit,
    treeHash: postMerge.treeHash,
    treeDigest: postMerge.treeDigest,
    ...(postMerge.testedTreeHash ? { testedTreeHash: postMerge.testedTreeHash } : {}),
    ...(postMerge.testedTreeDigest ? { testedTreeDigest: postMerge.testedTreeDigest } : {}),
    verificationStatus: postMerge.verificationStatus === "verified" ? "verified" : "unchecked",
    dependencyOrder,
    workerTips,
    branchFiles,
    overlappingFiles,
    verification,
  };
}

/** Prepare an isolated worker checkout containing only its approved prerequisite branches. */
export async function preparePartWorktree(dir: string, job: Stored, partId: string, title: string): Promise<MergeResult> {
  const parts = Array.isArray(job.parts) ? job.parts as { id: string; state: string; dependsOn?: string[]; branch?: string; commit?: string }[] : [];
  const part = parts.find((p) => p.id === partId);
  if (!part || part.state !== "writing") return { ok: false, reason: "Part is not ready to write" };
  const deps = (part.dependsOn ?? []).map((id) => parts.find((p) => p.id === id));
  if (deps.some((p) => !p || p.state !== "approved" || !p.branch)) return { ok: false, reason: "Prerequisites are not approved" };
  const base = typeof job.baseCommit === "string" ? job.baseCommit : undefined;
  const heads = base ? Object.fromEntries(deps.map(p => [p!.branch!, p!.commit ?? ""])) : undefined;
  return deps.length ? mergeParts(dir, job.repo, title, deps.map(p => p!.branch!), undefined, base, heads) : createSessionWorktree(dir, job.repo, title, base);
}

/** Snapshot a clean checkout; never trust an agent's assertion that it did not edit. */
export async function cleanCrewCommit(cwd: string): Promise<string | null> {
  const [head, status] = await Promise.all([git(cwd, ["rev-parse", "--verify", "HEAD"]), git(cwd, ["status", "--porcelain"])]);
  return head.ok && status.ok && !status.out ? head.out : null;
}
