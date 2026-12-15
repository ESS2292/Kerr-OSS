// Unified Automations & Routines Hub inside Kerr's Work drawer: inspect, toggle, trigger, cancel, and create
// scheduled routines across every agent in one place.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Profile } from "./client";
import {
  cancelRoutineRun,
  createRoutine,
  deleteRoutine,
  describeSchedule,
  formatNextRun,
  loadRoutines,
  runRoutineNow,
  toggleRoutine,
  type RoutineItem,
  type RoutineRunItem,
  type RoutineSchedule,
} from "./routines-client";
import { toast } from "./Toasts";
import { blockedUnderPlanOnly, estimateRoutine, routineLine } from "./cost-estimates";
import { useBilling } from "./use-billing";
import { RoutineRehearsal } from "./RoutineRehearsal";
import { RoutineDetails } from "./RoutineDetails";

type Filter = "all" | "active" | "paused" | "failed";
type PresetKind = "daily" | "weekdays" | "interval" | "cron";

const ACTIVE_RUN_STATES = new Set(["queued", "running", "waiting"]);
const MEMORY_SUFFIX = "\n\nWhen finished, save the concise key findings or decisions to Kerr's ai-memory using memory_write_page.";

export function RoutinesTab({
  profiles,
  onOpen,
  initialRoutineId = null,
}: {
  profiles: Profile[];
  onOpen: (threadId: string) => void;
  initialRoutineId?: string | null;
}) {
  const [routines, setRoutines] = useState<RoutineItem[]>([]);
  const [runs, setRuns] = useState<RoutineRunItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [inspectedId, setInspectedId] = useState<string | null>(initialRoutineId);
  const reloadSequence = useRef(0);
  useEffect(() => {
    if (!initialRoutineId) return;
    setInspectedId(initialRoutineId);
    setFilter("all");
  }, [initialRoutineId]);

  // Quick-create state
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [botId, setBotId] = useState(() => profiles.find((p) => p.chief)?.id ?? profiles[0]?.id ?? "");
  const [kind, setKind] = useState<PresetKind>("daily");
  const [time, setTime] = useState("09:00");
  const [everyMins, setEveryMins] = useState("60");
  const [cronExpr, setCronExpr] = useState("0 9 * * 1-5");
  const [prompt, setPrompt] = useState("");
  const [saveToMemory, setSaveToMemory] = useState(true);

  const reload = useCallback(async () => {
    const request = ++reloadSequence.current;
    try {
      const data = await loadRoutines();
      if (request !== reloadSequence.current) return;
      setRoutines(data.routines);
      setRuns(data.runs);
      setError(null);
    } catch (e) {
      if (request !== reloadSequence.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (request === reloadSequence.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    const t = window.setInterval(() => { if (!document.hidden) void reload(); }, 15_000);
    return () => window.clearInterval(t);
  }, [reload]);

  const botName = useMemo(() => {
    const map = new Map(profiles.map((p) => [p.id, p.name]));
    return (id: string) => map.get(id) ?? "Agent";
  }, [profiles]);

  const runsByRoutine = useMemo(() => {
    const map = new Map<string, RoutineRunItem[]>();
    for (const run of runs) {
      const matching = map.get(run.routineId) ?? [];
      matching.push(run);
      map.set(run.routineId, matching);
    }
    for (const matching of map.values()) matching.sort((a, b) => (b.startedAt ?? b.createdAt ?? 0) - (a.startedAt ?? a.createdAt ?? 0));
    return map;
  }, [runs]);

  const filtered = useMemo(() => {
    return routines.filter((r) => {
      if (filter === "active") return r.enabled;
      if (filter === "paused") return !r.enabled;
      if (filter === "failed") return (r.failureStreak ?? 0) > 0 || runsByRoutine.get(r.id)?.[0]?.status === "failed";
      return true;
    });
  }, [routines, filter, runsByRoutine]);

  const counts = useMemo(() => ({
    active: routines.filter((r) => r.enabled).length,
    paused: routines.filter((r) => !r.enabled).length,
    failed: routines.filter((r) => (r.failureStreak ?? 0) > 0 || runsByRoutine.get(r.id)?.[0]?.status === "failed").length,
  }), [routines, runsByRoutine]);

  const handleToggle = async (r: RoutineItem) => {
    setBusyId(r.id);
    try {
      await toggleRoutine(r.id, !r.enabled);
      await reload();
      toast(r.enabled ? `Paused "${r.name}"` : `Enabled "${r.name}"`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not update routine", { tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNow = async (r: RoutineItem) => {
    setBusyId(r.id);
    try {
      await runRoutineNow(r.id);
      await reload();
      toast(`Started "${r.name}"`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not run routine", { tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const handleCancel = async (run: RoutineRunItem) => {
    setBusyId(run.routineId);
    try {
      await cancelRoutineRun(run.id);
      await reload();
      toast("Cancelled active routine run");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not cancel run", { tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (r: RoutineItem) => {
    setBusyId(r.id);
    try {
      await deleteRoutine(r.id);
      await reload();
      toast(`Deleted "${r.name}"`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not delete routine", { tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const draftSchedule = (): RoutineSchedule =>
    kind === "daily" ? { type: "daily", time: time || "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] }
    : kind === "weekdays" ? { type: "daily", time: time || "09:00", weekdays: [1, 2, 3, 4, 5] }
    : kind === "interval" ? { type: "interval", everyMinutes: Math.max(5, Math.min(10080, Number(everyMins) || 60)), anchorAt: Date.now() }
    : { type: "cron", expression: cronExpr.trim() || "0 9 * * 1-5" };
  const draftAgent = profiles.find((p) => p.id === botId) ?? profiles[0];
  const { billing, payerOf } = useBilling();
  const routineEstimate = creating && draftAgent ? estimateRoutine(draftSchedule(), { engine: draftAgent.engine, model: draftAgent.model, payer: payerOf(draftAgent.engine, draftAgent.model) }) : null;
  const routineBlocked = billing === "subscriptions-only" && routineEstimate ? blockedUnderPlanOnly(routineEstimate.payers) : [];

  const handleCreate = async () => {
    const cleanName = name.trim();
    const cleanPrompt = prompt.trim();
    const targetBot = botId || profiles[0]?.id;
    if (!cleanName || !cleanPrompt || !targetBot) return;
    let schedule: RoutineSchedule;
    if (kind === "daily") {
      schedule = { type: "daily", time: time || "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] };
    } else if (kind === "weekdays") {
      schedule = { type: "daily", time: time || "09:00", weekdays: [1, 2, 3, 4, 5] };
    } else if (kind === "interval") {
      schedule = { type: "interval", everyMinutes: Math.max(5, Math.min(10080, Number(everyMins) || 60)), anchorAt: Date.now() };
    } else {
      schedule = { type: "cron", expression: cronExpr.trim() || "0 9 * * 1-5" };
    }
    setBusyId("__create__");
    try {
      await createRoutine({
        name: cleanName,
        botId: targetBot,
        prompt: saveToMemory ? `${cleanPrompt}${MEMORY_SUFFIX}` : cleanPrompt,
        schedule,
        enabled: true,
      });
      setName("");
      setPrompt("");
      setCreating(false);
      await reload();
      toast(`Created routine "${cleanName}"`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not create routine", { tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="routines-hub">
      <div className="routines-top">
        <p className="quiet">Every scheduled routine across your Kerr agents in one place — pause, trigger immediately, or inspect failures.</p>
        <button type="button" className="primary small" onClick={() => setCreating((v) => !v)}>
          {creating ? "Cancel" : "+ New routine"}
        </button>
      </div>

      {creating && (
        <div className="routine-create">
          <div className="row-fields">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Routine name (e.g. Morning repo & PR check)" aria-label="Routine name" />
            <select value={botId} onChange={(e) => setBotId(e.target.value)}>
              {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div className="row-fields">
            <select value={kind} onChange={(e) => setKind(e.target.value as PresetKind)}>
              <option value="daily">Daily</option>
              <option value="weekdays">Weekdays (Mon–Fri)</option>
              <option value="interval">Every N minutes</option>
              <option value="cron">Custom cron</option>
            </select>
            {(kind === "daily" || kind === "weekdays") && (
              <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Time of day" />
            )}
            {kind === "interval" && (
              <input type="number" min={5} max={10080} value={everyMins} onChange={(e) => setEveryMins(e.target.value)} placeholder="Minutes" aria-label="Interval minutes" />
            )}
            {kind === "cron" && (
              <input className="mono" value={cronExpr} onChange={(e) => setCronExpr(e.target.value)} placeholder="0 9 * * 1-5" aria-label="Cron expression" />
            )}
          </div>
          <textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="What should the agent do on each run?" />
          {routineEstimate ? (
            <p className={`run-estimate${routineEstimate.heavy ? " heavy" : ""}`} title="A rough estimate: a typical run is a prompt plus a few tool calls, about 15k tokens. Long tasks use more.">
              {routineLine(routineEstimate)}{routineEstimate.heavy ? " · that's a lot of runs, check the schedule" : ""}
            </p>
          ) : kind === "cron" ? <p className="run-estimate">Can't read this cron expression yet, so no estimate.</p> : null}
          {routineBlocked.length > 0 && <p className="error" role="alert">Subscription and local only is on, so runs on {routineBlocked.map((p) => p.name).join(", ")} will be held. Pick an agent on a subscription or local model.</p>}
          {draftAgent && <RoutineRehearsal schedule={draftSchedule()} saveToMemory={saveToMemory} agent={draftAgent.name} />}
          <div className="routine-create-foot">
            <label className="routine-mem-check">
              <input type="checkbox" checked={saveToMemory} onChange={(e) => setSaveToMemory(e.target.checked)} />
              <span>Save findings to Kerr ai-memory</span>
            </label>
            <button type="button" className="primary small" disabled={!name.trim() || !prompt.trim() || busyId === "__create__"} onClick={() => void handleCreate()}>
              {busyId === "__create__" ? "Creating…" : "Create routine"}
            </button>
          </div>
        </div>
      )}

      <div className="mc-filters" role="tablist" aria-label="Filter routines">
        <button type="button" role="tab" aria-selected={filter === "all"} className={`mc-filter${filter === "all" ? " on" : ""}`} onClick={() => setFilter("all")}>
          All{routines.length ? <b>{routines.length}</b> : null}
        </button>
        <button type="button" role="tab" aria-selected={filter === "active"} className={`mc-filter${filter === "active" ? " on" : ""}`} onClick={() => setFilter("active")}>
          Active{counts.active ? <b>{counts.active}</b> : null}
        </button>
        <button type="button" role="tab" aria-selected={filter === "paused"} className={`mc-filter${filter === "paused" ? " on" : ""}`} onClick={() => setFilter("paused")}>
          Paused{counts.paused ? <b>{counts.paused}</b> : null}
        </button>
        <button type="button" role="tab" aria-selected={filter === "failed"} className={`mc-filter${filter === "failed" ? " on" : ""}`} onClick={() => setFilter("failed")}>
          Failed{counts.failed ? <b>{counts.failed}</b> : null}
        </button>
      </div>

      {error && <p className="error small-text">{error}</p>}
      {initialRoutineId && !loading && !error && !routines.some(routine => routine.id === initialRoutineId) && (
        <p className="quiet" role="status">That routine is no longer available.</p>
      )}
      {loading && !routines.length && <p className="quiet">Loading routines…</p>}
      {!loading && !filtered.length && (
        <p className="quiet">{routines.length ? "No routines match this filter." : "No scheduled routines yet. Click + New routine to automate recurring agent work."}</p>
      )}

      <div className="routine-list">
        {filtered.map((r) => {
          const history = runsByRoutine.get(r.id) ?? [];
          const latest = history[0];
          const running = Boolean(latest && ACTIVE_RUN_STATES.has(latest.status));
          const failed = (r.failureStreak ?? 0) > 0 || latest?.status === "failed";
          const threadId = latest?.threadId ?? r.lastReportedThreadId ?? r.resultsThreadId;
          const tone = running ? "running" : failed ? "failed" : r.enabled ? "idle" : "paused";
          const disabled = busyId === r.id;
          return (
            <div key={r.id} className={`routine-card ${tone}`}>
              <div className="routine-card-head">
                <span className="routine-title">
                  <i className={`state ${running ? "running" : failed ? "failed" : "idle"}`} aria-hidden />
                  <strong>{r.name}</strong>
                  <span className="routine-agent">{botName(r.botId)}</span>
                </span>
                <span className="routine-meta">
                  <span>{describeSchedule(r.schedule)}</span>
                  <span className="routine-next">{running ? "Running now" : r.enabled ? formatNextRun(r.nextRunAt) : "Paused"}</span>
                  {r.weekRuns && r.weekRuns.total > 0 && (
                    <span className="routine-week">{r.weekRuns.ok}/{r.weekRuns.total} ok (7d)</span>
                  )}
                </span>
              </div>
              {inspectedId === r.id && <RoutineDetails
                key={r.id}
                routine={r}
                runs={history}
                agent={botName(r.botId)}
                onOpen={onOpen}
                onSaved={updated => {
                  setRoutines(items => items.map(item => item.id === updated.id ? updated : item));
                  void reload();
                }}
              />}
              <p className="routine-prompt">{r.prompt}</p>
              {(r.warning || latest?.error) && (
                <p className="routine-warn">{latest?.error ?? r.warning}</p>
              )}
              <div className="routine-actions">
                {running && latest ? (
                  <button type="button" className="ghost small" disabled={disabled} onClick={() => void handleCancel(latest)}>Cancel run</button>
                ) : (
                  <button type="button" className="ghost small" disabled={disabled} onClick={() => void handleRunNow(r)}>Run now</button>
                )}
                <button type="button" className="ghost small" disabled={disabled} onClick={() => void handleToggle(r)}>
                  {r.enabled ? "Pause" : "Enable"}
                </button>
                {threadId && (
                  <button type="button" className="link small" onClick={() => onOpen(threadId)}>Open output</button>
                )}
                <button type="button" className="link small"
                  aria-expanded={inspectedId === r.id}
                  aria-controls={`routine-details-${r.id}`}
                  onClick={() => setInspectedId(id => id === r.id ? null : r.id)}>
                  {inspectedId === r.id ? "Close details" : "Map and history"}
                </button>
                <button type="button" className="link small routine-del" disabled={disabled} onClick={() => void handleDelete(r)}>Delete</button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
