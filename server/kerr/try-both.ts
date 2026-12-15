// Phase 3 / Upgrade 03: "Try both" competing solutions in isolated worktrees/workspaces with
// real parallel worker dispatch, upfront prerequisites & acceptance criteria, unchanged-copy
// rejection, and honest verdicts (option-a, option-b, both, neither, tie, inconclusive).
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { ModelPick } from "../../shared/kerr-crew-engine.ts";
import { readJsonSafe, writeAtomicJson } from "./atomic-json.ts";
import { detectVerifyCommand, extractVerifyErrors, runPostEditVerify, type VerifyCommand, type VerifyResult } from "./post-edit-verify.ts";
import { runCommand } from "./run-command.ts";
import { createSessionWorktree } from "./worktrees.ts";

export interface TryBothWorkerHost {
  createThread(bot: string, title: string, cwd: string, model?: ModelPick): Promise<string> | string;
  run(bot: string, thread: string, text: string): Promise<{ ok: boolean; text: string }>;
  stop(bot: string, thread: string): Promise<void>;
}

let activeWorkerHost: TryBothWorkerHost | null = null;
export function provideTryBothHost(host: TryBothWorkerHost | null): void {
  activeWorkerHost = host;
}
export const tryBothHost = (): TryBothWorkerHost | null => activeWorkerHost;

export interface TryBothPrereqItem {
  name: string;
  ok: boolean;
  detail: string;
}

export interface TryBothPrereqCheck {
  ok: boolean;
  checks: TryBothPrereqItem[];
}

export type TryBothWorkerStatus = "idle" | "dispatched" | "running" | "completed" | "failed" | "timed_out";

export interface TryBothOption {
  id: "option-a" | "option-b";
  label: string;
  prompt: string;
  workspaceDir: string;
  worktreeBranch?: string;
  workerId?: string;
  workerName?: string;
  model?: ModelPick;
  threadId?: string;
  workerStatus?: TryBothWorkerStatus;
  workerReply?: string;
  workerError?: string;
  workerDurationMs?: number;
  dispatchedAt?: number;
  finishedAt?: number;
  baseCommit?: string;
  baseHash?: string;
  outputHash?: string;
  changed?: boolean;
  changedFiles?: string[];
  patch?: string;
  rejectedUnchanged?: boolean;
  evaluatorTampered?: boolean;
  tamperedPaths?: string[];
  verify?: VerifyResult;
}

export type TryBothVerdict =
  | "pending"
  | "running"
  | "option-a"
  | "option-b"
  | "both"
  | "neither"
  | "tie"
  | "no-meaningful-difference"
  | "inconclusive";

export interface TryBothEvaluatorBundle {
  owner: string;
  command: string;
  files: Record<string, string>;
  protectedPaths: string[];
  manifestHash: string;
  bundleDir: string;
}

export interface TryBothFrozenContract {
  frozenAt: number;
  baseCommit?: string;
  baseHash: string;
  dependencyHash: string | null;
  taskPrompt: string;
  allowedTools: string[];
  timeoutMs: number;
  preservationRules: string[];
  requiredTests: string[];
  acceptanceCommand?: string;
  protectedInputHashes: Record<string, string>;
  evaluatorManifestHash?: string;
}

export interface TryBothPerformanceTarget {
  metric: string;
  unit?: string;
  noiseFloor?: number;
}

export interface TryBothMatchedRun {
  order: "AB" | "BA";
  aMetric: number;
  bMetric: number;
}

export interface TryBothRun {
  id: string;
  title: string;
  taskPrompt?: string;
  baseCwd: string | null;
  baseCommit?: string;
  baseHash?: string;
  baseFiles?: Record<string, string>;
  isolationMode?: "git-worktree" | "copy" | "empty";
  acceptanceTests?: string[];
  acceptanceCommand?: string;
  preservationRules?: string[];
  protectedPaths?: string[];
  evaluatorBundle?: TryBothEvaluatorBundle;
  frozenContract?: TryBothFrozenContract;
  timeoutMs?: number;
  allowedTools?: string[];
  speedObjective?: boolean;
  performanceTarget?: TryBothPerformanceTarget;
  matchedRuns?: TryBothMatchedRun[];
  prerequisites?: TryBothPrereqCheck;
  options: [TryBothOption, TryBothOption];
  verdict: TryBothVerdict;
  verdictReason: string;
  createdAt: number;
  dispatchedAt?: number;
  evaluatedAt?: number;
}

export interface TryBothCompareOptions {
  /** Explicit signal for whether Option A changed files from baseline (false rejects unchanged copy). */
  aChanged?: boolean;
  /** Explicit signal for whether Option B changed files from baseline (false rejects unchanged copy). */
  bChanged?: boolean;
  /** True when a candidate modified protected evaluator/test files or tampered with the test harness. */
  aTampered?: boolean;
  bTampered?: boolean;
  /** Only rank passing solutions by execution duration when speed is explicitly the objective with a declared target. */
  speedObjective?: boolean;
  performanceTarget?: TryBothPerformanceTarget;
  matchedRuns?: readonly TryBothMatchedRun[];
  aTimedOut?: boolean;
  bTimedOut?: boolean;
}

const MAX_RUNS = 50;
const DEFAULT_TIMEOUT_MS = 300_000;
const MIN_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 1_800_000;
const MAX_SNAPSHOT_FILES = 2_000;
const MAX_HASH_BYTES = 2 * 1024 * 1024;
const runsFile = (dir: string) => join(dir, "kerr", "try-both-runs.json");
const workspacesRoot = (dir: string) => join(dir, "kerr", "try-both-workspaces");
const evaluatorsRoot = (dir: string) => join(dir, "kerr", "try-both-evaluators");

function normalizeRelPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\/+/, "").trim();
}

function hashBundleFiles(files: Record<string, string>): string {
  const h = createHash("sha256");
  for (const key of Object.keys(files).sort()) {
    h.update(`${normalizeRelPath(key)}\0${files[key]}\n`, "utf8");
  }
  return h.digest("hex");
}

function hashFileBytesNormalized(fullPath: string): string {
  if (!existsSync(fullPath)) return "MISSING";
  const buf = readFileSync(fullPath);
  const normalized = buf.includes(0) ? buf : Buffer.from(buf.toString("utf8").replace(/\r\n/g, "\n"), "utf8");
  return createHash("sha256").update(normalized).digest("hex");
}

function hashProtectedInputs(cwd: string | null, protectedPaths: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cwd || !existsSync(cwd)) return out;
  for (const rawPath of protectedPaths) {
    const rel = normalizeRelPath(rawPath);
    if (!rel) continue;
    out[rel] = hashFileBytesNormalized(join(cwd, rel));
  }
  return out;
}

