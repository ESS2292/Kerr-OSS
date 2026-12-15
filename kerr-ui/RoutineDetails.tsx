import { useEffect, useState } from "react";
import {
  describeSchedule, formatNextRun, loadRoutineVersions, updateRoutineDefinition,
  type RoutineDefinition, type RoutineItem, type RoutineRunItem, type RoutineVersions,
} from "./routines-client";
import "./routine-details.css";

const CHECK_LABELS = { calendar: "Calendar", mail: "Mail", runs: "Routine runs" };
const STEPS = ["Schedule", "Criteria", "State", "Review", "Output"] as const;
const timeLabel = (time: number | undefined) => time === undefined ? "Time unavailable" : new Date(time).toLocaleString();
const checks = (value: RoutineDefinition) => value.checks?.map(check => CHECK_LABELS[check]).filter(Boolean).join(", ") || "None";
const delivery = (value: RoutineDefinition) => value.deliver === "brief" ? "Operating brief" : "Conversation";
const statusLabel = (status: string) => status.charAt(0).toUpperCase() + status.slice(1);
const snapshot = ({ name, prompt, schedule, checks, deliver }: RoutineDefinition): RoutineDefinition => ({ name, prompt, schedule, checks, deliver });
const compare = (a: RoutineDefinition, b: RoutineDefinition) => JSON.stringify(snapshot(a)) === JSON.stringify(snapshot(b));

interface Draft {
  definition: RoutineDefinition;
  current: RoutineDefinition;
  expectedRevision: number;
}

