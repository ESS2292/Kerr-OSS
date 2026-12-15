import { execFile } from "node:child_process";
import { evaluateAaSelfCheck, type AaSelfCheckResult, type MetricDirection, type StructuredMeasurement } from "./improvement-metric.ts";
import { runCommand, type RunResult } from "./run-command.ts";
import { createSessionWorktree, type WorktreeResult } from "./worktrees.ts";

const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const TRUNCATED_RE = /…\s*output cut at/i;
const TEST_SUMMARY_LINE_RE = /\b(?:passed|failed|skipped|tests?|specs?|assertions?|suites?|errors?|warnings?)\b/i;

function git(cwd: string, args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, windowsHide: true, timeout: 20_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: !error, out: String(stdout).trim(), err: String(stderr).trim() || (error?.message ?? "") });
    });
  });
}

export function validCandidateRef(ref: string): boolean {
  return REF.test(ref) && !ref.includes("..");
}

export async function resolveCommit(repo: string, ref: string): Promise<string | null> {
  if (!validCandidateRef(ref)) return null;
  const result = await git(repo, ["rev-parse", "--verify", `${ref}^{commit}`]);
  return result.ok && /^[a-f0-9]{40,64}$/.test(result.out) ? result.out : null;
}

export function changedTestFiles(files: readonly string[]): boolean {
  return files.some((file) => /(^|\/)(__tests__|tests?)\//i.test(file) || /\.(?:test|spec)\.[^/]+$/i.test(file));
}

export interface ExpectedMeasurement {
  metric?: string;
  unit?: string;
  direction?: MetricDirection;
  caseId?: string;
  runId?: string;
}

export type StructuredParseResult =
  | { ok: true; measurement: StructuredMeasurement; rawOutput: string }
  | { ok: false; outcome: "invalid"; reason: string; hardError?: boolean; rawOutput: string };

/**
 * Proposal 01: Strictly parses ONE structured JSON measurement containing
 * { metric, value, unit, direction, caseId, runId }.
 * Preserves raw output and rejects ambiguous text, repeated results, missing fields,
 * unit/metric/direction/ID mismatches, and truncated output.
 */
export function parseStructuredMeasurement(
  output: string,
  expected?: ExpectedMeasurement,
  options?: { truncated?: boolean },
): StructuredParseResult {
  const rawOutput = output;
  if (options?.truncated || TRUNCATED_RE.test(output)) {
    return { ok: false, outcome: "invalid", reason: "Measurement output was truncated.", hardError: true, rawOutput };
  }

  const lines = output.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) {
    return { ok: false, outcome: "invalid", reason: "Measurement output was empty.", rawOutput };
  }

  const jsonObjects: Record<string, unknown>[] = [];
  for (const line of lines) {
    if (!line.startsWith("{") || !line.endsWith("}")) continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        jsonObjects.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Not valid JSON line
    }
  }

  // Also support pretty-printed single JSON document across multiple lines.
  if (jsonObjects.length === 0 && output.trim().startsWith("{") && output.trim().endsWith("}")) {
    try {
      const parsed = JSON.parse(output.trim()) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        jsonObjects.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Not valid JSON
    }
  }

  if (jsonObjects.length === 0) {
    return {
      ok: false,
      outcome: "invalid",
      reason: "Ambiguous unstructured output: expected one structured JSON measurement with metric, value, unit, direction, caseId, and runId.",
      rawOutput,
    };
  }
  if (jsonObjects.length > 1) {
    return {
      ok: false,
      outcome: "invalid",
      reason: `Repeated structured measurements (${jsonObjects.length} objects found); expected exactly one.`,
      hardError: true,
      rawOutput,
    };
  }

  const obj = jsonObjects[0]!;
  const hasStructuredKeys = "metric" in obj || "name" in obj || "unit" in obj || "direction" in obj || "caseId" in obj || "runId" in obj;
  const metric = typeof obj.metric === "string" && obj.metric.trim()
    ? obj.metric.trim()
    : typeof obj.name === "string" && obj.name.trim()
      ? obj.name.trim()
      : "";
  const value = typeof obj.value === "number" && Number.isFinite(obj.value) ? obj.value : null;
  const unit = typeof obj.unit === "string" ? obj.unit.trim() : "";
  const direction = obj.direction === "lower" || obj.direction === "higher" ? obj.direction : null;
  const caseId = typeof obj.caseId === "string" ? obj.caseId.trim() : "";
  const runId = typeof obj.runId === "string" ? obj.runId.trim() : "";

  const missing: string[] = [];
  if (!metric) missing.push("metric");
  if (value === null) missing.push("value");
  if (!unit) missing.push("unit");
  if (!direction) missing.push("direction");
  if (!caseId) missing.push("caseId");
  if (!runId) missing.push("runId");
  if (missing.length > 0) {
    return {
      ok: false,
      outcome: "invalid",
      reason: `Structured measurement missing required field(s): ${missing.join(", ")}.`,
      ...(hasStructuredKeys ? { hardError: true } : {}),
      rawOutput,
    };
  }

  if (expected?.metric && metric.toLowerCase() !== expected.metric.trim().toLowerCase()) {
    return { ok: false, outcome: "invalid", reason: `Metric name mismatch: expected "${expected.metric}", got "${metric}".`, hardError: true, rawOutput };
  }
  if (expected?.unit && unit.toLowerCase() !== expected.unit.trim().toLowerCase()) {
    return { ok: false, outcome: "invalid", reason: `Unit mismatch: expected "${expected.unit}", got "${unit}".`, hardError: true, rawOutput };
  }
  if (expected?.direction && direction !== expected.direction) {
    return { ok: false, outcome: "invalid", reason: `Direction mismatch: expected "${expected.direction}", got "${direction}".`, hardError: true, rawOutput };
  }
  if (expected?.caseId && caseId !== expected.caseId.trim()) {
    return { ok: false, outcome: "invalid", reason: `Case ID mismatch: expected "${expected.caseId}", got "${caseId}".`, hardError: true, rawOutput };
  }
  if (expected?.runId && runId !== expected.runId.trim()) {
    return { ok: false, outcome: "invalid", reason: `Run ID mismatch: expected "${expected.runId}", got "${runId}".`, hardError: true, rawOutput };
  }

  return {
    ok: true,
    measurement: { metric, value: value!, unit, direction: direction!, caseId, runId },
    rawOutput,
  };
}