function computeDependencyHash(cwd: string | null): string | null {
  if (!cwd || !existsSync(cwd)) return null;
  const depFiles = ["package.json", "pnpm-lock.yaml", "package-lock.json", "yarn.lock", "Cargo.lock", "go.sum"];
  const h = createHash("sha256");
  let found = 0;
  for (const name of depFiles) {
    const full = join(cwd, name);
    if (existsSync(full)) {
      found += 1;
      h.update(`${name}\0`);
      h.update(readFileSync(full));
      h.update("\n");
    }
  }
  return found > 0 ? h.digest("hex").slice(0, 16) : null;
}

function writeReadOnlyEvaluatorBundle(
  dir: string,
  runId: string,
  raw: { owner?: string; command: string; files: Record<string, string>; protectedPaths?: string[] },
): TryBothEvaluatorBundle {
  const bundleDir = join(evaluatorsRoot(dir), runId);
  mkdirSync(bundleDir, { recursive: true });
  const normalizedFiles: Record<string, string> = {};
  for (const [k, content] of Object.entries(raw.files)) {
    const rel = normalizeRelPath(k);
    if (!rel || rel.includes("..")) continue;
    normalizedFiles[rel] = content;
    const dest = join(bundleDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, content, "utf8");
  }
  const protectedPaths = [...new Set([
    ...(raw.protectedPaths ?? []).map(normalizeRelPath),
    ...Object.keys(normalizedFiles),
  ].filter(Boolean))].sort();
  return {
    owner: raw.owner?.trim() || "independent-reviewer",
    command: raw.command.trim(),
    files: normalizedFiles,
    protectedPaths,
    manifestHash: hashBundleFiles(normalizedFiles),
    bundleDir,
  };
}

function verifyEvaluatorBundleOnDisk(bundle: TryBothEvaluatorBundle): boolean {
  const diskFiles: Record<string, string> = {};
  for (const rel of Object.keys(bundle.files)) {
    const full = join(bundle.bundleDir, rel);
    if (!existsSync(full)) return false;
    diskFiles[rel] = readFileSync(full, "utf8");
  }
  return hashBundleFiles(diskFiles) === bundle.manifestHash;
}

function detectTamperedProtectedPaths(
  candidateDir: string,
  protectedHashes: Record<string, string>,
): string[] {
  const tampered: string[] = [];
  for (const [rel, expectedHash] of Object.entries(protectedHashes)) {
    const actualHash = hashFileBytesNormalized(join(candidateDir, rel));
    if (actualHash !== expectedHash) tampered.push(rel);
  }
  return tampered.sort();
}

function git(cwd: string, args: string[], timeout = 30_000): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolveGit) => {
    execFile(
      "git",
      args,
      { cwd, timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      (error, stdout, stderr) => resolveGit({
        ok: !error,
        out: String(stdout ?? "").trim(),
        err: String(stderr ?? "").trim() || (error?.message ?? ""),
      }),
    );
  });
}

export function readTryBothRuns(dir: string): TryBothRun[] {
  const raw = readJsonSafe<unknown>(runsFile(dir), []);
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is TryBothRun => Boolean(item) && typeof item === "object" && typeof (item as TryBothRun).id === "string");
}

function saveTryBothRuns(dir: string, runs: TryBothRun[]): void {
  writeAtomicJson(runsFile(dir), runs.slice(0, MAX_RUNS));
}

function walkDirectoryHashes(rootDir: string): { hash: string; files: Record<string, string> } {
  const files: Record<string, string> = {};
  if (!existsSync(rootDir)) {
    return { hash: createHash("sha256").update("empty").digest("hex").slice(0, 16), files };
  }
  const stack: string[] = [rootDir];
  const relPaths: string[] = [];
  while (stack.length > 0 && relPaths.length < MAX_SNAPSHOT_FILES) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const name = entry.name;
      if (name === ".git" || name === "node_modules") continue;
      const full = join(current, name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        relPaths.push(relative(rootDir, full).replace(/\\/g, "/"));
      }
    }
  }
  relPaths.sort();
  const rootHash = createHash("sha256");
  for (const rel of relPaths) {
    const full = join(rootDir, rel);
    try {
      const st = statSync(full);
      const fileHash = st.size <= MAX_HASH_BYTES
        ? createHash("sha256").update(readFileSync(full)).digest("hex").slice(0, 16)
        : createHash("sha256").update(`large:${st.size}:${Math.trunc(st.mtimeMs)}`).digest("hex").slice(0, 16);
      files[rel] = fileHash;
      rootHash.update(`${rel}\0${fileHash}\n`);
    } catch {
      // Skip unreadable ephemeral file
    }
  }
  return { hash: rootHash.digest("hex").slice(0, 16), files };
}

export interface WorkspaceSnapshot {
  hash: string;
  changed: boolean;
  changedFiles: string[];
  headCommit?: string;
}

/** Deterministic workspace state snapshot used to prove a worker actually changed files from baseline. */
export async function snapshotWorkspace(
  cwd: string,
  baseline: { baseCommit?: string; baseHash?: string; baseFiles?: Record<string, string> },
): Promise<WorkspaceSnapshot> {
  if (baseline.baseCommit && existsSync(cwd)) {
    const [headRes, treeRes, diffRes, namesRes, untrackedRes] = await Promise.all([
      git(cwd, ["rev-parse", "--verify", "HEAD"]),
      git(cwd, ["rev-parse", "--verify", `${baseline.baseCommit}^{tree}`]),
      git(cwd, ["diff", baseline.baseCommit]),
      git(cwd, ["diff", "--name-only", baseline.baseCommit]),
      git(cwd, ["ls-files", "--others", "--exclude-standard"]),
    ]);
    if (headRes.ok && treeRes.ok) {
      const trackedChanged = namesRes.ok && namesRes.out ? namesRes.out.split(/\r?\n/).filter(Boolean) : [];
      const untracked = untrackedRes.ok && untrackedRes.out ? untrackedRes.out.split(/\r?\n/).filter(Boolean) : [];
      const changedFiles = [...new Set([...trackedChanged, ...untracked])].sort();
      const baseTreeShort = treeRes.out.slice(0, 16);
      if (changedFiles.length === 0 && !diffRes.out) {
        return {
          hash: baseline.baseHash || baseTreeShort,
          changed: false,
          changedFiles: [],
          headCommit: headRes.out,
        };
      }
      const h = createHash("sha256");
      h.update(`base:${baseline.baseCommit}\nhead:${headRes.out}\ndiff:\n${diffRes.out}\n`);
      for (const rel of untracked.sort()) {
        const full = join(cwd, rel);
        try {
          const st = statSync(full);
          const content = st.size <= MAX_HASH_BYTES ? readFileSync(full) : Buffer.from(`large:${st.size}`);
          h.update(`untracked:${rel}\0`);
          h.update(content);
          h.update("\n");
        } catch {
          h.update(`untracked:${rel}:unreadable\n`);
        }
      }
      return {
        hash: h.digest("hex").slice(0, 16),
        changed: true,
        changedFiles,
        headCommit: headRes.out,
      };
    }
  }

  const walked = walkDirectoryHashes(cwd);
  const baseFiles = baseline.baseFiles ?? {};
  const allKeys = new Set([...Object.keys(baseFiles), ...Object.keys(walked.files)]);
  const changedFiles: string[] = [];
  for (const k of allKeys) {
    if (baseFiles[k] !== walked.files[k]) changedFiles.push(k);
  }
  changedFiles.sort();
  const changed = baseline.baseHash ? walked.hash !== baseline.baseHash : changedFiles.length > 0;
  return { hash: walked.hash, changed, changedFiles };
}

