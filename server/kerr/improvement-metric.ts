export type MetricDirection = "lower" | "higher";
export type MeasurementOutcome = "improved" | "worse" | "within-noise" | "invalid";

export interface StructuredMeasurement {
  metric: string;
  value: number;
  unit: string;
  direction: MetricDirection;
  caseId: string;
  runId: string;
}

export interface CalibrationInput {
  samples: readonly number[];
  direction: MetricDirection;
  metricName?: string;
  unit?: string;
  /** A supplied, known-good change used to prove the ruler can detect a real win. */
  knownWin?: { value: number; testsPassed: boolean };
}

export interface ImprovementCalibration {
  baseline: number;
  noiseBand: number;
  direction: MetricDirection;
  metricName?: string;
  unit?: string;
  trusted: boolean;
  knownWin?: { passed: boolean; value: number };
}

export interface ReplaySuiteResult {
  /** Did the candidate fix the observed known failure? */
  knownFailureFixed: boolean;
  /** Did the passing control continue to pass unchanged? */
  passingControlPassed: boolean;
  /** Did an unseen counterexample pass without regressing or overfitting? */
  unseenCounterexamplePassed: boolean;
  /** Optional quality score delta vs current version (negative means worse quality and blocks adoption). */
  qualityDelta?: number;
}

export interface ImprovementCandidate {
  value: number | null;
  testsPassed: boolean;
  /** The candidate changed the test or verification inputs. Never keep these. */
  changedTests: boolean;
  /** The candidate broadened tool/policy/approval permissions. Never keep these. */
  broaderPermissions?: boolean;
  /** The candidate weakened an existing check or guard. Never keep these. */
  weakenedChecks?: boolean;
  /** Optional replay results across known failure, passing control, and unseen counterexample. */
  replay?: ReplaySuiteResult;
  /** Optional structured measurement verification metadata (Proposal 01 & 02). */
  valid?: boolean;
  invalidReason?: string;
  metricName?: string;
  unit?: string;
  direction?: MetricDirection;
  structured?: StructuredMeasurement;
  files: readonly string[];
}

export type ImprovementVerdict = "keep" | "revert" | "inconclusive";