/**
 * Extracts a numeric metric value while rejecting truncated output, repeated JSON objects,
 * and ambiguous trailing test-summary lines (such as "210 ms\nPassed 12 tests").
 */
export function parseMetricValue(output: string, options?: { truncated?: boolean }): number | null {
  if (options?.truncated || TRUNCATED_RE.test(output)) return null;
  const lines = output.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) return null;

  const jsonValues: number[] = [];
  for (const line of lines) {
    if (!line.startsWith("{") || !line.endsWith("}")) continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof (parsed as { value?: unknown }).value === "number") {
        const val = (parsed as { value: number }).value;
        if (Number.isFinite(val)) jsonValues.push(val);
      }
    } catch {
      // not JSON
    }
  }
  if (jsonValues.length > 1) return null;
  if (jsonValues.length === 1) return jsonValues[0]!;

  const last = lines.at(-1) ?? "";
  // Never confuse a trailing test/suite summary count (e.g. "Passed 12 tests") for a metric!
  if (TEST_SUMMARY_LINE_RE.test(last)) return null;
  // Also reject ambiguous multi-number unstructured trailing lines when there are multiple distinct numbers.
  const matches = [...last.matchAll(/-?\d+(?:\.\d+)?/g)].map((match) => Number(match[0])).filter(Number.isFinite);
  if (matches.length !== 1) {
    // Allow "p95 141.5 ms" where the first token is a label with digits like p95/p99 followed by one numeric value.
    const labeled = /^(?:p\d+|metric|latency|score|throughput|time)\s*[:=]?\s*(-?\d+(?:\.\d+)?)(?:\s*[a-z/%]+)?$/i.exec(last);
    if (labeled?.[1]) {
      const num = Number(labeled[1]);
      return Number.isFinite(num) ? num : null;
    }
    return null;
  }
  return matches[0]!;
}