/** Checks workspace and verifier prerequisites before preparing or dispatching Try Both workers. */
export async function checkTryBothPrerequisites(
  baseCwd: string | null,
  acceptanceCommand?: string,
): Promise<{ prereq: TryBothPrereqCheck; isGit: boolean; baseCommit?: string; baseTreeHash?: string }> {
  const checks: TryBothPrereqItem[] = [];
  let isGit = false;
  let baseCommit: string | undefined;
  let baseTreeHash: string | undefined;

  if (!baseCwd) {
    checks.push({
      name: "workspace",
      ok: true,
      detail: "No source folder provided; starting from empty isolated folders.",
    });
  } else if (!isAbsolute(baseCwd) || !existsSync(baseCwd)) {
    checks.push({
      name: "workspace",
      ok: false,
      detail: `Project folder does not exist: ${baseCwd}`,
    });
  } else {
    const top = await git(baseCwd, ["rev-parse", "--show-toplevel"], 5_000);
    if (top.ok) {
      const head = await git(baseCwd, ["rev-parse", "--verify", "HEAD^{commit}"], 5_000);
      const tree = await git(baseCwd, ["rev-parse", "--verify", "HEAD^{tree}"], 5_000);
      if (head.ok && tree.ok) {
        isGit = true;
        baseCommit = head.out;
        baseTreeHash = tree.out.slice(0, 16);
        const status = await git(baseCwd, ["status", "--porcelain"], 5_000);
        checks.push({
          name: "workspace",
          ok: true,
          detail: status.out
            ? `Git repo at ${baseCommit.slice(0, 10)} (uncommitted changes in main checkout are not copied into pinned worktrees).`
            : `Clean Git repo pinned at ${baseCommit.slice(0, 10)}.`,
        });
      } else {
        checks.push({
          name: "workspace",
          ok: false,
          detail: "Git repository has no initial commit yet; commit once before creating worktrees.",
        });
      }
    } else {
      checks.push({
        name: "workspace",
        ok: true,
        detail: "Non-Git folder; isolating via directory copy with SHA-256 baseline.",
      });
    }
  }

  if (acceptanceCommand?.trim()) {
    checks.push({
      name: "acceptance-check",
      ok: true,
      detail: `Independent acceptance command configured: ${acceptanceCommand.trim()}`,
    });
  } else if (baseCwd && existsSync(baseCwd)) {
    const detected = detectVerifyCommand(baseCwd);
    checks.push(
      detected
        ? { name: "acceptance-check", ok: true, detail: `Detected verifier: ${detected.label}` }
        : { name: "acceptance-check", ok: false, detail: "No acceptance command or auto-detected verifier found." },
    );
  } else {
    checks.push({
      name: "acceptance-check",
      ok: false,
      detail: "No acceptance command configured yet.",
    });
  }

  return {
    prereq: { ok: checks.every((c) => c.ok), checks },
    isGit,
    baseCommit,
    baseTreeHash,
  };
}

function prepareCopiedWorkspace(targetDir: string, baseCwd: string | null): void {
  mkdirSync(targetDir, { recursive: true });
  if (!baseCwd || !isAbsolute(baseCwd) || !existsSync(baseCwd)) return;
  const src = resolve(baseCwd);
  cpSync(src, targetDir, {
    recursive: true,
    filter: (p) => {
      const lower = p.toLowerCase();
      return !lower.includes(`${join("", "node_modules")}`) && !lower.includes(`${join("", ".git")}`);
    },
  });
}

const TYPECHECK_OR_LINT_CMD = /\b(tsc|typecheck|lint|eslint|oxlint|biome|cargo\s+check|go\s+vet)\b/i;

/**
 * Pure objective comparator:
 * - Rejects unchanged copies and evaluator-tampered candidates as evidence of a fix.
 * - Returns "inconclusive" when checks are skipped/timed out on changed solutions.
 * - Never selects Option A by default on equal times, and NEVER lets a single type-check duration pick a winner.
 * - Ranks by speed ONLY for an explicitly declared performance target with alternating matched runs (AB & BA) exceeding measured noise.
 */
