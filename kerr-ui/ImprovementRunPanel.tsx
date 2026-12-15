import { useEffect, useState } from "react";
import { notifyPilotFlagsChanged } from "./use-pilot-flags";
import type { Profile } from "./client";

interface LearningProposalView {
  id: string;
  kind: "skill" | "retrieval-rule" | "worker-briefing";
  targetKey: string;
  title: string;
  observation: string;
  scope: "session" | "project" | "global";
  previousContent: string;
  proposedContent: string;
  activeContent: string;
  diffSummary: string[];
  addedPermissions: string[];
  regressionId?: string;
  goalId?: string;
  status: "proposed" | "replayed" | "approved" | "reverted";
  replay?: {
    knownFailureFixed: boolean;
    passingControlPassed: boolean;
    unseenCounterexamplePassed: boolean;
    qualityDelta?: number;
    changedTests: boolean;
    broaderPermissions: boolean;
    weakenedChecks: boolean;
    inconclusive?: boolean;
    serverExecuted?: boolean;
    costMs?: number;
    caseResults?: Array<{ id: string; kind: string; baselinePassed: boolean; candidatePassed: boolean; durationMs: number; detail: string }>;
  };
  decision?: { verdict: string; reason: string };
  revertReason?: string;
}

type MeasurementOutcome = "improved" | "worse" | "within-noise" | "invalid";

interface StructuredMeasurementView {
  metric: string;
  value: number;
  unit: string;
  direction: "lower" | "higher";
  caseId: string;
  runId: string;
}

interface RoleCostBucketView {
  localTimeMs: number | null;
  quotaUnits: number | null;
  billedUsd: number | null;
}

interface ImprovementCostView {
  lead: RoleCostBucketView;
  worker: RoleCostBucketView;
  reviewer: RoleCostBucketView;
  rework?: RoleCostBucketView;
  retries: number;
  humanMinutes: number;
  totals: RoleCostBucketView;
  unknown?: boolean;
  billedUsdDisplay?: string;
}

interface AaCheckView {
  stable: boolean;
  rankingPaused: boolean;
  orderFlipped: boolean;
  warmCacheBias: boolean;
  maxDelta: number;
  reason: string;
}

interface CandidateView {
  id: string;
  label: string;
  value: number | null;
  valid?: boolean;
  invalidReason?: string;
  structured?: StructuredMeasurementView;
  metricOutput?: string;
  cost?: ImprovementCostView;
  testsPassed: boolean;
  changedTests: boolean;
  files: string[];
  worktree?: string;
  branch?: string;
  decision: {
    verdict: string;
    outcome?: MeasurementOutcome;
    reason: string;
    delta?: number;
    deltaPercent?: number;
    unit?: string;
  };
}

interface Run {
  id: string;
  repo: string;
  metric: string;
  unit?: string;
  direction: "lower" | "higher";
  requireStructured?: boolean;
  allowlist: string[];
  calibration: {
    baseline: number;
    noiseBand: number;
    unit?: string;
    trusted: boolean;
    knownWin?: { passed: boolean; value: number };
  };
  aaCheck?: AaCheckView;
  baseCommit?: string;
  metricCommand?: string;
  testCommand?: string;
  knownWinRef?: string;
  knownWinWorktree?: string;
  knownWinBranch?: string;
  candidates: CandidateView[];
}

function outcomeOf(decision: CandidateView["decision"]): MeasurementOutcome {
  if (decision.outcome) return decision.outcome;
  if (decision.verdict === "keep") return "improved";
  if (decision.verdict === "revert") return "worse";
  return "within-noise";
}

function outcomeLabel(outcome: MeasurementOutcome): string {
  switch (outcome) {
    case "improved": return "Improved";
    case "worse": return "Worse";
    case "within-noise": return "Within noise";
    case "invalid": return "Invalid";
  }
}

async function req<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, { method: body ? "POST" : "GET", ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : `HTTP ${response.status}`);
  return data as T;
}

