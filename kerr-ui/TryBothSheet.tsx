// Phase 3 / Upgrade 03 UI: "Try both" competing solutions panel in Chats.
// Checks prerequisites, isolates Git worktrees/folders, dispatches 2 parallel workers with upfront
// acceptance tests, rejects unchanged copies, and reports honest verdicts (option-a, option-b, both, tie, inconclusive, neither).
import { useEffect, useState } from "react";
import { toast } from "./Toasts";
import "./founderos.css";

interface TryBothVerify {
  ok: boolean;
  status: "passed" | "failed" | "skipped";
  command: string;
  durationMs: number;
  errorCount: number;
  skipped?: string;
}

interface TryBothPrereq {
  ok: boolean;
  checks: { name: string; ok: boolean; detail: string }[];
}

interface TryBothOptionView {
  id: "option-a" | "option-b";
  label: string;
  prompt: string;
  workspaceDir: string;
  worktreeBranch?: string;
  workerId?: string;
  workerStatus?: "idle" | "dispatched" | "running" | "completed" | "failed" | "timed_out";
  workerError?: string;
  baseHash?: string;
  outputHash?: string;
  changed?: boolean;
  changedFiles?: string[];
  rejectedUnchanged?: boolean;
  verify?: TryBothVerify;
}

type TryBothVerdict = "pending" | "running" | "option-a" | "option-b" | "both" | "neither" | "tie" | "inconclusive";

interface TryBothRunView {
  id: string;
  title: string;
  baseCommit?: string;
  baseHash?: string;
  isolationMode?: "git-worktree" | "copy" | "empty";
  acceptanceCommand?: string;
  speedObjective?: boolean;
  prerequisites?: TryBothPrereq;
  verdict: TryBothVerdict;
  verdictReason: string;
  createdAt: number;
  options: [TryBothOptionView, TryBothOptionView];
}

interface BotChoice {
  id: string;
  name: string;
}

const VERDICT_LABEL: Record<TryBothVerdict, string> = {
  pending: "Pending check",
  running: "Workers running",
  "option-a": "Option A",
  "option-b": "Option B",
  both: "Both passed",
  tie: "Equal-time tie",
  inconclusive: "Inconclusive",
  neither: "Neither recommended",
};

const VERDICT_TONE: Record<TryBothVerdict, string> = {
  pending: "muted",
  running: "muted",
  "option-a": "ok",
  "option-b": "ok",
  both: "ok",
  tie: "muted",
  inconclusive: "muted",
  neither: "err",
};