export function decideTryBothVerdict(
  a: VerifyResult,
  b: VerifyResult,
  opts: TryBothCompareOptions = {},
): { verdict: Exclude<TryBothVerdict, "pending" | "running">; reason: string } {
  const aUnchanged = opts.aChanged === false;
  const bUnchanged = opts.bChanged === false;
  const aTampered = opts.aTampered === true;
  const bTampered = opts.bTampered === true;
  const aSkipped = a.status === "skipped" || opts.aTimedOut === true;
  const bSkipped = b.status === "skipped" || opts.bTimedOut === true;
  const aValidPass = a.ok && a.status === "passed" && !aUnchanged && !aTampered && !opts.aTimedOut;
  const bValidPass = b.ok && b.status === "passed" && !bUnchanged && !bTampered && !opts.bTimedOut;

  if (aTampered && bTampered) {
    return {
      verdict: "neither",
      reason: "Rejected: both options modified protected evaluator or test files.",
    };
  }

  if (aUnchanged && bUnchanged) {
    return {
      verdict: "neither",
      reason: "Rejected: neither option changed any files from the baseline; unchanged copies are not evidence of a fix.",
    };
  }

  if (!aValidPass && !bValidPass) {
    if ((aSkipped && !aUnchanged && !aTampered) || (bSkipped && !bUnchanged && !bTampered)) {
      const aNote = aTampered ? "modified protected evaluator" : aUnchanged ? "unchanged (rejected)" : opts.aTimedOut ? "timed out" : a.status === "skipped" ? "skipped (no verifier)" : `${a.errorCount} error(s)`;
      const bNote = bTampered ? "modified protected evaluator" : bUnchanged ? "unchanged (rejected)" : opts.bTimedOut ? "timed out" : b.status === "skipped" ? "skipped (no verifier)" : `${b.errorCount} error(s)`;
      return {
        verdict: "inconclusive",
        reason: `Inconclusive: independent verification did not complete for changed code (Option A: ${aNote}; Option B: ${bNote}).`,
      };
    }
    const aNote = aTampered ? "modified protected evaluator" : aUnchanged ? "unchanged copy (rejected)" : a.status === "skipped" ? "skipped (no verifier)" : `${a.errorCount} error(s)`;
    const bNote = bTampered ? "modified protected evaluator" : bUnchanged ? "unchanged copy (rejected)" : b.status === "skipped" ? "skipped (no verifier)" : `${b.errorCount} error(s)`;
    return {
      verdict: "neither",
      reason: `Neither option passed independent verification (Option A: ${aNote}; Option B: ${bNote}).`,
    };
  }

  if (aValidPass && !bValidPass) {
    if (!bUnchanged && !bTampered && bSkipped) {
      return {
        verdict: "inconclusive",
        reason: `Inconclusive: Option A passed ${a.command}, but Option B changed files and its check ${opts.bTimedOut ? "timed out" : "was skipped"}.`,
      };
    }
    return {
      verdict: "option-a",
      reason: bTampered
        ? `Option A passed ${a.command}; Option B was disqualified for modifying protected evaluator inputs.`
        : bUnchanged
          ? `Option A passed ${a.command} with verified changes; Option B was rejected as an unchanged copy.`
          : `Option A passed ${a.command}; Option B failed verification (${b.errorCount} error(s)).`,
    };
  }

  if (bValidPass && !aValidPass) {
    if (!aUnchanged && !aTampered && aSkipped) {
      return {
        verdict: "inconclusive",
        reason: `Inconclusive: Option B passed ${b.command}, but Option A changed files and its check ${opts.aTimedOut ? "timed out" : "was skipped"}.`,
      };
    }
    return {
      verdict: "option-b",
      reason: aTampered
        ? `Option B passed ${b.command}; Option A was disqualified for modifying protected evaluator inputs.`
        : aUnchanged
          ? `Option B passed ${b.command} with verified changes; Option A was rejected as an unchanged copy.`
          : `Option B passed ${b.command}; Option A failed verification (${a.errorCount} error(s)).`,
    };
  }

  // Both A and B produced real changes and passed independent behavioral verification.
  if (opts.speedObjective === true) {
    // A single typecheck/lint duration can NEVER choose a winner.
    const runs = opts.matchedRuns ?? [];
    const hasAB = runs.some((r) => r.order === "AB");
    const hasBA = runs.some((r) => r.order === "BA");
    const isSingleTypecheck = !opts.performanceTarget || runs.length < 2 || !hasAB || !hasBA || TYPECHECK_OR_LINT_CMD.test(a.command || "");

    if (isSingleTypecheck) {
      if (a.durationMs === b.durationMs) {
        return {
          verdict: "tie",
          reason: `Equal-time tie on ${a.command} (${a.durationMs}ms vs ${b.durationMs}ms). A single check duration cannot select a winner.`,
        };
      }
      return {
        verdict: "no-meaningful-difference",
        reason: `No meaningful difference: both passed ${a.command}, and a single check duration (${a.durationMs}ms vs ${b.durationMs}ms) without repeated alternating feature measurements cannot choose a winner.`,
      };
    }

    const meanA = runs.reduce((acc, r) => acc + r.aMetric, 0) / runs.length;
    const meanB = runs.reduce((acc, r) => acc + r.bMetric, 0) / runs.length;
    const std = (vals: number[], mean: number) => Math.sqrt(vals.reduce((acc, v) => acc + (v - mean) ** 2, 0) / Math.max(1, vals.length));
    const noise = Math.max(
      opts.performanceTarget?.noiseFloor ?? 0,
      Math.max(std(runs.map((r) => r.aMetric), meanA), std(runs.map((r) => r.bMetric), meanB)) * 1.5,
    );
    const delta = meanA - meanB;
    const unit = opts.performanceTarget?.unit ?? "ms";
    if (Math.abs(delta) <= noise) {
      return {
        verdict: delta === 0 ? "tie" : "no-meaningful-difference",
        reason: `No meaningful difference on ${opts.performanceTarget?.metric}: Option A ${meanA.toFixed(2)}${unit} vs Option B ${meanB.toFixed(2)}${unit} (delta ${Math.abs(delta).toFixed(2)}${unit} within noise ${noise.toFixed(2)}${unit}).`,
      };
    }
    if (meanA < meanB) {
      return {
        verdict: "option-a",
        reason: `Both passed behaviorally; Option A beat Option B on declared target ${opts.performanceTarget?.metric} across ${runs.length} alternating runs (${meanA.toFixed(2)}${unit} vs ${meanB.toFixed(2)}${unit}, noise ${noise.toFixed(2)}${unit}).`,
      };
    }
    return {
      verdict: "option-b",
      reason: `Both passed behaviorally; Option B beat Option A on declared target ${opts.performanceTarget?.metric} across ${runs.length} alternating runs (${meanB.toFixed(2)}${unit} vs ${meanA.toFixed(2)}${unit}, noise ${noise.toFixed(2)}${unit}).`,
    };
  }

  return {
    verdict: "both",
    reason: `Both options passed ${a.command} with real changes. Timing is ignored unless speed is the declared objective; review both solutions to choose.`,
  };
}

export function buildTryBothWorkerPrompt(run: TryBothRun, option: TryBothOption): string {
  const lines = [
    `You are solving one candidate branch of a "Try Both" comparison: ${run.title} (${option.label}).`,
    "",
    "Shared task:",
    run.taskPrompt?.trim() || run.title,
    "",
    "Your candidate strategy:",
    option.prompt,
  ];
  if (run.acceptanceTests?.length) {
    lines.push("", "Acceptance tests (defined before work started; an independent verifier will run them):");
    for (const item of run.acceptanceTests) lines.push(`- ${item}`);
  }
  if (run.acceptanceCommand) {
    lines.push("", `Independent verification command: ${run.acceptanceCommand}`);
  }
  if (run.allowedTools?.length) {
    lines.push("", `Allowed tools scope: ${run.allowedTools.join(", ")}`);
  }
  if (run.baseCommit) {
    lines.push("", `Starting commit: ${run.baseCommit} (tree ${run.baseHash ?? "unknown"})`);
  }
  if (run.timeoutMs) {
    lines.push(`Time limit: ${Math.round(run.timeoutMs / 1000)}s`);
  }
  lines.push(
    "",
    `Work only in your isolated folder: ${option.workspaceDir}`,
    "Make real, minimal edits that satisfy every acceptance test. Unchanged copies are automatically rejected.",
    "Summarize what you changed and how you verified it.",
  );
  return lines.join("\n");
}

