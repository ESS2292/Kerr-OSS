import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";
import {
  calibrateMetric,
  classifyImprovement,
  summarizeImprovementCost,
  summarizeImprovementCostFromLedger,
  type AaSelfCheckResult,
  type ImprovementCalibration,
  type ImprovementCostBreakdown,
  type ImprovementCostInput,
  type ImprovementCostRole,
  type ImprovementDecision,
  type MetricDirection,
  type StructuredMeasurement,
} from "../kerr/improvement-metric.ts";
import { measureImprovementCandidate, measureWorktreeCandidate, resolveCommit, runAaSelfCheck } from "../kerr/improvement-run.ts";
import { readUsage } from "../usage-ledger.ts";
import {
  approveLearningProposal,
  createLearningProposal,
  executeLearningReplay,
  listLearningProposals,
  undoLearningProposal,
  type LearningReplayCase,
  type LearningScope,
} from "../kerr/learning-loop.ts";
import { countProjectEvidence, excerptProjectEvidence, searchProjectEvidence } from "../kerr/evidence-tools.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const KERR_IMPROVEMENT_PATH = "/api/kerr/improvement";
export const KERR_LEARNING_PATH = "/api/kerr/learning";
export const KERR_EVIDENCE_PATH = "/api/kerr/evidence/query";

interface ImprovementRun {
  id: string;
  repo: string;
  metric: string;
  unit?: string;
  direction: MetricDirection;
  requireStructured?: boolean;
  allowlist: string[];
  calibration: ImprovementCalibration;
  /** Proposal 03: Two-copy identical-baseline A/A self-check (separate from known-good control). */
  aaCheck?: AaSelfCheckResult;
  baseCommit?: string;
  metricCommand?: string;
  testCommand?: string;
  knownWinRef?: string;
  knownWinWorktree?: string;
  knownWinBranch?: string;
  candidates: Array<{
    id: string;
    label: string;
    value: number | null;
    valid?: boolean;
    invalidReason?: string;
    structured?: StructuredMeasurement;
    metricOutput?: string;
    /** Proposal 04: Role-separated cost breakdown (local time, quota, billed USD separate). */
    cost?: ImprovementCostBreakdown;
    /** Proposal 01: Legacy non-structured measurements are kept visible as historical data only. */
    historicalOnly?: boolean;
    /** Proposal 03: True only when decision is "keep" AND A/A self-check passed without pause. */
    eligibleWinner?: boolean;
    testsPassed: boolean;
    changedTests: boolean;
    files: string[];
    worktree?: string;
    branch?: string;
    decision: ImprovementDecision;
  }>;
  createdAt: number;
}

export interface ImprovementGenerationInput {
  repo: string;
  baseCommit: string;
  label: string;
  botId: string;
  prompt: string;
}

export interface KerrImprovementDeps {
  /** Test seams. Production measures every known win and generated candidate in a real worktree. */
  measure?: typeof measureImprovementCandidate;
  measureWorktree?: typeof measureWorktreeCandidate;
  resolve?: typeof resolveCommit;
  /** Starts an agent in a fresh worktree and resolves after its turn settles. */
  generate?: (input: ImprovementGenerationInput) => Promise<{ worktree: string; branch: string; text?: string }>;
}

function readFile(path: string): Record<string, ImprovementRun> {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, ImprovementRun> : {};
  } catch { return {}; }
}