export interface ImprovementDecision {
  verdict: ImprovementVerdict;
  /** Clear user-facing classification separating Improved, Worse, Within noise, and Invalid. */
  outcome: MeasurementOutcome;
  reason: string;
  delta?: number;
  deltaPercent?: number;
  unit?: string;
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function stddev(values: readonly number[], average: number): number {
  if (values.length < 2) return 0;
  const variance = values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function isWin(direction: MetricDirection, baseline: number, value: number, band: number): boolean {
  return direction === "lower" ? value <= baseline - band : value >= baseline + band;
}

function isLoss(direction: MetricDirection, baseline: number, value: number, band: number): boolean {
  return direction === "lower" ? value >= baseline + band : value <= baseline - band;
}

function formatAmount(value: number, unit?: string): string {
  const rounded = Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, "");
  return unit ? `${rounded} ${unit}` : rounded;
}

/** Returns any permission entries added compared to the prior known-good version. */
export function detectBroaderPermissions(before: readonly string[], after: readonly string[]): string[] {
  const prev = new Set(before.map((p) => p.trim().toLowerCase()).filter(Boolean));
  const added: string[] = [];
  for (const raw of after) {
    const clean = raw.trim();
    if (clean && !prev.has(clean.toLowerCase()) && !added.includes(clean)) {
      added.push(clean);
    }
  }
  return added;
}

/** Calibrates the ruler before any candidate can be kept. */
export function calibrateMetric(input: CalibrationInput): ImprovementCalibration {
  const finite = input.samples.filter((value) => Number.isFinite(value));
  const meta = {
    ...(input.metricName?.trim() ? { metricName: input.metricName.trim() } : {}),
    ...(input.unit?.trim() ? { unit: input.unit.trim() } : {}),
  };
  if (finite.length < 2) {
    return {
      baseline: finite[0] ?? 0,
      noiseBand: 0,
      direction: input.direction,
      ...meta,
      trusted: false,
      ...(input.knownWin ? { knownWin: { passed: false, value: input.knownWin.value } } : {}),
    };
  }
  const baseline = mean(finite);
  // Three sample standard deviations, with a small floor for perfectly flat samples.
  const noiseBand = Math.max(stddev(finite, baseline) * 3, Math.abs(baseline) * 0.01, 0.000001);
  const knownWin = input.knownWin
    ? { value: input.knownWin.value, passed: input.knownWin.testsPassed && isWin(input.direction, baseline, input.knownWin.value, noiseBand) }
    : undefined;
  return {
    baseline,
    noiseBand,
    direction: input.direction,
    ...meta,
    trusted: knownWin?.passed === true,
    ...(knownWin ? { knownWin } : {}),
  };
}

function insideAllowlist(file: string, allowlist: readonly string[]): boolean {
  const normalized = file.replace(/\\/g, "/").replace(/^\.\//, "");
  return allowlist.some((entry) => {
    const prefix = entry.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
    return normalized === prefix || normalized.startsWith(`${prefix}/`);
  });
}

export function classifyImprovement(
  calibration: ImprovementCalibration,
  candidate: ImprovementCandidate,
  options: { allowlist: readonly string[] },
): ImprovementDecision {
  const unit = candidate.unit ?? candidate.structured?.unit ?? calibration.unit;
  const candMetric = candidate.metricName ?? candidate.structured?.metric;
  const candDirection = candidate.direction ?? candidate.structured?.direction;

  if (candidate.valid === false || candidate.value === null || !Number.isFinite(candidate.value)) {
    return {
      verdict: "revert",
      outcome: "invalid",
      reason: candidate.invalidReason || "invalid measurement: expected a valid numeric measurement",
      ...(unit ? { unit } : {}),
    };
  }
  if (calibration.metricName && candMetric && calibration.metricName.toLowerCase() !== candMetric.toLowerCase()) {
    return {
      verdict: "revert",
      outcome: "invalid",
      reason: `metric name mismatch: expected "${calibration.metricName}", got "${candMetric}"`,
      ...(unit ? { unit } : {}),
    };
  }
  if (calibration.unit && unit && calibration.unit.toLowerCase() !== unit.toLowerCase()) {
    return {
      verdict: "revert",
      outcome: "invalid",
      reason: `unit mismatch: expected "${calibration.unit}", got "${unit}"`,
      unit,
    };
  }
  if (candDirection && candDirection !== calibration.direction) {
    return {
      verdict: "revert",
      outcome: "invalid",
      reason: `direction mismatch: expected "${calibration.direction}", got "${candDirection}"`,
      ...(unit ? { unit } : {}),
    };
  }

  if (!candidate.testsPassed) return { verdict: "revert", outcome: "worse", reason: "tests failed", ...(unit ? { unit } : {}) };
  if (candidate.changedTests) return { verdict: "revert", outcome: "invalid", reason: "verification inputs changed", ...(unit ? { unit } : {}) };
  if (candidate.weakenedChecks) return { verdict: "revert", outcome: "invalid", reason: "candidate weakened an existing check", ...(unit ? { unit } : {}) };
  if (candidate.broaderPermissions) return { verdict: "revert", outcome: "invalid", reason: "candidate broadened permissions or policy scope", ...(unit ? { unit } : {}) };
  if (candidate.files.some((file) => !insideAllowlist(file, options.allowlist))) {
    return { verdict: "revert", outcome: "invalid", reason: "changed files outside the edit allowlist", ...(unit ? { unit } : {}) };
  }
  if (candidate.replay) {
    if (!candidate.replay.knownFailureFixed) return { verdict: "revert", outcome: "worse", reason: "known failure did not pass on replay", ...(unit ? { unit } : {}) };
    if (!candidate.replay.passingControlPassed) return { verdict: "revert", outcome: "worse", reason: "passing control regressed on replay", ...(unit ? { unit } : {}) };
    if (!candidate.replay.unseenCounterexamplePassed) return { verdict: "revert", outcome: "worse", reason: "unseen counterexample failed on replay", ...(unit ? { unit } : {}) };
    if (typeof candidate.replay.qualityDelta === "number" && candidate.replay.qualityDelta < 0) {
      return { verdict: "revert", outcome: "worse", reason: `quality regressed on replay (${candidate.replay.qualityDelta})`, ...(unit ? { unit } : {}) };
    }
  }

  const delta = candidate.value - calibration.baseline;
  const deltaPercent = calibration.baseline !== 0
    ? (delta / Math.abs(calibration.baseline)) * 100
    : 0;

  // Separate a genuine regression outside the noise band from uncertainty ("within-noise").
  if (isLoss(calibration.direction, calibration.baseline, candidate.value, calibration.noiseBand)) {
    const worseAmount = Math.abs(delta);
    const worsePct = Math.abs(deltaPercent);
    return {
      verdict: "revert",
      outcome: "worse",
      delta,
      deltaPercent,
      ...(unit ? { unit } : {}),
      reason: `worse by ${formatAmount(worseAmount, unit)} (${worsePct.toFixed(1)}% regression vs baseline ${formatAmount(calibration.baseline, unit)})`,
    };
  }

  if (!calibration.trusted) {
    return {
      verdict: "inconclusive",
      outcome: "within-noise",
      delta,
      deltaPercent,
      ...(unit ? { unit } : {}),
      reason: "the metric has no validated known win",
    };
  }

  if (isWin(calibration.direction, calibration.baseline, candidate.value, calibration.noiseBand)) {
    const improvedAmount = Math.abs(delta);
    const improvedPct = Math.abs(deltaPercent);
    return {
      verdict: "keep",
      outcome: "improved",
      delta,
      deltaPercent,
      ...(unit ? { unit } : {}),
      reason: `improved by ${formatAmount(improvedAmount, unit)} (${improvedPct.toFixed(1)}% better, clears the measured noise band)`,
    };
  }

  return {
    verdict: "inconclusive",
    outcome: "within-noise",
    delta,
    deltaPercent,
    ...(unit ? { unit } : {}),
    reason: "the change is inside the measured noise band",
  };
}

/** Explicit adoption gate: blocks adoption on revert, inconclusive, invalid, worse, changed tests, broader permissions, or worse quality. */
export function canAdoptImprovement(
  decision: ImprovementDecision,
  candidate: Pick<ImprovementCandidate, "testsPassed" | "changedTests" | "broaderPermissions" | "weakenedChecks" | "replay" | "valid">,
): { ok: true } | { ok: false; reason: string } {
  if (candidate.valid === false || decision.outcome === "invalid") {
    return { ok: false, reason: `Adoption blocked (invalid measurement): ${decision.reason}` };
  }
  if (decision.outcome === "worse") {
    return { ok: false, reason: `Adoption blocked (regression): ${decision.reason}` };
  }
  if (candidate.changedTests) return { ok: false, reason: "Adoption blocked: verification inputs changed." };
  if (candidate.broaderPermissions) return { ok: false, reason: "Adoption blocked: candidate broadened permissions." };
  if (candidate.weakenedChecks) return { ok: false, reason: "Adoption blocked: candidate weakened an existing check." };
  if (!candidate.testsPassed) return { ok: false, reason: "Adoption blocked: tests failed." };
  if (candidate.replay) {
    if (!candidate.replay.knownFailureFixed) return { ok: false, reason: "Adoption blocked: known failure was not fixed on replay." };
    if (!candidate.replay.passingControlPassed) return { ok: false, reason: "Adoption blocked: passing control regressed on replay." };
    if (!candidate.replay.unseenCounterexamplePassed) return { ok: false, reason: "Adoption blocked: unseen counterexample failed on replay." };
    if (typeof candidate.replay.qualityDelta === "number" && candidate.replay.qualityDelta < 0) {
      return { ok: false, reason: "Adoption blocked: quality regressed on replay." };
    }
  }
  if (decision.verdict !== "keep") {
    return { ok: false, reason: `Adoption blocked (${decision.verdict}): ${decision.reason}` };
  }
  return { ok: true };
}

/** Proposal 03: Two-copy A/A self-check before ranking candidates. */
export interface AaSelfCheckInput {
  /** First order: copy 1 measured first, copy 2 measured second (same unchanged code). */
  orderAB: { copyA: number; copyB: number };
  /** Swapped order: copy 2 measured first, copy 1 measured second (same unchanged code). */
  orderBA: { copyA: number; copyB: number };
  direction: MetricDirection;
  /** Maximum acceptable difference between identical copies before pausing ranking. */
  tolerance?: number;
}

export interface AaSelfCheckResult {
  stable: boolean;
  rankingPaused: boolean;
  orderFlipped: boolean;
  warmCacheBias: boolean;
  maxDelta: number;
  reason: string;
}

function winnerOfPair(copyA: number, copyB: number, direction: MetricDirection, eps: number): "A" | "B" | "tie" {
  const diff = copyA - copyB;
  if (Math.abs(diff) <= eps) return "tie";
  if (direction === "lower") return copyA < copyB ? "A" : "B";
  return copyA > copyB ? "A" : "B";
}

/**
 * Proposal 03: Compares two identical copies of the unchanged baseline in both orders.
 * If the apparent winner flips with run order or a warm cache shifts results past tolerance,
 * pauses ranking while keeping Kerr's known-good control test separate.
 */
export function evaluateAaSelfCheck(input: AaSelfCheckInput): AaSelfCheckResult {
  const vals = [input.orderAB.copyA, input.orderAB.copyB, input.orderBA.copyA, input.orderBA.copyB];
  if (!vals.every((v) => Number.isFinite(v))) {
    return {
      stable: false,
      rankingPaused: true,
      orderFlipped: false,
      warmCacheBias: false,
      maxDelta: NaN,
      reason: "A/A self-check received non-finite measurements; ranking paused.",
    };
  }
  const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
  const tol = typeof input.tolerance === "number" && input.tolerance >= 0
    ? input.tolerance
    : Math.max(Math.abs(avg) * 0.01, 0.000001);

  const win1 = winnerOfPair(input.orderAB.copyA, input.orderAB.copyB, input.direction, tol);
  const win2 = winnerOfPair(input.orderBA.copyA, input.orderBA.copyB, input.direction, tol);
  const orderFlipped = win1 !== "tie" && win2 !== "tie" && win1 !== win2;

  // Warm-cache signature: whoever runs second is consistently better in both AB (copyB) and BA (copyA).
  const secondBetterAB = input.direction === "lower"
    ? input.orderAB.copyB < input.orderAB.copyA - tol
    : input.orderAB.copyB > input.orderAB.copyA + tol;
  const secondBetterBA = input.direction === "lower"
    ? input.orderBA.copyA < input.orderBA.copyB - tol
    : input.orderBA.copyA > input.orderBA.copyB + tol;
  const warmCacheBias = secondBetterAB && secondBetterBA;

  const maxDelta = Math.max(
    Math.abs(input.orderAB.copyA - input.orderAB.copyB),
    Math.abs(input.orderBA.copyA - input.orderBA.copyB),
  );

  if (orderFlipped || warmCacheBias) {
    return {
      stable: false,
      rankingPaused: true,
      orderFlipped,
      warmCacheBias,
      maxDelta,
      reason: warmCacheBias
        ? `Ranking paused: warm-cache order bias detected across identical copies (max delta ${maxDelta.toFixed(2)}).`
        : `Ranking paused: identical-copy winner flipped with run order (${win1} vs ${win2}, max delta ${maxDelta.toFixed(2)}).`,
    };
  }
  if (maxDelta > tol) {
    return {
      stable: false,
      rankingPaused: true,
      orderFlipped: false,
      warmCacheBias: false,
      maxDelta,
      reason: `Ranking paused: identical copies differed by ${maxDelta.toFixed(2)}, above tolerance ${tol.toFixed(2)}.`,
    };
  }
  return {
    stable: true,
    rankingPaused: false,
    orderFlipped: false,
    warmCacheBias: false,
    maxDelta,
    reason: `A/A self-check passed (max identical-copy delta ${maxDelta.toFixed(2)} within tolerance ${tol.toFixed(2)}).`,
  };
}

/** Proposal 04: Role-attributed cost breakdown keeping local time, quota, and billed spend strictly separate. */
export type ImprovementCostRole = "lead" | "worker" | "reviewer" | "rework";

export interface RoleCostBucket {
  localTimeMs: number | null;
  quotaUnits: number | null;
  billedUsd: number | null;
}

export interface ImprovementCostInput {
  lead?: Partial<RoleCostBucket>;
  worker?: Partial<RoleCostBucket>;
  reviewer?: Partial<RoleCostBucket>;
  rework?: Partial<RoleCostBucket>;
  /** Roles that participated in this operation whose usage is missing (NEVER coerced to 0). */
  missingRoles?: readonly ImprovementCostRole[];
  retries?: number;
  humanMinutes?: number;
  /** Caller-forged totals are ignored; totals are always derived once on the server. */
  totals?: unknown;
}

export interface ImprovementCostBreakdown {
  lead: RoleCostBucket;
  worker: RoleCostBucket;
  reviewer: RoleCostBucket;
  rework: RoleCostBucket;
  retries: number;
  humanMinutes: number;
  totals: RoleCostBucket;
  /** True whenever any participating role has missing/unknown usage. */
  unknown: boolean;
  unknownFields: string[];
  billedUsdDisplay: string;
}

export interface UsageLedgerRowLike {
  operationId?: string;
  jobId?: string;
  role?: string;
  retryOf?: string;
  startedAt?: string;
  endedAt?: string;
  input?: number;
  output?: number;
  costUsd: number | null;
  billing?: "subscription" | "metered";
}

function cleanBucket(raw: Partial<RoleCostBucket> | undefined, missing: boolean): RoleCostBucket {
  if (missing) return { localTimeMs: null, quotaUnits: null, billedUsd: null };
  const parseField = (v: unknown, roundFn: (n: number) => number): number | null => {
    if (v === null) return null;
    if (v === undefined) return 0;
    return typeof v === "number" && Number.isFinite(v) && v >= 0 ? roundFn(v) : null;
  };
  return {
    localTimeMs: parseField(raw?.localTimeMs, (n) => Math.round(n)),
    quotaUnits: parseField(raw?.quotaUnits, (n) => Number(n.toFixed(4))),
    billedUsd: parseField(raw?.billedUsd, (n) => Number(n.toFixed(6))),
  };
}

function sumNullable(values: readonly (number | null)[], roundFn: (n: number) => number): number | null {
  if (values.some((v) => v === null)) return null;
  const total = values.reduce<number>((sum, v) => sum + (v ?? 0), 0);
  return roundFn(total);
}

export function summarizeImprovementCost(input: ImprovementCostInput): ImprovementCostBreakdown {
  const missingSet = new Set<ImprovementCostRole>(input.missingRoles ?? []);
  const lead = cleanBucket(input.lead, missingSet.has("lead"));
  const worker = cleanBucket(input.worker, missingSet.has("worker"));
  const reviewer = cleanBucket(input.reviewer, missingSet.has("reviewer"));
  const rework = cleanBucket(input.rework, missingSet.has("rework"));
  const retries = typeof input.retries === "number" && Number.isFinite(input.retries) && input.retries >= 0 ? Math.floor(input.retries) : 0;
  const humanMinutes = typeof input.humanMinutes === "number" && Number.isFinite(input.humanMinutes) && input.humanMinutes >= 0
    ? Number(input.humanMinutes.toFixed(2))
    : 0;

  const buckets = [lead, worker, reviewer, rework] as const;
  const localTimeMs = sumNullable(buckets.map((b) => b.localTimeMs), (n) => Math.round(n));
  const quotaUnits = sumNullable(buckets.map((b) => b.quotaUnits), (n) => Number(n.toFixed(4)));
  const billedUsd = sumNullable(buckets.map((b) => b.billedUsd), (n) => Number(n.toFixed(6)));
  const unknownFields: string[] = [];
  if (localTimeMs === null) unknownFields.push("localTimeMs");
  if (quotaUnits === null) unknownFields.push("quotaUnits");
  if (billedUsd === null) unknownFields.push("billedUsd");

  return {
    lead,
    worker,
    reviewer,
    rework,
    retries,
    humanMinutes,
    totals: { localTimeMs, quotaUnits, billedUsd },
    unknown: unknownFields.length > 0,
    unknownFields,
    billedUsdDisplay: billedUsd === null ? "unknown" : `$${billedUsd.toFixed(4)}`,
  };
}

/**
 * Proposal 04: Joins real usage-ledger rows by operationId/jobId, separating lead, worker, reviewer,
 * and rework (retryOf) while preserving unknown usage (null) instead of converting missing usage to 0.
 */
export function summarizeImprovementCostFromLedger(
  rows: readonly UsageLedgerRowLike[],
  options: {
    operationId?: string;
    jobId?: string;
    expectedRoles?: readonly ImprovementCostRole[];
    humanMinutes?: number;
  } = {},
): ImprovementCostBreakdown {
  const matched = rows.filter((row) => {
    if (options.operationId && row.operationId !== options.operationId) return false;
    if (options.jobId && row.jobId !== options.jobId) return false;
    return true;
  });

  const acc: Record<ImprovementCostRole, { localTimeMs: number | null; quotaUnits: number | null; billedUsd: number | null; count: number }> = {
    lead: { localTimeMs: 0, quotaUnits: 0, billedUsd: 0, count: 0 },
    worker: { localTimeMs: 0, quotaUnits: 0, billedUsd: 0, count: 0 },
    reviewer: { localTimeMs: 0, quotaUnits: 0, billedUsd: 0, count: 0 },
    rework: { localTimeMs: 0, quotaUnits: 0, billedUsd: 0, count: 0 },
  };
  let retries = 0;

  for (const row of matched) {
    const isRetry = Boolean(row.retryOf?.trim());
    if (isRetry) retries += 1;
    const rawRole = (row.role ?? "worker").trim().toLowerCase();
    const bucketKey: ImprovementCostRole = isRetry
      ? "rework"
      : rawRole === "lead" || rawRole === "chief"
        ? "lead"
        : rawRole === "reviewer" || rawRole === "qa"
          ? "reviewer"
          : "worker";
    const bucket = acc[bucketKey];
    bucket.count += 1;

    const elapsed = row.startedAt && row.endedAt
      ? Math.max(0, Date.parse(row.endedAt) - Date.parse(row.startedAt))
      : null;
    if (elapsed === null || !Number.isFinite(elapsed)) {
      bucket.localTimeMs = null;
    } else if (bucket.localTimeMs !== null) {
      bucket.localTimeMs += elapsed;
    }

    const tokens = (typeof row.input === "number" ? row.input : 0) + (typeof row.output === "number" ? row.output : 0);
    if (row.billing === "subscription") {
      if (bucket.quotaUnits !== null) bucket.quotaUnits += Number((tokens / 1000).toFixed(4));
    } else if (row.billing === "metered" || row.costUsd !== null) {
      if (row.costUsd === null || !Number.isFinite(row.costUsd)) {
        bucket.billedUsd = null;
      } else if (bucket.billedUsd !== null) {
        bucket.billedUsd += row.costUsd;
      }
    } else {
      bucket.billedUsd = null;
    }
  }

  const missingRoles: ImprovementCostRole[] = [];
  for (const expected of options.expectedRoles ?? []) {
    if (acc[expected].count === 0) missingRoles.push(expected);
  }

  return summarizeImprovementCost({
    lead: acc.lead,
    worker: acc.worker,
    reviewer: acc.reviewer,
    rework: acc.rework,
    missingRoles,
    retries,
    humanMinutes: options.humanMinutes ?? 0,
  });
}