function parseModelPick(raw: unknown): ModelPick | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.instanceId !== "string" || !o.instanceId.trim() || typeof o.model !== "string" || !o.model.trim()) return undefined;
  return { instanceId: o.instanceId.trim().slice(0, 120), model: o.model.trim().slice(0, 180) };
}

export async function createTryBothRun(
  dir: string,
  input: unknown,
  now = Date.now(),
  opts?: { knownBotIds?: readonly string[]; host?: TryBothWorkerHost | null; autoDispatch?: boolean },
): Promise<{ ok: true; run: TryBothRun } | { ok: false; error: string }> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "body must be a JSON object" };
  }
  const b = input as Record<string, unknown>;
  const title = typeof b.title === "string" ? b.title.trim().slice(0, 140) : "";
  const optionAPrompt = typeof b.optionA === "string" ? b.optionA.trim().slice(0, 2000) : "";
  const optionBPrompt = typeof b.optionB === "string" ? b.optionB.trim().slice(0, 2000) : "";
  if (!title || !optionAPrompt || !optionBPrompt) {
    return { ok: false, error: "title, optionA, and optionB are required" };
  }

  const rawCwd = typeof b.cwd === "string" ? b.cwd.trim() : "";
  if (rawCwd && (!isAbsolute(rawCwd) || !existsSync(rawCwd))) {
    return { ok: false, error: `Project folder does not exist or is not absolute: ${rawCwd}` };
  }
  const baseCwd = rawCwd ? resolve(rawCwd) : null;
  const acceptanceCommand = typeof b.acceptanceCommand === "string" && b.acceptanceCommand.trim()
    ? b.acceptanceCommand.trim().slice(0, 2000)
    : undefined;
  const acceptanceTests = Array.isArray(b.acceptanceTests)
    ? b.acceptanceTests.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim().slice(0, 400)).slice(0, 20)
    : undefined;
  const allowedTools = Array.isArray(b.allowedTools)
    ? b.allowedTools.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim().slice(0, 80)).slice(0, 30)
    : undefined;
  const preservationRules = Array.isArray(b.preservationRules)
    ? b.preservationRules.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim().slice(0, 300)).slice(0, 20)
    : undefined;
  const protectedPaths = Array.isArray(b.protectedPaths)
    ? b.protectedPaths.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map(normalizeRelPath).filter(Boolean).slice(0, 40)
    : undefined;
  const speedObjective = b.speedObjective === true;
  const performanceTarget = b.performanceTarget && typeof b.performanceTarget === "object" && !Array.isArray(b.performanceTarget)
    && typeof (b.performanceTarget as { metric?: unknown }).metric === "string"
    ? {
        metric: String((b.performanceTarget as { metric: string }).metric).trim().slice(0, 120),
        ...(typeof (b.performanceTarget as { unit?: unknown }).unit === "string" ? { unit: String((b.performanceTarget as { unit: string }).unit).trim().slice(0, 24) } : {}),
        ...(typeof (b.performanceTarget as { noiseFloor?: unknown }).noiseFloor === "number" ? { noiseFloor: Math.max(0, (b.performanceTarget as { noiseFloor: number }).noiseFloor) } : {}),
      }
    : undefined;
  const rawTimeout = typeof b.timeoutMs === "number" && Number.isFinite(b.timeoutMs) ? Math.round(b.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const timeoutMs = Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, rawTimeout));
  const taskPrompt = typeof b.taskPrompt === "string" && b.taskPrompt.trim() ? b.taskPrompt.trim().slice(0, 4000) : title;

  const known = opts?.knownBotIds ? new Set(opts.knownBotIds) : null;
  const workerA = typeof b.workerA === "string" && b.workerA.trim() ? b.workerA.trim().slice(0, 120) : undefined;
  const workerB = typeof b.workerB === "string" && b.workerB.trim() ? b.workerB.trim().slice(0, 120) : undefined;
  if (known) {
    if (workerA && !known.has(workerA)) return { ok: false, error: `Unknown worker for Option A: ${workerA}` };
    if (workerB && !known.has(workerB)) return { ok: false, error: `Unknown worker for Option B: ${workerB}` };
  }

  const rawBundle = b.evaluatorBundle && typeof b.evaluatorBundle === "object" && !Array.isArray(b.evaluatorBundle)
    ? b.evaluatorBundle as { owner?: unknown; command?: unknown; files?: unknown; protectedPaths?: unknown }
    : null;
  const bundleCommand = typeof rawBundle?.command === "string" && rawBundle.command.trim() ? rawBundle.command.trim().slice(0, 2000) : acceptanceCommand;

  const { prereq, isGit, baseCommit, baseTreeHash } = await checkTryBothPrerequisites(baseCwd, bundleCommand);
  if (b.requirePrerequisites === true && !prereq.ok) {
    const failed = prereq.checks.filter((c) => !c.ok).map((c) => c.detail).join("; ");
    return { ok: false, error: `Prerequisites check failed: ${failed}` };
  }

  const id = `try-${randomUUID().slice(0, 8)}`;
  let evaluatorBundle: TryBothEvaluatorBundle | undefined;
  if (rawBundle && rawBundle.files && typeof rawBundle.files === "object" && !Array.isArray(rawBundle.files) && bundleCommand) {
    const files: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawBundle.files as Record<string, unknown>)) {
      if (typeof v === "string") files[k] = v;
    }
    if (Object.keys(files).length > 0) {
      evaluatorBundle = writeReadOnlyEvaluatorBundle(dir, id, {
        owner: typeof rawBundle.owner === "string" ? rawBundle.owner : undefined,
        command: bundleCommand,
        files,
        protectedPaths: [
          ...(protectedPaths ?? []),
          ...(Array.isArray(rawBundle.protectedPaths) ? rawBundle.protectedPaths.filter((x): x is string => typeof x === "string") : []),
        ],
      });
    }
  }
  const root = join(workspacesRoot(dir), id);
  let dirA = join(root, "option-a");
  let dirB = join(root, "option-b");
  let branchA: string | undefined;
  let branchB: string | undefined;
  let isolationMode: "git-worktree" | "copy" | "empty" = baseCwd ? "copy" : "empty";
  let baseHash = baseTreeHash ?? "";
  let baseFiles: Record<string, string> | undefined;

  if (isGit && baseCwd && baseCommit) {
    const [wtA, wtB] = await Promise.all([
      createSessionWorktree(dir, baseCwd, `${title}-opt-a`, baseCommit),
      createSessionWorktree(dir, baseCwd, `${title}-opt-b`, baseCommit),
    ]);
    if (!wtA.ok || !wtB.ok) {
      return { ok: false, error: `Could not create isolated worktrees: ${!wtA.ok ? wtA.reason : (!wtB.ok ? wtB.reason : "unknown")}` };
    }
    dirA = wtA.path;
    dirB = wtB.path;
    branchA = wtA.branch;
    branchB = wtB.branch;
    isolationMode = "git-worktree";
  } else {
    prepareCopiedWorkspace(dirA, baseCwd);
    prepareCopiedWorkspace(dirB, baseCwd);
    const walked = walkDirectoryHashes(dirA);
    baseHash = walked.hash;
    baseFiles = walked.files;
  }

  const optA: TryBothOption = {
    id: "option-a",
    label: typeof b.labelA === "string" && b.labelA.trim() ? b.labelA.trim().slice(0, 60) : "Option A",
    prompt: optionAPrompt,
    workspaceDir: dirA,
    ...(branchA ? { worktreeBranch: branchA } : {}),
    ...(workerA ? { workerId: workerA } : {}),
    ...(typeof b.workerAName === "string" && b.workerAName.trim() ? { workerName: b.workerAName.trim().slice(0, 80) } : {}),
    ...(parseModelPick(b.modelA) ? { model: parseModelPick(b.modelA) } : {}),
    workerStatus: "idle",
    ...(baseCommit ? { baseCommit } : {}),
    baseHash,
  };
  const optB: TryBothOption = {
    id: "option-b",
    label: typeof b.labelB === "string" && b.labelB.trim() ? b.labelB.trim().slice(0, 60) : "Option B",
    prompt: optionBPrompt,
    workspaceDir: dirB,
    ...(branchB ? { worktreeBranch: branchB } : {}),
    ...(workerB ? { workerId: workerB } : {}),
    ...(typeof b.workerBName === "string" && b.workerBName.trim() ? { workerName: b.workerBName.trim().slice(0, 80) } : {}),
    ...(parseModelPick(b.modelB) ? { model: parseModelPick(b.modelB) } : {}),
    workerStatus: "idle",
    ...(baseCommit ? { baseCommit } : {}),
    baseHash,
  };

  const allProtectedPaths = [...new Set([...(protectedPaths ?? []), ...(evaluatorBundle?.protectedPaths ?? [])])].sort();
  const protectedInputHashes = hashProtectedInputs(baseCwd ?? dirA, allProtectedPaths);
  const frozenContract: TryBothFrozenContract = {
    frozenAt: now,
    ...(baseCommit ? { baseCommit } : {}),
    baseHash,
    dependencyHash: computeDependencyHash(baseCwd),
    taskPrompt,
    allowedTools: allowedTools ?? [],
    timeoutMs,
    preservationRules: preservationRules ?? [],
    requiredTests: acceptanceTests ?? [],
    ...(bundleCommand ? { acceptanceCommand: bundleCommand } : {}),
    protectedInputHashes,
    ...(evaluatorBundle ? { evaluatorManifestHash: evaluatorBundle.manifestHash } : {}),
  };

  const run: TryBothRun = {
    id,
    title,
    taskPrompt,
    baseCwd,
    ...(baseCommit ? { baseCommit } : {}),
    baseHash,
    ...(baseFiles ? { baseFiles } : {}),
    isolationMode,
    ...(acceptanceTests?.length ? { acceptanceTests } : {}),
    ...(bundleCommand ? { acceptanceCommand: bundleCommand } : {}),
    ...(preservationRules?.length ? { preservationRules } : {}),
    ...(allProtectedPaths.length ? { protectedPaths: allProtectedPaths } : {}),
    ...(evaluatorBundle ? { evaluatorBundle } : {}),
    frozenContract,
    timeoutMs,
    ...(allowedTools?.length ? { allowedTools } : {}),
    speedObjective,
    ...(performanceTarget ? { performanceTarget } : {}),
    prerequisites: prereq,
    options: [optA, optB],
    verdict: "pending",
    verdictReason: isolationMode === "git-worktree"
      ? `Frozen comparison contract at ${baseCommit?.slice(0, 10)}; isolated Git worktrees ready.`
      : "Frozen comparison contract created; isolated workspaces ready.",
    createdAt: now,
  };
  saveTryBothRuns(dir, [run, ...readTryBothRuns(dir)]);

  const shouldDispatch = opts?.autoDispatch === true || b.dispatch === true;
  if (shouldDispatch) {
    const host = opts?.host ?? tryBothHost();
    if (!host) return { ok: false, error: "Try Both worker runner is not ready yet." };
    const defaultBot = opts?.knownBotIds?.[0];
    const resolvedA = workerA ?? defaultBot;
    const resolvedB = workerB ?? opts?.knownBotIds?.[1] ?? defaultBot;
    if (!resolvedA || !resolvedB) {
      return { ok: false, error: "Assign workers for Option A and Option B before dispatching." };
    }
    const dispatched = await dispatchTryBothRun(dir, run.id, host, {
      workerA: resolvedA,
      workerB: resolvedB,
      now,
      autoEvaluate: b.autoEvaluate !== false,
    });
    if (!dispatched.ok) return { ok: false, error: dispatched.error };
    return { ok: true, run: dispatched.run };
  }

  return { ok: true, run };
}