export function RoutineDetails({
  routine, runs, agent, onOpen, onSaved,
}: {
  routine: RoutineItem;
  runs: readonly RoutineRunItem[];
  agent: string;
  onOpen: (threadId: string) => void;
  onSaved: (routine: RoutineItem) => void;
}) {
  const [view, setView] = useState<"map" | "list">("map");
  const [step, setStep] = useState<(typeof STEPS)[number]>("Schedule");
  const [history, setHistory] = useState<RoutineVersions | null>(null);
  const [versionNumber, setVersionNumber] = useState<number | null>(null);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setLoadError("");
    void loadRoutineVersions(routine.id, controller.signal).then(
      value => { if (!controller.signal.aborted) setHistory(value); },
      error => { if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : "Couldn’t load revision history."); },
    );
    return () => controller.abort();
  }, [routine.id, routine.updatedAt, refresh]);

  const latest = runs[0];
  const output = latest?.threadId ?? routine.lastReportedThreadId ?? routine.resultsThreadId;
  const details = {
    Schedule: { heading: describeSchedule(routine.schedule), detail: !routine.enabled ? "Paused" : routine.nextRunAt ? formatNextRun(routine.nextRunAt) : "Next run unavailable" },
    Criteria: { heading: checks(routine), detail: "Saved checks determine whether there is new work to do." },
    State: { heading: routine.enabled ? "Enabled" : "Paused", detail: latest ? `Last run: ${statusLabel(latest.status)}` : "No recent runs" },
    Review: { heading: "Run review", detail: latest?.error ?? (latest ? `Last run: ${statusLabel(latest.status)}` : "No recent run to review") },
    Output: { heading: delivery(routine), detail: output ? "Output is available to open." : "No output to open yet" },
  };
  const currentVersion = history?.versions[0];
  const earlier = history?.versions.slice(1) ?? [];
  const selected = earlier.find(row => row.number === versionNumber) ?? earlier[0];
  const current = currentVersion?.definition ?? snapshot(routine);
  const stage = (definition: RoutineDefinition) => {
    if (!history) return;
    setDraft({ definition: snapshot(definition), current, expectedRevision: history.expectedRevision });
    setSaveError("");
    setSaved(false);
  };
  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || saving) return;
    setSaving(true);
    setSaveError("");
    const definition = { ...draft.definition, name: draft.definition.name.trim(), prompt: draft.definition.prompt.trim() };
    try {
      const result = await updateRoutineDefinition(routine.id, draft.expectedRevision, draft.current, definition);
      onSaved(result.routine);
      setDraft(null);
      setSaved(true);
      setRefresh(n => n + 1);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Couldn’t save the routine.");
    } finally {
      setSaving(false);
    }
  };
  const detail = details[step];

  return <div id={`routine-details-${routine.id}`} className="routine-details">
    <section aria-label="Routine map and steps">
      <div className="routine-detail-title">
        <h3>Routine map</h3>
        <div role="group" aria-label="Routine view">
          <button type="button" className="ghost small" aria-pressed={view === "map"} onClick={() => setView("map")}>Map</button>
          <button type="button" className="ghost small" aria-pressed={view === "list"} onClick={() => setView("list")}>Step list</button>
        </div>
      </div>
      <ol aria-label={view === "map" ? "Routine map" : "Routine steps"} className={`routine-steps ${view}`}>
        {STEPS.map(name => <li key={name}><button type="button" aria-pressed={step === name} onClick={() => setStep(name)}>
          <span>{name}</span><small>{details[name].heading}</small>
        </button></li>)}
      </ol>
      <dl className="routine-selected-step" aria-label="Selected step">
        <div><dt>Step</dt><dd>{step}</dd></div>
        <div><dt>Current</dt><dd>{detail.heading}</dd></div>
        <div><dt>Details</dt><dd>{detail.detail}</dd></div>
      </dl>
      {step === "Output" && output && <button type="button" className="link" onClick={() => onOpen(output)}>Open latest output</button>}
    </section>

    <section aria-label="Version history">
      <div className="routine-detail-title">
        <h3>Version history</h3>
        {history && !draft && <button type="button" className="link" onClick={() => stage(current)}>Edit draft</button>}
      </div>
      {loadError && <div><p role="alert">{loadError}</p><button type="button" className="link" onClick={() => setRefresh(n => n + 1)}>Retry history</button></div>}
      {!history && !loadError && <p role="status" className="quiet">Loading saved revisions…</p>}
      {history && (selected ? <>
        <label>Compare with <select value={selected.number} onChange={event => setVersionNumber(Number(event.target.value))}>
          {earlier.map(version => <option key={version.number} value={version.number}>Revision {version.number} · {timeLabel(version.at)}</option>)}
        </select></label>
        <div className="routine-comparison">
          <Definition column={`Current · Revision ${currentVersion?.number ?? 1}`} definition={current} />
          <Definition column={`Revision ${selected.number}`} definition={selected.definition} />
        </div>
        {!draft && <button type="button" className="ghost small" onClick={() => stage(selected.definition)}>Restore as draft</button>}
      </> : <p className="quiet">Earlier definitions will appear here after changes are saved.</p>)}
      {draft && <form className="routine-revision-draft" onSubmit={save}>
        <h4>Routine draft</h4>
        <p className="quiet">This draft leaves the live routine and run history in place. Saving applies the definition to future runs and keeps its enabled or paused state.</p>
        <label>Draft name<input aria-label="Draft name" maxLength={80} required value={draft.definition.name}
          onChange={event => setDraft({ ...draft, definition: { ...draft.definition, name: event.target.value } })} /></label>
        <label>Draft instructions<textarea aria-label="Draft instructions" rows={4} maxLength={20_000} required value={draft.definition.prompt}
          onChange={event => setDraft({ ...draft, definition: { ...draft.definition, prompt: event.target.value } })} /></label>
        <Definition column="Draft schedule, criteria, and output" definition={draft.definition} summaryOnly />
        <p className="quiet">Assigned to {agent}</p>
        {saveError && <p role="alert">{saveError}</p>}
        <div className="routine-actions">
          <button className="primary small" disabled={saving || compare(draft.current, draft.definition) || !draft.definition.name.trim() || !draft.definition.prompt.trim()}>
            {saving ? "Saving…" : "Save as new revision"}
          </button>
          <button type="button" className="ghost small" disabled={saving} onClick={() => { setDraft(null); setSaveError(""); }}>Discard draft</button>
        </div>
      </form>}
      {saved && <p role="status">Saved as a new revision.</p>}
    </section>

    <section aria-label="Run history">
      <h3>Run history</h3>
      {runs.length ? <ol className="routine-history">{runs.map(run => <li key={run.id}>
        <div><strong>{statusLabel(run.status)}</strong><small>{timeLabel(run.startedAt ?? run.createdAt)}</small>
          {run.error && <p>{run.error}</p>}</div>
        {run.threadId && <button type="button" className="link small" onClick={() => onOpen(run.threadId!)}>Open run output</button>}
      </li>)}</ol> : <p className="quiet">No runs in the last seven days.</p>}
    </section>
  </div>;
}

function Definition({ column, definition, summaryOnly = false }: { column: string; definition: RoutineDefinition; summaryOnly?: boolean }) {
  const schedule = definition.schedule;
  return <div className="routine-definition">
    <h4>{column}</h4>
    <dl>
      {!summaryOnly && <><dt>Name</dt><dd>{definition.name}</dd><dt>Instructions</dt><dd className="routine-version-prompt">{definition.prompt}</dd></>}
      <dt>Schedule</dt><dd>{describeSchedule(schedule)}</dd>
      {schedule.type === "cron" && (schedule.timeZone ?? schedule.timezone) && <><dt>Time zone</dt><dd>{schedule.timeZone ?? schedule.timezone}</dd></>}
      {schedule.type === "interval" && <>
        <dt>Anchor</dt><dd>{timeLabel(schedule.anchorAt)}</dd>
        {schedule.weekdays && <><dt>Days</dt><dd>{schedule.weekdays.map(day => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][day]).join(", ")}</dd></>}
        {schedule.window && <><dt>Run window</dt><dd>{schedule.window.start} to {schedule.window.end}</dd></>}
        {schedule.endsAt && <><dt>Ends</dt><dd>{timeLabel(schedule.endsAt)}</dd></>}
      </>}
      <dt>Criteria</dt><dd>{checks(definition)}</dd>
      <dt>Output</dt><dd>{delivery(definition)}</dd>
    </dl>
  </div>;
}
