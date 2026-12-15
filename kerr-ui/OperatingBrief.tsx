import { useEffect, useState, useSyncExternalStore } from "react";
import { loadGoalContracts } from "./goal-contract";
import { briefRows, freshnessLabel, readCaptures, setCaptureCompleted, type BriefInput, type BriefRow, type Capture, type CharterGapItem, type ContextSource, type OpsEscalationBriefItem, type RegressionBriefItem, type RoutineSource, type SourceDestination } from "./operating-brief";
import { loadRoutines } from "./routines-client";
import { readSignalFreshness, watchSignalFreshness } from "./signals-client";
import { useDialog } from "./use-dialog";
import "./founderos.css";

const GROUPS: readonly [BriefRow["group"], string][] = [
  ["decision", "Needs a decision"], ["moving", "In motion"], ["draft", "Draft"], ["done", "Done"],
];

interface Props {
  open: boolean;
  live: Pick<BriefInput, "loaded" | "profiles" | "sessions" | "finished" | "failedSend">;
  selected: string | null;
  onSelect: (id: string) => void;
  onOpenSource: (destination: SourceDestination) => void;
  onDraft: (source: ContextSource) => void;
  onClose: () => void;
}

export function OperatingBrief({ open, live, selected, onSelect, onOpenSource, onDraft, onClose }: Props) {
  const [routine, setRoutine] = useState<RoutineSource>({ state: "unknown" });
  const [charterGaps, setCharterGaps] = useState<CharterGapItem[]>([]);
  const [regressions, setRegressions] = useState<RegressionBriefItem[]>([]);
  const [opsEscalations, setOpsEscalations] = useState<OpsEscalationBriefItem[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [captures, setCaptures] = useState<Capture[]>([]);
  const [captureError, setCaptureError] = useState("");
  const scan = useSyncExternalStore(watchSignalFreshness, readSignalFreshness);
  useDialog(onClose, open);

  useEffect(() => {
    if (!open) return;
    try { setCaptures(readCaptures(localStorage)); setCaptureError(""); }
    catch { setCaptureError("Kerr couldn’t open saved notes and tasks on this device."); }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    void loadRoutines().then(data => {
      if (active) setRoutine({ state: "ready", data, lastVerifiedAt: Date.now() });
    }, () => {
      if (active) setRoutine(previous => ({
        state: "unavailable",
        lastVerifiedAt: previous.state !== "unknown" ? previous.lastVerifiedAt : undefined,
      }));
    }).finally(() => { if (active) setLoading(false); });
    void fetch("/api/kerr/departments/charters").then(r => r.ok ? r.json() : null).then((data: { gaps?: CharterGapItem[] } | null) => {
      if (active && Array.isArray(data?.gaps)) setCharterGaps(data.gaps);
    }).catch(() => undefined);
    void fetch("/api/kerr/regressions").then(r => r.ok ? r.json() : null).then((data: { regressions?: RegressionBriefItem[] } | null) => {
      if (active && Array.isArray(data?.regressions)) setRegressions(data.regressions);
    }).catch(() => undefined);
    void fetch("/api/kerr/ops-intake").then(r => r.ok ? r.json() : null).then((data: { escalations?: OpsEscalationBriefItem[] } | null) => {
      if (active && Array.isArray(data?.escalations)) setOpsEscalations(data.escalations);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [open, refresh]);

  if (!open) return null;
  const now = Date.now();
  const rows = briefRows({ ...live, now, goals: loadGoalContracts(), routines: routine, signals: scan, charterGaps, regressions, opsEscalations });
  const entry = rows.find(row => row.source.id === selected) ?? GROUPS.map(([group]) => rows.find(row => row.group === group)).find(Boolean);
  const handleTask = (item: Capture) => {
    try { setCaptures(setCaptureCompleted(localStorage, item.id, !item.completed)); setCaptureError(""); }
    catch { setCaptureError("Kerr couldn’t save this change. Try again."); }
  };

  return <div className="scrim" onMouseDown={onClose}>
    <section className="founder-sheet" role="dialog" aria-modal="true" aria-label="Operating brief" onMouseDown={event => event.stopPropagation()}>
      <header className="founder-sheet-head">
        <h2>Operating brief</h2>
        <button type="button" className="link" onClick={onClose}>Close</button>
      </header>
      <div className="founder-split">
        <div className="founder-list-pane">
          {!live.loaded && <p role="status" className="quiet">Waiting for session data.</p>}
          {GROUPS.map(([group, label]) => {
            const items = rows.filter(row => row.group === group);
            return <section key={group} aria-label={label} className="founder-list-group">
              <h3>{label}</h3>
              {items.length ? <ul className="founder-list">{items.map(row => <li key={row.source.id}>
                <button type="button" className="founder-row" aria-pressed={row.source.id === entry?.source.id} onClick={() => onSelect(row.source.id)}>
                  <span>{row.source.title}</span>
                  <small className="quiet">{row.owner ? `${row.owner} · ` : ""}{row.source.kind} · {row.group === "draft" ? "Draft · Not verified" : row.source.health === "ready" && row.source.verifiedAt ? "Current" : freshnessLabel(row.source, now)}</small>
                </button>
              </li>)}</ul> : <p className="quiet">{group === "decision" ? "No decisions waiting." : group === "moving" ? "No active work." : group === "draft" ? "No draft goals." : "No recent completions."}</p>}
            </section>;
          })}
          {loading ? <p role="status" className="quiet">Checking routines…</p> : routine.state === "unavailable"
            ? <button type="button" className="link" onClick={() => setRefresh(n => n + 1)}>Retry routines</button> : null}
        </div>
        <div className="founder-reader">
          {entry && <section aria-label="Selected source">
            <h3>{entry.source.title}</h3>
            <p>{entry.source.detail}</p>
            {entry.source.evidence && (
              <dl className="founder-evidence" aria-label="Supporting evidence">
                {entry.source.evidence.changed && <><dt>What changed</dt><dd>{entry.source.evidence.changed}</dd></>}
                {entry.source.evidence.needsYou && <><dt>What needs you</dt><dd>{entry.source.evidence.needsYou}</dd></>}
                {entry.source.evidence.proof && <><dt>Evidence</dt><dd>{entry.source.evidence.proof}</dd></>}
              </dl>
            )}
            <p className="quiet">{entry.owner ? `${entry.owner} · ` : ""}{freshnessLabel(entry.source, now)}</p>
            <div className="founder-actions">
              {entry.source.destination && <button type="button" className="primary small" onClick={() => onOpenSource(entry.source.destination!)}>Open source</button>}
              <button type="button" className="ghost small" onClick={() => onDraft(entry.source)}>Draft follow-up</button>
            </div>
          </section>}
          <section aria-label="Saved notes and tasks">
            <h3>Saved notes and tasks</h3>
            {captureError && <p role="alert">{captureError}</p>}
            {captures.length ? <ul className="founder-list">{captures.map(item => <li key={item.id} className="founder-capture">
              {item.kind === "task" ? <label>
                <input type="checkbox" checked={item.completed} onChange={() => handleTask(item)} />
                <span>{item.text}</span>
              </label> : <p>{item.text}</p>}
              <small className="quiet">{item.kind === "task" ? "Personal task" : "Note"} · {new Date(item.at).toLocaleString()}</small>
            </li>)}</ul> : <p className="quiet">Use Draft actions on Brain to save a note or personal task.</p>}
          </section>
        </div>
      </div>
    </section>
  </div>;
}