async function runSingleWorker(
  host: TryBothWorkerHost,
  run: TryBothRun,
  option: TryBothOption,
  workerId: string,
  timeoutMs: number,
  nowFn: () => number,
): Promise<TryBothOption> {
  const startedAt = nowFn();
  const prompt = buildTryBothWorkerPrompt(run, option);
  let threadId: string | undefined;
  try {
    threadId = await host.createThread(
      workerId,
      `Try Both · ${run.title} (${option.label})`,
      option.workspaceDir,
      option.model,
    );
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      host.run(workerId, threadId, prompt),
      new Promise<{ ok: false; text: string }>((resolveTimeout) => {
        timer = setTimeout(() => {
          timedOut = true;
          void host.stop(workerId, threadId!).catch(() => undefined);
          resolveTimeout({ ok: false, text: `Worker timed out after ${Math.round(timeoutMs / 1000)}s.` });
        }, timeoutMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    const finishedAt = nowFn();
    const snap = await snapshotWorkspace(option.workspaceDir, {
      baseCommit: run.baseCommit,
      baseHash: option.baseHash ?? run.baseHash,
      baseFiles: run.baseFiles,
    });
    return {
      ...option,
      workerId,
      threadId,
      workerStatus: timedOut ? "timed_out" : outcome.ok ? "completed" : "failed",
      workerReply: outcome.text.slice(0, 4000),
      ...(outcome.ok ? {} : { workerError: outcome.text.slice(0, 1000) }),
      workerDurationMs: Math.max(0, finishedAt - startedAt),
      dispatchedAt: startedAt,
      finishedAt,
      outputHash: snap.hash,
      changed: snap.changed,
      changedFiles: snap.changedFiles,
      rejectedUnchanged: !snap.changed,
    };
  } catch (error) {
    const finishedAt = nowFn();
    const msg = error instanceof Error ? error.message : String(error);
    return {
      ...option,
      workerId,
      ...(threadId ? { threadId } : {}),
      workerStatus: "failed",
      workerError: msg.slice(0, 1000),
      workerDurationMs: Math.max(0, finishedAt - startedAt),
      dispatchedAt: startedAt,
      finishedAt,
    };
  }
}

/** Dispatches BOTH Try Both workers concurrently into their isolated workspaces under the same time limit and brief. */
export async function dispatchTryBothRun(
  dir: string,
  id: string,
  host: TryBothWorkerHost,
  options?: {
    workerA?: string;
    workerB?: string;
    autoEvaluate?: boolean;
    verifier?: (cwd: string) => Promise<VerifyResult>;
    command?: VerifyCommand | null;
    now?: number;
  },
): Promise<{ ok: true; run: TryBothRun } | { ok: false; status: number; error: string }> {
  const all = readTryBothRuns(dir);
  const idx = all.findIndex((r) => r.id === id);
  if (idx === -1) return { ok: false, status: 404, error: "No such Try Both run" };

  const current = all[idx]!;
  const workerA = options?.workerA?.trim() || current.options[0].workerId;
  const workerB = options?.workerB?.trim() || current.options[1].workerId;
  if (!workerA || !workerB) {
    return { ok: false, status: 400, error: "workerA and workerB are required to dispatch Try Both workers." };
  }

  const startedAt = options?.now ?? Date.now();
  const timeoutMs = current.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const runningState: TryBothRun = {
    ...current,
    verdict: "running",
    verdictReason: `Dispatched ${workerA} and ${workerB} in parallel (${Math.round(timeoutMs / 1000)}s limit).`,
    dispatchedAt: startedAt,
    options: [
      { ...current.options[0], workerId: workerA, workerStatus: "dispatched", dispatchedAt: startedAt },
      { ...current.options[1], workerId: workerB, workerStatus: "dispatched", dispatchedAt: startedAt },
    ],
  };
  const nextRunning = [...all];
  nextRunning[idx] = runningState;
  saveTryBothRuns(dir, nextRunning);

  const nowFn = () => (options?.now !== undefined ? options.now : Date.now());
  const [optA, optB] = await Promise.all([
    runSingleWorker(host, runningState, runningState.options[0], workerA, timeoutMs, nowFn),
    runSingleWorker(host, runningState, runningState.options[1], workerB, timeoutMs, nowFn),
  ]);

  const latestAll = readTryBothRuns(dir);
  const latestIdx = latestAll.findIndex((r) => r.id === id);
  const targetIdx = latestIdx >= 0 ? latestIdx : idx;
  const afterDispatch: TryBothRun = {
    ...(latestIdx >= 0 ? latestAll[latestIdx]! : runningState),
    options: [optA, optB],
    verdict: "pending",
    verdictReason: "Both workers finished; awaiting independent verification.",
  };
  const saved = [...latestAll];
  saved[targetIdx] = afterDispatch;
  saveTryBothRuns(dir, saved);

  if (options?.autoEvaluate !== false) {
    return evaluateTryBothRun(dir, id, {
      command: options?.command,
      verifier: options?.verifier,
      now: options?.now,
    });
  }
  return { ok: true, run: afterDispatch };
}

async function runAcceptanceCommandAsVerify(cwd: string, command: string, timeoutMs: number): Promise<VerifyResult> {
  const startedAt = Date.now();
  try {
    const res = await runCommand(cwd, command, { timeoutMs });
    const durationMs = Date.now() - startedAt;
    if (res.code === 0 && !res.timedOut) {
      return { ok: true, status: "passed", command, durationMs, errorCount: 0, errors: [] };
    }
    const errors = extractVerifyErrors(res.output, "");
    if (res.timedOut) errors.unshift(`Timed out after ${Math.round(timeoutMs / 1000)}s.`);
    if (errors.length === 0) errors.push(`Command exited with code ${res.code ?? "unknown"}.`);
    return {
      ok: false,
      status: res.timedOut ? "skipped" : "failed",
      command,
      durationMs,
      errorCount: errors.length,
      errors,
      ...(res.timedOut ? { skipped: "Timed out" } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      status: "failed",
      command,
      durationMs: Date.now() - startedAt,
      errorCount: 1,
      errors: [error instanceof Error ? error.message : String(error)],
    };
  }
}

async function evaluateCandidateInIsolatedSandbox(
  dir: string,
  run: TryBothRun,
  option: TryBothOption,
  snap: WorkspaceSnapshot,
  runCheck: (cwd: string) => Promise<VerifyResult>,
): Promise<{ verify: VerifyResult; tamperedPaths: string[]; patch?: string }> {
  const protectedHashes = run.frozenContract?.protectedInputHashes ?? {};
  const protectedSet = new Set([...Object.keys(protectedHashes), ...(run.protectedPaths ?? [])].map(normalizeRelPath));
  const tamperedPaths = detectTamperedProtectedPaths(option.workspaceDir, protectedHashes);
  let patch: string | undefined;
  if (run.baseCommit && existsSync(option.workspaceDir)) {
    const diffRes = await git(option.workspaceDir, ["diff", run.baseCommit]);
    if (diffRes.ok && diffRes.out) patch = diffRes.out.slice(0, 32_000);
  }

  const bundle = run.evaluatorBundle;
  if (!bundle && tamperedPaths.length === 0) {
    const verify = await runCheck(option.workspaceDir);
    const afterTamper = detectTamperedProtectedPaths(option.workspaceDir, protectedHashes);
    if (afterTamper.length > 0) {
      return {
        verify: {
          ok: false,
          status: "failed",
          command: verify.command,
          durationMs: verify.durationMs,
          errorCount: 1,
          errors: [`Protected inputs changed during evaluation: ${afterTamper.join(", ")}`],
        },
        tamperedPaths: afterTamper,
        patch,
      };
    }
    return { verify, tamperedPaths: [], patch };
  }

  // Verify read-only evaluator bundle integrity BEFORE running.
  if (bundle && !verifyEvaluatorBundleOnDisk(bundle)) {
    return {
      verify: {
        ok: false,
        status: "failed",
        command: bundle.command,
        durationMs: 0,
        errorCount: 1,
        errors: ["Independent evaluator bundle integrity check failed before execution."],
      },
      tamperedPaths: [...new Set([...tamperedPaths, ...bundle.protectedPaths])],
      patch,
    };
  }

  // Apply ONLY non-protected candidate edits onto a fresh isolated copy and overlay the read-only evaluator bundle!
  const sandboxDir = join(evaluatorsRoot(dir), `${run.id}-eval-${option.id}-${randomUUID().slice(0, 6)}`);
  try {
    prepareCopiedWorkspace(sandboxDir, run.baseCwd);
    for (const rel of snap.changedFiles) {
      const norm = normalizeRelPath(rel);
      if (protectedSet.has(norm)) continue; // Never copy worker edits to protected evaluator/test files!
      const src = join(option.workspaceDir, norm);
      const dst = join(sandboxDir, norm);
      if (existsSync(src)) {
        mkdirSync(dirname(dst), { recursive: true });
        writeFileSync(dst, readFileSync(src));
      } else if (existsSync(dst)) {
        rmSync(dst, { force: true });
      }
    }
    if (bundle) {
      for (const [rel, content] of Object.entries(bundle.files)) {
        const dst = join(sandboxDir, rel);
        mkdirSync(dirname(dst), { recursive: true });
        writeFileSync(dst, content, "utf8");
      }
    }
    const preBundleHash = bundle ? hashProtectedInputs(sandboxDir, Object.keys(bundle.files)) : {};
    const verify = await runCheck(sandboxDir);
    const postBundleTamper = bundle ? detectTamperedProtectedPaths(sandboxDir, preBundleHash) : [];
    const postDiskOk = bundle ? verifyEvaluatorBundleOnDisk(bundle) : true;
    if (!postDiskOk || postBundleTamper.length > 0) {
      return {
        verify: {
          ok: false,
          status: "failed",
          command: verify.command,
          durationMs: verify.durationMs,
          errorCount: 1,
          errors: [`Evaluator bundle modified during evaluation: ${postBundleTamper.join(", ") || "manifest mismatch"}`],
        },
        tamperedPaths: [...new Set([...tamperedPaths, ...postBundleTamper])],
        patch,
      };
    }
    return { verify, tamperedPaths, patch };
  } finally {
    rmSync(sandboxDir, { recursive: true, force: true });
  }
}

export async function evaluateTryBothRun(
  dir: string,
  id: string,
  options?: {
    command?: VerifyCommand | null;
    acceptanceCommand?: string;
    speedObjective?: boolean;
    performanceTarget?: TryBothPerformanceTarget;
    matchedRuns?: readonly TryBothMatchedRun[];
    verifier?: (cwd: string) => Promise<VerifyResult>;
    now?: number;
  },
): Promise<{ ok: true; run: TryBothRun } | { ok: false; status: number; error: string }> {
  const all = readTryBothRuns(dir);
  const idx = all.findIndex((r) => r.id === id);
  if (idx === -1) return { ok: false, status: 404, error: "No such Try Both run" };

  const current = all[idx]!;
  const acceptanceCommand = options?.acceptanceCommand?.trim() || current.evaluatorBundle?.command || current.acceptanceCommand;
  const speedObjective = options?.speedObjective !== undefined ? options.speedObjective : Boolean(current.speedObjective);
  const performanceTarget = options?.performanceTarget ?? current.performanceTarget;
  const timeoutMs = current.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const [snapA, snapB] = await Promise.all([
    snapshotWorkspace(current.options[0].workspaceDir, {
      baseCommit: current.baseCommit,
      baseHash: current.options[0].baseHash ?? current.baseHash,
      baseFiles: current.baseFiles,
    }),
    snapshotWorkspace(current.options[1].workspaceDir, {
      baseCommit: current.baseCommit,
      baseHash: current.options[1].baseHash ?? current.baseHash,
      baseFiles: current.baseFiles,
    }),
  ]);

  const runCheck = options?.verifier
    ?? (acceptanceCommand
      ? (cwd: string) => runAcceptanceCommandAsVerify(cwd, acceptanceCommand, timeoutMs)
      : (cwd: string) => runPostEditVerify(cwd, options?.command !== undefined ? { command: options.command } : undefined));

  const [evalA, evalB] = await Promise.all([
    evaluateCandidateInIsolatedSandbox(dir, current, current.options[0], snapA, runCheck),
    evaluateCandidateInIsolatedSandbox(dir, current, current.options[1], snapB, runCheck),
  ]);
  const verifyA = evalA.verify;
  const verifyB = evalB.verify;

  const aTimedOut = current.options[0].workerStatus === "timed_out" || verifyA.skipped === "Timed out";
  const bTimedOut = current.options[1].workerStatus === "timed_out" || verifyB.skipped === "Timed out";

  const decided = decideTryBothVerdict(verifyA, verifyB, {
    aChanged: snapA.changed,
    bChanged: snapB.changed,
    aTampered: evalA.tamperedPaths.length > 0,
    bTampered: evalB.tamperedPaths.length > 0,
    speedObjective,
    performanceTarget,
    matchedRuns: options?.matchedRuns ?? current.matchedRuns,
    aTimedOut,
    bTimedOut,
  });

  const updated: TryBothRun = {
    ...current,
    ...(acceptanceCommand ? { acceptanceCommand } : {}),
    speedObjective,
    ...(performanceTarget ? { performanceTarget } : {}),
    ...(options?.matchedRuns ? { matchedRuns: [...options.matchedRuns] } : {}),
    options: [
      {
        ...current.options[0],
        outputHash: snapA.hash,
        changed: snapA.changed,
        changedFiles: snapA.changedFiles,
        ...(evalA.patch ? { patch: evalA.patch } : {}),
        rejectedUnchanged: !snapA.changed,
        evaluatorTampered: evalA.tamperedPaths.length > 0,
        ...(evalA.tamperedPaths.length ? { tamperedPaths: evalA.tamperedPaths } : {}),
        verify: verifyA,
      },
      {
        ...current.options[1],
        outputHash: snapB.hash,
        changed: snapB.changed,
        changedFiles: snapB.changedFiles,
        ...(evalB.patch ? { patch: evalB.patch } : {}),
        rejectedUnchanged: !snapB.changed,
        evaluatorTampered: evalB.tamperedPaths.length > 0,
        ...(evalB.tamperedPaths.length ? { tamperedPaths: evalB.tamperedPaths } : {}),
        verify: verifyB,
      },
    ],
    verdict: decided.verdict,
    verdictReason: decided.reason,
    evaluatedAt: options?.now ?? Date.now(),
  };
  const next = [...all];
  next[idx] = updated;
  saveTryBothRuns(dir, next);
  return { ok: true, run: updated };
}