function numbers(value: unknown): number[] | null {
  if (!Array.isArray(value) || !value.length || !value.every((item) => typeof item === "number" && Number.isFinite(item))) return null;
  return value;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function createKerrImprovementRoutes(dataDir: string, deps: KerrImprovementDeps = {}): RouteHandler {
  const file = join(dataDir, "improvement-runs.json");
  const measure = deps.measure ?? measureImprovementCandidate;
  const measureWorktree = deps.measureWorktree ?? measureWorktreeCandidate;
  const resolve = deps.resolve ?? resolveCommit;
  let runs = readFile(file);
  const save = () => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileAtomic(file, `${JSON.stringify(runs, null, 2)}\n`, { mode: 0o600 });
  };
  return async ({ path, method, auth, json, res, readBody, req }) => {
    const isImprove = path === KERR_IMPROVEMENT_PATH;
    const isLearning = path === KERR_LEARNING_PATH || path.startsWith(`${KERR_LEARNING_PATH}/`);
    const isEvidence = path === KERR_EVIDENCE_PATH;
    if (!isImprove && !isLearning && !isEvidence) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Improvement and learning routes require the admin scope" });

    if (isEvidence) {
      if (method !== "POST") return json(res, 405, { error: "Use POST." });
      let rawEv: unknown;
      try { rawEv = await readBody(req, 32_768); } catch { return json(res, 400, { error: "Send a query object." }); }
      const b = rawEv && typeof rawEv === "object" && !Array.isArray(rawEv) ? rawEv as Record<string, unknown> : {};
      const action = text(b.action);
      const rootDir = text(b.rootDir);
      if (action === "search") {
        const out = searchProjectEvidence(rootDir, text(b.query), {
          subdir: text(b.subdir) || undefined,
          maxRows: typeof b.maxRows === "number" ? b.maxRows : undefined,
          maxChars: typeof b.maxChars === "number" ? b.maxChars : undefined,
          caseSensitive: b.caseSensitive === true,
        });
        return out.ok ? json(res, 200, out.result) : json(res, 400, { error: out.error });
      }
      if (action === "count") {
        const out = countProjectEvidence(rootDir, text(b.query), {
          subdir: text(b.subdir) || undefined,
          maxFiles: typeof b.maxFiles === "number" ? b.maxFiles : undefined,
          caseSensitive: b.caseSensitive === true,
        });
        return out.ok ? json(res, 200, out.result) : json(res, 400, { error: out.error });
      }
      if (action === "excerpt") {
        const out = excerptProjectEvidence(
          rootDir,
          text(b.path),
          typeof b.startLine === "number" ? b.startLine : 1,
          typeof b.endLine === "number" ? b.endLine : 80,
          { maxLines: typeof b.maxLines === "number" ? b.maxLines : undefined },
        );
        return out.ok ? json(res, 200, out.result) : json(res, 400, { error: out.error });
      }
      return json(res, 400, { error: "action must be search, count, or excerpt" });
    }

    if (isLearning) {
      if (path === KERR_LEARNING_PATH) {
        if (method === "GET") return json(res, 200, { proposals: listLearningProposals(dataDir) });
        if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
        let rawLearn: unknown;
        try { rawLearn = await readBody(req, 65_536); } catch { return json(res, 400, { error: "Send a learning proposal." }); }
        const out = createLearningProposal(dataDir, rawLearn);
        return out.ok ? json(res, 201, { proposal: out.proposal }) : json(res, 400, { error: out.error });
      }
      const match = path.match(/^\/api\/kerr\/learning\/([^/]+)\/(replay|approve|undo)$/);
      if (match && method === "POST") {
        let pid: string;
        try { pid = decodeURIComponent(match[1]!); } catch { return json(res, 400, { error: "Invalid proposal id." }); }
        const sub = match[2]!;
        let rawSub: unknown = {};
        try { rawSub = await readBody(req, 32_768); } catch { rawSub = {}; }
        const b = rawSub && typeof rawSub === "object" && !Array.isArray(rawSub) ? rawSub as Record<string, unknown> : {};
        if (sub === "replay") {
          // Reject caller-supplied bare pass booleans: the server MUST execute baseline vs candidate against real cases!
          if (!Array.isArray(b.cases) || b.cases.length === 0) {
            return json(res, 400, { error: "Server replay requires real cases (failing-case, passing-control, unseen-example); client-supplied pass booleans are rejected." });
          }
          const cases = (b.cases as unknown[]).filter(
            (c): c is LearningReplayCase => Boolean(c) && typeof c === "object" && typeof (c as LearningReplayCase).id === "string" && typeof (c as LearningReplayCase).kind === "string",
          );
          const out = await executeLearningReplay(dataDir, pid, {
            cases,
            changedTests: b.changedTests === true,
            weakenedChecks: b.weakenedChecks === true,
            inconclusive: b.inconclusive === true,
            notes: typeof b.notes === "string" ? b.notes : undefined,
          });
          return out.ok ? json(res, 200, { proposal: out.proposal }) : json(res, out.status, { error: out.error });
        }
        if (sub === "approve") {
          const scope = b.scope === "session" || b.scope === "project" || b.scope === "global" ? (b.scope as LearningScope) : undefined;
          const out = approveLearningProposal(dataDir, pid, {
            approvedBy: text(b.approvedBy) || undefined,
            scope,
            ownerApprovedScopeWidening: b.ownerApprovedScopeWidening === true,
          });
          return out.ok ? json(res, 200, { proposal: out.proposal }) : json(res, out.status, { error: out.error });
        }
        const out = undoLearningProposal(dataDir, pid, text(b.reason) || undefined);
        return out.ok ? json(res, 200, { proposal: out.proposal }) : json(res, out.status, { error: out.error });
      }
      return PASS;
    }

    if (method === "GET") return json(res, 200, { runs: Object.values(runs).sort((a, b) => b.createdAt - a.createdAt) });
    if (method !== "POST") return json(res, 405, { error: "Use GET or POST." });
    let raw: unknown;
    try { raw = await readBody(req, 65_536); } catch { return json(res, 400, { error: "Send an improvement run." }); }
    const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const action = text(body.action);
    if (action === "create") {
      const repo = text(body.repo);
      const metric = text(body.metric);
      const unit = text(body.unit) || undefined;
      const requireStructured = body.requireStructured !== undefined ? body.requireStructured === true : true;
      const direction = body.direction === "higher" ? "higher" : body.direction === "lower" ? "lower" : null;
      const samples = numbers(body.samples);
      const allowlist = Array.isArray(body.allowlist) ? body.allowlist.filter((item): item is string => typeof item === "string" && Boolean(item.trim())) : [];
      const knownWinRef = text(body.knownWinRef);
      const metricCommand = text(body.metricCommand);
      const testCommand = text(body.testCommand);
      if (!repo || !metric || !direction || !samples || !allowlist.length) return json(res, 400, { error: "repo, metric, direction, samples and allowlist are required" });
      if (!knownWinRef) return json(res, 400, { error: "knownWinRef is required so the known win can be measured" });
      if (!metricCommand || !testCommand) return json(res, 400, { error: "metricCommand and testCommand are required for measured runs" });
      const baseCommit = await resolve(repo, "HEAD");
      if (!baseCommit) return json(res, 400, { error: "repo must be a git repository with a commit before a measured run" });
      const id = `improve-${Date.now().toString(36)}`;
      let known: Awaited<ReturnType<typeof measureImprovementCandidate>>;
      try {
        known = await measure({
          dataDir,
          repo,
          baseCommit,
          candidateRef: knownWinRef,
          label: "known-win",
          metricCommand,
          testCommand,
          ...(requireStructured || unit ? { expectedMetric: { metric, ...(unit ? { unit } : {}), direction, requireStructured } } : {}),
        });
      } catch (error) {
        return json(res, 400, { error: `Could not measure the known win: ${error instanceof Error ? error.message : String(error)}` });
      }
      const calibration = calibrateMetric({
        samples,
        direction,
        metricName: metric,
        ...(unit ? { unit } : {}),
        knownWin: {
          value: known.value ?? NaN,
          testsPassed: known.valid !== false && known.value !== null && known.testsPassed && !known.changedTests,
        },
      });
      runs[id] = {
        id, repo, metric, ...(unit ? { unit } : {}), direction, ...(requireStructured ? { requireStructured: true } : {}),
        allowlist, calibration, candidates: [], createdAt: Date.now(),
        baseCommit, metricCommand, testCommand, knownWinRef,
        knownWinWorktree: known.worktree,
        knownWinBranch: known.branch,
      };
      save();
      return json(res, 201, { run: runs[id] });
    }
    const id = text(body.id);
    const run = runs[id];
    if (!run) return json(res, 404, { error: "no such improvement run" });
    if (action === "aa-check") {
      if (!run.baseCommit || !run.metricCommand || !run.testCommand) {
        return json(res, 400, { error: "Create the run with a metric command and test command first" });
      }
      if (body.orderAB !== undefined || body.orderBA !== undefined) {
        return json(res, 400, { error: "A/A self-check must run via the measurement runner on identical baseline copies; caller-supplied orderAB/orderBA values are rejected." });
      }
      const tolerance = typeof body.tolerance === "number" ? body.tolerance : run.calibration.noiseBand;
      try {
        const result = await runAaSelfCheck({
          dataDir,
          repo: run.repo,
          baseCommit: run.baseCommit,
          metricCommand: run.metricCommand,
          testCommand: run.testCommand,
          direction: run.direction,
          tolerance,
          ...(run.requireStructured || run.unit
            ? { expectedMetric: { metric: run.metric, ...(run.unit ? { unit: run.unit } : {}), direction: run.direction, runId: run.id, requireStructured: run.requireStructured } }
            : {}),
        }, { measure });
        run.aaCheck = result.aaCheck;
        save();
        return json(res, 200, { run, aaCheck: run.aaCheck, samples: result.samples });
      } catch (error) {
        return json(res, 400, { error: `A/A self-check failed: ${error instanceof Error ? error.message : String(error)}` });
      }
    }
    const deriveCandidateCost = (rawBody: Record<string, unknown>): ImprovementCostBreakdown | undefined => {
      const operationId = text(rawBody.operationId) || undefined;
      const jobId = text(rawBody.jobId) || undefined;
      const expectedRoles = Array.isArray(rawBody.expectedRoles)
        ? rawBody.expectedRoles.filter((r): r is ImprovementCostRole => r === "lead" || r === "worker" || r === "reviewer" || r === "rework")
        : undefined;
      const humanMinutes = typeof rawBody.humanMinutes === "number" ? rawBody.humanMinutes : undefined;
      if (operationId || jobId) {
        const now = new Date();
        const rows = readUsage(dataDir, { from: new Date(now.getTime() - 30 * 86_400_000), to: now });
        return summarizeImprovementCostFromLedger(rows, { operationId, jobId, expectedRoles, humanMinutes });
      }
      if (rawBody.cost && typeof rawBody.cost === "object" && !Array.isArray(rawBody.cost)) {
        const rawCost = rawBody.cost as Record<string, unknown>;
        return summarizeImprovementCost({
          lead: rawCost.lead as ImprovementCostInput["lead"],
          worker: rawCost.worker as ImprovementCostInput["worker"],
          reviewer: rawCost.reviewer as ImprovementCostInput["reviewer"],
          rework: rawCost.rework as ImprovementCostInput["rework"],
          missingRoles: Array.isArray(rawCost.missingRoles)
            ? rawCost.missingRoles.filter((r): r is ImprovementCostRole => r === "lead" || r === "worker" || r === "reviewer" || r === "rework")
            : undefined,
          retries: typeof rawCost.retries === "number" ? rawCost.retries : undefined,
          humanMinutes: typeof rawCost.humanMinutes === "number" ? rawCost.humanMinutes : humanMinutes,
        });
      }
      return undefined;
    };
    const gateByAaAndRun = (
      measured: Awaited<ReturnType<typeof measureWorktreeCandidate>>,
      baseDecision: ImprovementDecision,
    ): { decision: ImprovementDecision; eligibleWinner: boolean; historicalOnly: boolean } => {
      // Reject stale runId even if an injected test seam returned a structured record directly.
      if (measured.structured && measured.structured.runId && measured.structured.runId !== run.id) {
        return {
          decision: {
            verdict: "revert",
            outcome: "invalid",
            reason: `Stale run ID: expected "${run.id}", got "${measured.structured.runId}".`,
          },
          eligibleWinner: false,
          historicalOnly: false,
        };
      }
      const historicalOnly = !measured.structured && measured.valid !== false && measured.value !== null && run.requireStructured === false;
      if (!run.aaCheck || run.aaCheck.rankingPaused) {
        const reason = run.aaCheck?.rankingPaused
          ? `Ranking paused by A/A self-check: ${run.aaCheck.reason}`
          : "Ranking paused: run identical-copy A/A self-check before ranking candidates.";
        const decision: ImprovementDecision = baseDecision.verdict === "keep"
          ? { ...baseDecision, verdict: "inconclusive", outcome: "within-noise", reason }
          : baseDecision;
        return { decision, eligibleWinner: false, historicalOnly };
      }
      if (historicalOnly) {
        const decision: ImprovementDecision = baseDecision.verdict === "keep"
          ? { ...baseDecision, verdict: "inconclusive", outcome: "within-noise", reason: "Historical numeric record only; structured measurement required to qualify." }
          : baseDecision;
        return { decision, eligibleWinner: false, historicalOnly: true };
      }
      return { decision: baseDecision, eligibleWinner: baseDecision.verdict === "keep" && baseDecision.outcome === "improved", historicalOnly: false };
    };
    if (action === "measure") {
      const label = text(body.label);
      const candidateRef = text(body.candidateRef);
      const caseId = text(body.caseId) || undefined;
      if (!label || !candidateRef) return json(res, 400, { error: "label and candidateRef are required" });
      if (!run.baseCommit || !run.metricCommand || !run.testCommand) {
        return json(res, 400, { error: "Create the run with a metric command and test command first" });
      }
      if (run.aaCheck?.rankingPaused) {
        return json(res, 409, { error: `Ranking is paused by A/A self-check: ${run.aaCheck.reason}`, run });
      }
      try {
        const measured = await measure({
          dataDir,
          repo: run.repo,
          baseCommit: run.baseCommit,
          candidateRef,
          label,
          metricCommand: run.metricCommand,
          testCommand: run.testCommand,
          expectedMetric: {
            metric: run.metric,
            ...(run.unit ? { unit: run.unit } : {}),
            direction: run.direction,
            runId: run.id,
            ...(caseId ? { caseId } : {}),
            requireStructured: run.requireStructured,
          },
        });
        const rawDecision = classifyImprovement(run.calibration, {
          value: measured.value,
          valid: measured.valid,
          invalidReason: measured.invalidReason,
          structured: measured.structured,
          files: measured.files,
          testsPassed: measured.testsPassed,
          changedTests: measured.changedTests,
        }, { allowlist: run.allowlist });
        const gated = gateByAaAndRun(measured, rawDecision);
        const cost = deriveCandidateCost(body);
        run.candidates.push({
          id: `candidate-${run.candidates.length + 1}`,
          label,
          value: measured.value,
          valid: gated.decision.outcome === "invalid" ? false : measured.valid,
          ...(gated.decision.outcome === "invalid" ? { invalidReason: gated.decision.reason } : measured.invalidReason ? { invalidReason: measured.invalidReason } : {}),
          ...(measured.structured ? { structured: measured.structured } : {}),
          ...(measured.metricOutput ? { metricOutput: measured.metricOutput } : {}),
          ...(cost ? { cost } : {}),
          ...(gated.historicalOnly ? { historicalOnly: true } : {}),
          eligibleWinner: gated.eligibleWinner,
          testsPassed: measured.testsPassed,
          changedTests: measured.changedTests,
          files: measured.files,
          worktree: measured.worktree,
          branch: measured.branch,
          decision: gated.decision,
        });
        save();
        return json(res, 200, { run });
      } catch (error) {
        return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (action === "generate") {
      const label = text(body.label);
      const botId = text(body.botId);
      const prompt = text(body.prompt);
      const caseId = text(body.caseId) || undefined;
      if (!label || !botId || !prompt) return json(res, 400, { error: "label, botId and prompt are required" });
      if (!run.baseCommit || !run.metricCommand || !run.testCommand) {
        return json(res, 400, { error: "This improvement run has no measured commands" });
      }
      if (run.aaCheck?.rankingPaused) {
        return json(res, 409, { error: `Ranking is paused by A/A self-check: ${run.aaCheck.reason}`, run });
      }
      if (!deps.generate) return json(res, 503, { error: "candidate generation is not ready" });
      try {
        const generated = await deps.generate({ repo: run.repo, baseCommit: run.baseCommit, label, botId, prompt });
        const measured = await measureWorktree({
          dataDir,
          repo: run.repo,
          baseCommit: run.baseCommit,
          worktree: generated.worktree,
          branch: generated.branch,
          label,
          metricCommand: run.metricCommand,
          testCommand: run.testCommand,
          expectedMetric: {
            metric: run.metric,
            ...(run.unit ? { unit: run.unit } : {}),
            direction: run.direction,
            runId: run.id,
            ...(caseId ? { caseId } : {}),
            requireStructured: run.requireStructured,
          },
        });
        const rawDecision = classifyImprovement(run.calibration, {
          value: measured.value,
          valid: measured.valid,
          invalidReason: measured.invalidReason,
          structured: measured.structured,
          files: measured.files,
          testsPassed: measured.testsPassed,
          changedTests: measured.changedTests,
        }, { allowlist: run.allowlist });
        const gated = gateByAaAndRun(measured, rawDecision);
        const cost = deriveCandidateCost(body);
        run.candidates.push({
          id: `candidate-${run.candidates.length + 1}`,
          label,
          value: measured.value,
          valid: gated.decision.outcome === "invalid" ? false : measured.valid,
          ...(gated.decision.outcome === "invalid" ? { invalidReason: gated.decision.reason } : measured.invalidReason ? { invalidReason: measured.invalidReason } : {}),
          ...(measured.structured ? { structured: measured.structured } : {}),
          ...(measured.metricOutput ? { metricOutput: measured.metricOutput } : {}),
          ...(cost ? { cost } : {}),
          ...(gated.historicalOnly ? { historicalOnly: true } : {}),
          eligibleWinner: gated.eligibleWinner,
          testsPassed: measured.testsPassed,
          changedTests: measured.changedTests,
          files: measured.files,
          worktree: generated.worktree,
          branch: generated.branch,
          decision: gated.decision,
        });
        save();
        return json(res, 200, { run });
      } catch (error) {
        return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    return json(res, 400, { error: "unknown improvement action" });
  };
}