export function TryBothSheet({ onClose }: { onClose: () => void }) {
  const [runs, setRuns] = useState<TryBothRunView[]>([]);
  const [bots, setBots] = useState<BotChoice[]>([]);
  const [title, setTitle] = useState("");
  const [optionA, setOptionA] = useState("");
  const [optionB, setOptionB] = useState("");
  const [cwd, setCwd] = useState("");
  const [acceptanceCommand, setAcceptanceCommand] = useState("");
  const [workerA, setWorkerA] = useState("");
  const [workerB, setWorkerB] = useState("");
  const [speedObjective, setSpeedObjective] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const [runsRes, botsRes] = await Promise.all([
        fetch("/api/kerr/try-both"),
        fetch("/api/bots").catch(() => null),
      ]);
      if (runsRes.ok) {
        const data = (await runsRes.json()) as { runs?: TryBothRunView[] };
        setRuns(Array.isArray(data.runs) ? data.runs : []);
      }
      if (botsRes && botsRes.ok) {
        const bData = (await botsRes.json()) as { bots?: { id: string; name: string; hidden?: boolean }[] };
        const visible = (bData.bots ?? []).filter((b) => !b.hidden).map((b) => ({ id: b.id, name: b.name }));
        setBots(visible);
        if (visible.length > 0) {
          setWorkerA((prev) => prev || visible[0]!.id);
          setWorkerB((prev) => prev || (visible[1]?.id ?? visible[0]!.id));
        }
      }
    } catch {}
  };

  useEffect(() => { void load(); }, []);

  const create = async (dispatchNow: boolean) => {
    if (!title.trim() || !optionA.trim() || !optionB.trim() || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/kerr/try-both", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          optionA: optionA.trim(),
          optionB: optionB.trim(),
          ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
          ...(acceptanceCommand.trim() ? { acceptanceCommand: acceptanceCommand.trim() } : {}),
          ...(workerA ? { workerA } : {}),
          ...(workerB ? { workerB } : {}),
          speedObjective,
          dispatch: dispatchNow,
        }),
      });
      const data = (await res.json()) as { run?: TryBothRunView; error?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setTitle("");
      setOptionA("");
      setOptionB("");
      if (data.run) setRuns((prev) => [data.run!, ...prev]);
      toast(dispatchNow ? "Dispatched 2 parallel workers and evaluated." : "Created 2 isolated workspaces for Try both.");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const dispatch = async (id: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/kerr/try-both/${encodeURIComponent(id)}/dispatch`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...(workerA ? { workerA } : {}), ...(workerB ? { workerB } : {}) }),
      });
      const data = (await res.json()) as { run?: TryBothRunView; error?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (data.run) setRuns((prev) => prev.map((r) => (r.id === id ? data.run! : r)));
      toast(`Verdict: ${data.run ? VERDICT_LABEL[data.run.verdict] : "updated"}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const evaluate = async (id: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/kerr/try-both/${encodeURIComponent(id)}/evaluate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as { run?: TryBothRunView; error?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (data.run) setRuns((prev) => prev.map((r) => (r.id === id ? data.run! : r)));
      toast(`Verdict: ${data.run ? VERDICT_LABEL[data.run.verdict] : "updated"}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="try-both-sheet roadmap-reveal" aria-label="Try both competing solutions" data-testid="try-both-sheet">
      <header className="try-both-head">
        <div>
          <strong>Try both</strong>
          <span className="quiet">2 isolated worktrees · upfront acceptance tests · rejects unchanged copies &amp; equal-time ties</span>
        </div>
        <button type="button" className="ghost small" onClick={onClose}>Close</button>
      </header>
      <form className="roadmap-form" onSubmit={(e) => { e.preventDefault(); void create(false); }}>
        <div className="roadmap-grid-2">
          <label>
            <span>Problem title</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Fix checkout race" required />
          </label>
          <label>
            <span>Project folder (optional)</span>
            <input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="Git repo or folder isolated for both workers" />
          </label>
        </div>
        <div className="roadmap-grid-2">
          <label>
            <span>Independent acceptance check (optional)</span>
            <input value={acceptanceCommand} onChange={(e) => setAcceptanceCommand(e.target.value)} placeholder="e.g. pnpm test -- checkout" />
          </label>
          <label className="try-both-speed-toggle">
            <input type="checkbox" checked={speedObjective} onChange={(e) => setSpeedObjective(e.target.checked)} />
            <span>Speed is the objective (rank passing solutions by time; equal times still tie)</span>
          </label>
        </div>
        {bots.length > 0 && (
          <div className="roadmap-grid-2">
            <label>
              <span>Option A worker</span>
              <select value={workerA} onChange={(e) => setWorkerA(e.target.value)}>
                {bots.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
            <label>
              <span>Option B worker</span>
              <select value={workerB} onChange={(e) => setWorkerB(e.target.value)}>
                {bots.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
          </div>
        )}
        <div className="roadmap-grid-2">
          <label>
            <span>Option A approach</span>
            <textarea rows={2} value={optionA} onChange={(e) => setOptionA(e.target.value)} placeholder="Describe the first solution strategy" required />
          </label>
          <label>
            <span>Option B approach</span>
            <textarea rows={2} value={optionB} onChange={(e) => setOptionB(e.target.value)} placeholder="Describe the competing solution strategy" required />
          </label>
        </div>
        <div className="founder-actions">
          <button type="button" className="primary small" disabled={busy || !title.trim() || !optionA.trim() || !optionB.trim() || !bots.length} onClick={() => void create(true)}>
            {busy ? "Running…" : "Dispatch 2 workers"}
          </button>
          <button type="submit" className="ghost small" disabled={busy || !title.trim() || !optionA.trim() || !optionB.trim()}>
            {busy ? "Creating…" : "Prepare workspaces only"}
          </button>
        </div>
      </form>
      {runs.length > 0 && (
        <ul className="try-both-list">
          {runs.slice(0, 6).map((run) => (
            <li key={run.id} className="try-both-run">
              <div className="roadmap-row-top">
                <strong>{run.title}</strong>
                <div className="founder-actions">
                  <span className={`roadmap-pill ${VERDICT_TONE[run.verdict] ?? "muted"}`}>
                    {VERDICT_LABEL[run.verdict] ?? run.verdict}
                  </span>
                  {run.options.every((o) => !o.workerStatus || o.workerStatus === "idle") && bots.length > 0 && (
                    <button type="button" className="ghost small" disabled={busy} onClick={() => void dispatch(run.id)}>Dispatch</button>
                  )}
                  <button type="button" className="ghost small" disabled={busy} onClick={() => void evaluate(run.id)}>Run check</button>
                </div>
              </div>
              <p className="quiet">{run.verdictReason}</p>
              <div className="try-both-meta">
                <span>{run.isolationMode === "git-worktree" ? `Git worktrees @ ${run.baseCommit?.slice(0, 8) ?? "HEAD"}` : run.isolationMode === "copy" ? "Isolated copies" : "Empty folders"}</span>
                {run.prerequisites && <span>{run.prerequisites.ok ? "Prereqs OK" : "Prereq gap"}</span>}
                {run.speedObjective && <span>Speed objective</span>}
                {run.options.map((opt) => (
                  <span key={opt.id}>
                    {opt.label}: {opt.workerStatus && opt.workerStatus !== "idle" ? opt.workerStatus : "ready"}
                    {opt.rejectedUnchanged ? " · unchanged (rejected)" : opt.changedFiles?.length ? ` · ${opt.changedFiles.length} file(s)` : ""}
                    {opt.outputHash ? ` · ${opt.outputHash.slice(0, 8)}` : ""}
                  </span>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