export interface MeasurementInput {
  dataDir: string;
  repo: string;
  baseCommit: string;
  candidateRef: string;
  label: string;
  metricCommand: string;
  testCommand: string;
  expectedMetric?: ExpectedMeasurement & { requireStructured?: boolean };
  timeoutMs?: number;
}

export interface WorktreeMeasurementInput {
  dataDir: string;
  repo: string;
  baseCommit: string;
  worktree: string;
  branch: string;
  label: string;
  metricCommand: string;
  testCommand: string;
  expectedMetric?: ExpectedMeasurement & { requireStructured?: boolean };
  timeoutMs?: number;
}

export interface MeasurementResult {
  value: number | null;
  valid?: boolean;
  invalidReason?: string;
  structured?: StructuredMeasurement;
  testsPassed: boolean;
  changedTests: boolean;
  files: string[];
  worktree: string;
  branch: string;
  metricOutput: string;
  testOutput: string;
}

export interface MeasurementDeps {
  worktree?: (dataDir: string, repo: string, title: string, baseCommit: string) => Promise<WorktreeResult>;
  run?: (cwd: string, command: string, options: { timeoutMs: number }) => Promise<RunResult>;
  resolve?: (repo: string, ref: string) => Promise<string | null>;
}

/** Measures one committed candidate in a fresh Kerr worktree. It never edits the user's checkout. */
export async function measureImprovementCandidate(input: MeasurementInput, deps: MeasurementDeps = {}): Promise<MeasurementResult> {
  const resolve = deps.resolve ?? resolveCommit;
  const commit = await resolve(input.repo, input.candidateRef);
  if (!commit) throw new Error("Candidate must be a local branch or commit in this repository");
  const diff = await git(input.repo, ["diff", "--name-only", input.baseCommit, commit]);
  if (!diff.ok) throw new Error(diff.err || "Could not compare the candidate with the baseline");
  const files = diff.out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const worktree = deps.worktree ?? createSessionWorktree;
  const made = await worktree(input.dataDir, input.repo, `improve-${input.label}`, commit);
  if (!made.ok) throw new Error(made.reason);
  return runWorktreeMeasurement({
    repo: input.repo,
    baseCommit: input.baseCommit,
    worktree: made.path,
    branch: made.branch,
    label: input.label,
    metricCommand: input.metricCommand,
    testCommand: input.testCommand,
    expectedMetric: input.expectedMetric,
    timeoutMs: input.timeoutMs,
  }, files, deps);
}

/** Measures an existing worktree, including uncommitted and untracked files. */
export async function measureWorktreeCandidate(
  input: WorktreeMeasurementInput,
  deps: MeasurementDeps = {},
): Promise<MeasurementResult> {
  const tracked = await git(input.worktree, ["diff", "--name-only", input.baseCommit]);
  const untracked = await git(input.worktree, ["ls-files", "--others", "--exclude-standard"]);
  const files = [...new Set([
    ...(tracked.ok ? tracked.out.split(/\r?\n/) : []),
    ...(untracked.ok ? untracked.out.split(/\r?\n/) : []),
  ].map((line) => line.trim()).filter(Boolean))];
  return runWorktreeMeasurement(input, files, deps);
}