export function ImprovementRunPanel({ defaultCwd, profiles }: { defaultCwd: string | null; profiles: Profile[] }) {
  const [runs, setRuns] = useState<Run[]>([]);
  const [proposals, setProposals] = useState<LearningProposalView[]>([]);
  const [pilotFlags, setPilotFlags] = useState<Record<string, boolean>>({});
  const [propKind, setPropKind] = useState<"skill" | "retrieval-rule" | "worker-briefing">("worker-briefing");
  const [propTarget, setPropTarget] = useState("");
  const [propTitle, setPropTitle] = useState("");
  const [propObs, setPropObs] = useState("");
  const [propPrev, setPropPrev] = useState("");
  const [propNext, setPropNext] = useState("");
  const [propScope, setPropScope] = useState<"session" | "project" | "global">("session");
  const [replayFailTerm, setReplayFailTerm] = useState("");
  const [replayControlTerm, setReplayControlTerm] = useState("");
  const [replayUnseenTerm, setReplayUnseenTerm] = useState("");
  const [repo, setRepo] = useState(defaultCwd ?? "");
  const [metric, setMetric] = useState("p95 latency");
  const [unit, setUnit] = useState("ms");
  const [direction, setDirection] = useState<"lower" | "higher">("lower");
  const [requireStructured, setRequireStructured] = useState(true);
  const [samples, setSamples] = useState("182, 185, 179, 183, 181");
  const [knownWinRef, setKnownWinRef] = useState("");
  const [allowlist, setAllowlist] = useState("src");
  const [metricCommand, setMetricCommand] = useState("");
  const [testCommand, setTestCommand] = useState("");
  const [generationBot, setGenerationBot] = useState(profiles[0]?.id ?? "");
  const [error, setError] = useState("");

  const load = () => {
    req<{ runs: Run[] }>("/api/kerr/improvement")
      .then((body) => setRuns(body.runs))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    req<{ proposals: LearningProposalView[] }>("/api/kerr/learning")
      .then((body) => setProposals(body.proposals ?? []))
      .catch(() => undefined);
    req<{ flags: Record<string, boolean> }>("/api/kerr/pilot/flags")
      .then((body) => setPilotFlags(body.flags ?? {}))
      .catch(() => undefined);
  };

  const togglePilotFlag = async (key: string, nextValue: boolean) => {
    try {
      const body = await req<{ flags: Record<string, boolean> }>("/api/kerr/pilot/flags", { [key]: nextValue });
      setPilotFlags(body.flags ?? {});
      notifyPilotFlagsChanged();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };
  useEffect(load, []);
  useEffect(() => { if (defaultCwd) setRepo(defaultCwd); }, [defaultCwd]);
  useEffect(() => {
    if (!profiles.some((profile) => profile.id === generationBot)) setGenerationBot(profiles[0]?.id ?? "");
  }, [profiles, generationBot]);

  const create = async () => {
    setError("");
    const values = samples.split(",").map((value) => Number(value.trim())).filter((value) => Number.isFinite(value));
    if (!repo.trim() || !metric.trim() || !knownWinRef.trim() || !metricCommand.trim() || !testCommand.trim() || values.length < 2) {
      setError("Add a repository, metric, at least two samples, a known-win branch, and both measurement commands.");
      return;
    }
    try {
      await req("/api/kerr/improvement", {
        action: "create",
        repo: repo.trim(),
        metric: metric.trim(),
        ...(unit.trim() ? { unit: unit.trim() } : {}),
        direction,
        requireStructured,
        samples: values,
        allowlist: allowlist.split(",").map((value) => value.trim()).filter(Boolean),
        knownWinRef: knownWinRef.trim(),
        metricCommand: metricCommand.trim(),
        testCommand: testCommand.trim(),
      });
      setKnownWinRef("");
      load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  const runAaCheck = async (runId: string) => {
    setError("");
    try {
      await req("/api/kerr/improvement", { action: "aa-check", id: runId });
      load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  const measureCandidate = async (runId: string, label: string, candidateRef: string) => {
    if (!label.trim() || !candidateRef.trim()) return;
    setError("");
    try {
      await req("/api/kerr/improvement", { action: "measure", id: runId, label: label.trim(), candidateRef: candidateRef.trim() });
      load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  const generateCandidate = async (runId: string, label: string, prompt: string) => {
    if (!label.trim() || !prompt.trim() || !generationBot) return;
    setError("");
    try {
      await req("/api/kerr/improvement", {
        action: "generate",
        id: runId,
        label: label.trim(),
        botId: generationBot,
        prompt: prompt.trim(),
      });
      load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  const createProposal = async () => {
    if (!propTarget.trim() || !propTitle.trim() || !propObs.trim() || !propNext.trim()) return;
    setError("");
    try {
      await req("/api/kerr/learning", {
        kind: propKind,
        targetKey: propTarget.trim(),
        title: propTitle.trim(),
        observation: propObs.trim(),
        previousContent: propPrev,
        proposedContent: propNext,
        scope: propScope,
      });
      setPropTarget("");
      setPropTitle("");
      setPropObs("");
      setPropPrev("");
      setPropNext("");
      load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  const replayProposal = async (id: string, payload: Record<string, unknown>) => {
    setError("");
    try {
      await req(`/api/kerr/learning/${encodeURIComponent(id)}/replay`, payload);
      load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  const runServerReplay = async (p: LearningProposalView) => {
    const addedLine = p.diffSummary.find((l) => l.startsWith("+ "))?.slice(2).trim() ?? p.proposedContent.trim();
    const sharedWord = p.previousContent.trim().split(/\s+/).find((w) => w.length >= 4 && p.proposedContent.toLowerCase().includes(w.toLowerCase())) ?? "";
    const failTerm = replayFailTerm.trim() || addedLine.slice(0, 80);
    const controlTerm = replayControlTerm.trim() || sharedWord;
    const unseenTerm = replayUnseenTerm.trim() || failTerm;
    await replayProposal(p.id, {
      cases: [
        { id: "failing-case", kind: "failing-case", description: p.observation, requiredTerms: failTerm ? [failTerm] : [] },
        { id: "passing-control", kind: "passing-control", description: "Preserves prior passing requirement", requiredTerms: controlTerm ? [controlTerm] : [] },
        { id: "unseen-example", kind: "unseen-example", description: "Unseen counterexample check", requiredTerms: unseenTerm ? [unseenTerm] : [] },
      ],
    });
  };
  const approveProposal = async (id: string) => {
    setError("");
    try {
      await req(`/api/kerr/learning/${encodeURIComponent(id)}/approve`, { ownerApprovedScopeWidening: true });
      load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  const undoProposal = async (id: string) => {
    setError("");
    try {
      await req(`/api/kerr/learning/${encodeURIComponent(id)}/undo`, { reason: "Restored prior version from Improvement panel." });
      load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  return (
    <section className="improvement-runs" aria-label="Auto-improvement runs">
      <div className="improvement-form" data-testid="learning-loop-section">
        <h3>Learn from corrections (Observe · Propose · Replay · Approve · Undo)</h3>
        <p className="quiet small-text">Propose one small change to a skill, retrieval rule, or worker briefing. Replay a known failure, passing control, and unseen counterexample before keeping it. Prior versions stay ready for Undo.</p>
        <div className="row-fields">
          <select aria-label="Target kind" value={propKind} onChange={(e) => setPropKind(e.target.value as "skill" | "retrieval-rule" | "worker-briefing")}>
            <option value="worker-briefing">Worker briefing</option>
            <option value="skill">Skill</option>
            <option value="retrieval-rule">Retrieval rule</option>
          </select>
          <input aria-label="Target key" value={propTarget} onChange={(e) => setPropTarget(e.target.value)} placeholder="Target name (e.g. quote-desk-briefing)" />
          <select aria-label="Scope" value={propScope} onChange={(e) => setPropScope(e.target.value as "session" | "project" | "global")}>
            <option value="session">Session only</option>
            <option value="project">Project</option>
            <option value="global">Global</option>
          </select>
        </div>
        <div className="row-fields">
          <input aria-label="Proposal title" value={propTitle} onChange={(e) => setPropTitle(e.target.value)} placeholder="Short change summary" />
          <input aria-label="Observed failure" value={propObs} onChange={(e) => setPropObs(e.target.value)} placeholder="Correction or repeated failure observed" />
        </div>
        <div className="row-fields">
          <textarea rows={2} aria-label="Current version" value={propPrev} onChange={(e) => setPropPrev(e.target.value)} placeholder="Current known-good text" />
          <textarea rows={2} aria-label="Proposed version" value={propNext} onChange={(e) => setPropNext(e.target.value)} placeholder="Proposed updated text" />
        </div>
        <div className="row-fields">
          <button type="button" className="primary small" disabled={!propTarget.trim() || !propTitle.trim() || !propObs.trim() || !propNext.trim()} onClick={() => void createProposal()}>
            Propose change
          </button>
        </div>
      </div>
      {proposals.map((p) => (
        <article key={p.id} className="improvement-card" data-testid={`learning-proposal-${p.id}`}>
          <header>
            <div>
              <strong>{p.title}</strong>
              <span className="quiet small-text"> · {p.kind} ({p.targetKey}) · scope: {p.scope}</span>
            </div>
            <span className={`improvement-trust ${p.status === "approved" ? "ok" : p.decision?.verdict === "revert" ? "warn" : ""}`}>
              {p.status}{p.decision ? ` · ${p.decision.verdict}` : ""}
            </span>
          </header>
          <p className="quiet small-text">Observed: {p.observation}</p>
          {p.addedPermissions.length > 0 && <p className="error">Broader permissions detected: {p.addedPermissions.join(", ")}</p>}
          <pre className="small-text">{p.diffSummary.join("\n")}</pre>
          {p.decision && (
            <p className="quiet small-text">
              Replay verdict ({p.decision.verdict}): {p.decision.reason}
              {p.replay?.costMs !== undefined ? ` · cost ${p.replay.costMs}ms` : ""}
            </p>
          )}
          {p.replay?.caseResults && p.replay.caseResults.length > 0 && (
            <ul className="quiet small-text">
              {p.replay.caseResults.map((cr) => (
                <li key={cr.id}>
                  <strong>{cr.kind}</strong>: baseline {cr.baselinePassed ? "pass" : "fail"} → candidate {cr.candidatePassed ? "pass" : "fail"} ({cr.detail})
                </li>
              ))}
            </ul>
          )}
          {p.revertReason && <p className="quiet small-text">Undo: {p.revertReason}</p>}
          <div className="row-fields">
            <input aria-label="Failing case check term" value={replayFailTerm} onChange={(e) => setReplayFailTerm(e.target.value)} placeholder="Failing case directive (optional)" />
            <input aria-label="Passing control check term" value={replayControlTerm} onChange={(e) => setReplayControlTerm(e.target.value)} placeholder="Control directive (optional)" />
            <input aria-label="Unseen counterexample check term" value={replayUnseenTerm} onChange={(e) => setReplayUnseenTerm(e.target.value)} placeholder="Unseen example directive (optional)" />
          </div>
          <div className="row-fields">
            <button
              type="button"
              className="ghost small"
              onClick={() => void runServerReplay(p)}
            >
              Run server 3-case replay
            </button>
            <button
              type="button"
              className="primary small"
              disabled={p.status === "approved" || p.decision?.verdict !== "keep"}
              onClick={() => void approveProposal(p.id)}
            >
              Approve for {p.scope}
            </button>
            {p.status === "approved" && (
              <>
                <button
                  type="button"
                  className="ghost small"
                  onClick={() => void req("/api/kerr/tool-bundles/from-rule", { proposalId: p.id }).then(() => load()).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))}
                >
                  Save as project tool
                </button>
                <button type="button" className="ghost small" onClick={() => void undoProposal(p.id)}>
                  Undo (restore prior)
                </button>
              </>
            )}
          </div>
        </article>
      ))}
      <div className="improvement-form">
        <h3>Auto-improvement</h3>
        <p className="quiet small-text">Kerr measures a known-win branch first, separates Improved / Worse / Within noise / Invalid, and keeps raw output for inspection. Nothing is published automatically.</p>
        <div className="row-fields">
          <input aria-label="Repository" value={repo} onChange={(event) => setRepo(event.target.value)} placeholder="Repository" />
          <input aria-label="Metric" value={metric} onChange={(event) => setMetric(event.target.value)} placeholder="Metric name" />
          <input aria-label="Metric unit" value={unit} onChange={(event) => setUnit(event.target.value)} placeholder="Unit (e.g. ms)" />
          <select aria-label="Direction" value={direction} onChange={(event) => setDirection(event.target.value as "lower" | "higher")}>
            <option value="lower">Lower is better</option>
            <option value="higher">Higher is better</option>
          </select>
        </div>
        <div className="row-fields">
          <input aria-label="Baseline samples" value={samples} onChange={(event) => setSamples(event.target.value)} placeholder="Samples, comma separated" />
          <input aria-label="Known-win branch or commit" value={knownWinRef} onChange={(event) => setKnownWinRef(event.target.value)} placeholder="Known-win branch or commit" />
          <input aria-label="Edit allowlist" value={allowlist} onChange={(event) => setAllowlist(event.target.value)} placeholder="src, tests" />
        </div>
        <div className="row-fields">
          <input aria-label="Metric command" value={metricCommand} onChange={(event) => setMetricCommand(event.target.value)} placeholder="Metric command (JSON {metric,value,unit,direction,caseId,runId} or number)" />
          <input aria-label="Test command" value={testCommand} onChange={(event) => setTestCommand(event.target.value)} placeholder="Test command" />
        </div>
        <div className="row-fields">
          <label className="inline small-text">
            <input type="checkbox" checked={requireStructured} onChange={(event) => setRequireStructured(event.target.checked)} />
            Require structured measurement JSON
          </label>
          <select aria-label="Generation bot" value={generationBot} onChange={(event) => setGenerationBot(event.target.value)}>
            {profiles.length === 0 && <option value="">No bots available</option>}
            {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
          </select>
          <button type="button" className="primary small" onClick={() => void create()}>Measure known win</button>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {runs.map((run) => {
        const unitLabel = run.unit ?? run.calibration.unit ?? "";
        const formatVal = (val: number) => unitLabel ? `${val} ${unitLabel}` : String(val);
        return (
          <article key={run.id} className="improvement-card">
            <header>
              <div>
                <strong>{run.metric}{unitLabel ? ` (${unitLabel})` : ""}</strong>
                <span className="quiet small-text"> · {run.repo}{run.requireStructured ? " · structured JSON required" : ""}</span>
              </div>
              <span className={`improvement-trust ${run.calibration.trusted ? "ok" : "warn"}`}>
                {run.calibration.trusted ? "Ruler valid" : "Ruler not trusted"}
              </span>
            </header>
            <p className="quiet small-text">
              Baseline {formatVal(Number(run.calibration.baseline.toFixed(2)))} · noise ±{formatVal(Number(run.calibration.noiseBand.toFixed(2)))} · {run.direction === "lower" ? "lower" : "higher"} is better
              {run.calibration.knownWin ? ` · known win ${formatVal(run.calibration.knownWin.value)} (${run.calibration.knownWin.passed ? "verified" : "not accepted"})` : ""}
            </p>
            {run.aaCheck ? (
              <p className={run.aaCheck.rankingPaused ? "campaign-stall-banner" : "quiet small-text"}>
                {run.aaCheck.rankingPaused ? "A/A self-check paused ranking: " : "A/A self-check passed: "}
                {run.aaCheck.reason}
              </p>
            ) : (
              <div className="row-fields">
                <span className="quiet small-text">Run identical-copy A/A self-check before ranking candidates.</span>
                <button type="button" className="ghost small" onClick={() => void runAaCheck(run.id)}>Run A/A self-check</button>
              </div>
            )}
            <table className="improvement-table">
              <thead><tr><th>Candidate</th><th>Value</th><th>Outcome</th><th>Reason</th></tr></thead>
              <tbody>
                {run.candidates.map((candidate) => {
                  const outcome = outcomeOf(candidate.decision);
                  const candUnit = candidate.decision.unit ?? candidate.structured?.unit ?? unitLabel;
                  return (
                    <tr key={candidate.id}>
                      <td>
                        {candidate.label}
                        {candidate.structured && (
                          <span className="quiet small-text"> · {candidate.structured.caseId}/{candidate.structured.runId}</span>
                        )}
                      </td>
                      <td>
                        {candidate.value === null
                          ? <span className="quiet">invalid</span>
                          : candUnit ? `${candidate.value} ${candUnit}` : candidate.value}
                      </td>
                      <td>
                        <span className={`outcome-pill outcome-${outcome}`}>{outcomeLabel(outcome)}</span>
                      </td>
                      <td>
                        <div>{candidate.decision.reason}</div>
                        {candidate.cost && (
                          <div className="quiet small-text">
                            Cost split · local {candidate.cost.totals.localTimeMs === null ? "unknown" : `${candidate.cost.totals.localTimeMs} ms`} · quota {candidate.cost.totals.quotaUnits === null ? "unknown" : candidate.cost.totals.quotaUnits} · billed {candidate.cost.billedUsdDisplay ?? (candidate.cost.totals.billedUsd === null ? "unknown" : `$${candidate.cost.totals.billedUsd.toFixed(4)}`)} · retries {candidate.cost.retries} · human {candidate.cost.humanMinutes} min
                          </div>
                        )}
                        {candidate.metricOutput && (
                          <details className="raw-output-details">
                            <summary className="quiet small-text">Raw output</summary>
                            <pre className="raw-output-pre">{candidate.metricOutput}</pre>
                          </details>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {run.candidates.filter((candidate) => candidate.worktree).map((candidate) => (
              <p key={`${candidate.id}-worktree`} className="quiet small-text" title={candidate.worktree}>Measured in {candidate.branch ?? "an isolated worktree"}.</p>
            ))}
            <MeasureForm onMeasure={(label, ref) => void measureCandidate(run.id, label, ref)} />
            <GenerateForm disabled={!generationBot} onGenerate={(label, prompt) => void generateCandidate(run.id, label, prompt)} />
          </article>
        );
      })}
      {Object.keys(pilotFlags).length > 0 && (
        <details className="improvement-card pilot-flags-card" data-testid="pilot-flags-section">
          <summary><strong>Workflows Pilot switches ({Object.values(pilotFlags).filter(Boolean).length}/{Object.keys(pilotFlags).length} enabled)</strong></summary>
          <p className="quiet small-text">Turn any Phase C workflow off to switch back to prior behavior immediately.</p>
          <div className="pilot-flags-grid">
            {Object.entries(pilotFlags).map(([key, enabled]) => (
              <label key={key} className="inline small-text">
                <input type="checkbox" checked={enabled} onChange={(e) => void togglePilotFlag(key, e.target.checked)} />
                {key}
              </label>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

function MeasureForm({ onMeasure }: { onMeasure: (label: string, candidateRef: string) => void }) {
  const [label, setLabel] = useState("");
  const [ref, setRef] = useState("");
  return (
    <div className="row-fields">
      <input aria-label="Measured candidate label" value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Candidate label" />
      <input aria-label="Candidate branch or commit" value={ref} onChange={(event) => setRef(event.target.value)} placeholder="Branch or commit" />
      <button type="button" className="primary small" disabled={!label.trim() || !ref.trim()} onClick={() => onMeasure(label, ref)}>Measure in worktree</button>
    </div>
  );
}

function GenerateForm({ disabled, onGenerate }: { disabled: boolean; onGenerate: (label: string, prompt: string) => void }) {
  const [label, setLabel] = useState("");
  const [prompt, setPrompt] = useState("");
  return (
    <div className="row-fields">
      <input aria-label="Generated candidate label" value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Generated candidate label" />
      <textarea rows={2} aria-label="Generation prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="What should the agent change?" />
      <button type="button" className="ghost small" disabled={disabled || !label.trim() || !prompt.trim()} onClick={() => { onGenerate(label, prompt); setLabel(""); setPrompt(""); }}>Generate and measure</button>
    </div>
  );
}