async function runWorktreeMeasurement(
  input: Omit<WorktreeMeasurementInput, "dataDir"> & { dataDir?: string },
  files: string[],
  deps: MeasurementDeps,
): Promise<MeasurementResult> {
  const run = deps.run ?? runCommand;
  const timeoutMs = input.timeoutMs ?? 120_000;
  const metric = await run(input.worktree, input.metricCommand, { timeoutMs });
  if (metric.code !== 0 || metric.timedOut) {
    throw new Error(metric.timedOut ? "The metric command timed out" : `The metric command failed (${metric.code ?? "no exit code"})`);
  }

  const structuredCheck = parseStructuredMeasurement(metric.output, input.expectedMetric, { truncated: metric.truncated });
  let value: number | null;
  let valid = true;
  let invalidReason: string | undefined;
  let structured: StructuredMeasurement | undefined;

  if (structuredCheck.ok) {
    value = structuredCheck.measurement.value;
    structured = structuredCheck.measurement;
  } else if (input.expectedMetric?.requireStructured || structuredCheck.hardError) {
    value = null;
    valid = false;
    invalidReason = structuredCheck.reason;
  } else {
    const legacy = parseMetricValue(metric.output, { truncated: metric.truncated });
    if (legacy === null) {
      value = null;
      valid = false;
      invalidReason = structuredCheck.reason;
    } else {
      value = legacy;
    }
  }

  const tests = await run(input.worktree, input.testCommand, { timeoutMs });
  return {
    value,
    valid,
    ...(invalidReason ? { invalidReason } : {}),
    ...(structured ? { structured } : {}),
    testsPassed: tests.code === 0 && !tests.timedOut,
    changedTests: changedTestFiles(files),
    files,
    worktree: input.worktree,
    branch: input.branch,
    metricOutput: metric.output.slice(0, 4_000),
    testOutput: tests.output.slice(0, 4_000),
  };
}

export interface AaSelfCheckRunInput {
  dataDir: string;
  repo: string;
  baseCommit: string;
  metricCommand: string;
  testCommand: string;
  direction: MetricDirection;
  tolerance?: number;
  expectedMetric?: ExpectedMeasurement & { requireStructured?: boolean };
  timeoutMs?: number;
}

export interface AaSelfCheckRunOutcome {
  aaCheck: AaSelfCheckResult;
  samples: {
    orderAB: { copyA: number; copyB: number };
    orderBA: { copyA: number; copyB: number };
  };
  measurements: MeasurementResult[];
}

/**
 * Proposal 03: Runs two identical baseline copies in BOTH orders (AB then BA) through the actual
 * measurement runner with matching host and limits, then feeds recorded samples into evaluateAaSelfCheck.
 */
export async function runAaSelfCheck(
  input: AaSelfCheckRunInput,
  deps: MeasurementDeps & { measure?: typeof measureImprovementCandidate } = {},
): Promise<AaSelfCheckRunOutcome> {
  const measureFn = deps.measure ?? ((mInput: MeasurementInput) => measureImprovementCandidate(mInput, deps));
  const common = {
    dataDir: input.dataDir,
    repo: input.repo,
    baseCommit: input.baseCommit,
    candidateRef: input.baseCommit,
    metricCommand: input.metricCommand,
    testCommand: input.testCommand,
    expectedMetric: input.expectedMetric,
    timeoutMs: input.timeoutMs,
  };

  // Order AB: identical baseline copyA first, identical baseline copyB second.
  const abA = await measureFn({ ...common, label: "aa-ab-copyA" });
  const abB = await measureFn({ ...common, label: "aa-ab-copyB" });
  // Order BA: identical baseline copyB first, identical baseline copyA second.
  const baB = await measureFn({ ...common, label: "aa-ba-copyB" });
  const baA = await measureFn({ ...common, label: "aa-ba-copyA" });

  const measurements = [abA, abB, baB, baA];
  const samples = {
    orderAB: { copyA: abA.valid === false ? NaN : (abA.value ?? NaN), copyB: abB.valid === false ? NaN : (abB.value ?? NaN) },
    orderBA: { copyA: baA.valid === false ? NaN : (baA.value ?? NaN), copyB: baB.valid === false ? NaN : (baB.value ?? NaN) },
  };
  const aaCheck = evaluateAaSelfCheck({
    orderAB: samples.orderAB,
    orderBA: samples.orderBA,
    direction: input.direction,
    tolerance: input.tolerance,
  });
  return { aaCheck, samples, measurements };
}
