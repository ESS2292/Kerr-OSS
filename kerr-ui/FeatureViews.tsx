// Round six, the pieces: Mission Control, the Dynamic Island, health rings, the live plan board, the context X-ray, the
// blast radius on approvals, the before/after slider, plan-window gauges, project health dots and the day recap.
// The rules behind them are pure, in features.ts.
import { useEffect, useMemo, useRef, useState } from "react";
import { compact, interrupt, latestTodos, openSession, send, useKerr, type Profile, type Row, type Session } from "./client";
import { Empty } from "./EmptyState";
import { blastRadius, contextXray, contextXrayExact, dayRecap, planLanes, type Blast, type ExactSlice } from "./features";
import { fetchContextBreakdown } from "./context-breakdown-client";
import { healthOf, useHealth } from "./health-store";
import { latestStep } from "./liveliness";
import { opsState, runQueueNow, subscribeOps } from "./ops-driver";
import { dismissMission, subscribeMissions, type MissionRecord } from "./missions";
import type { Job } from "./crew-engine";
import { agentHealth, DynamicIsland, HealthRing, PlanGauges, SessionHealth, useOps, useSessionHealth } from "./boot-widgets";
import { useShots } from "./shots";
import { tokens } from "./switch-preview";
import { toast } from "./Toasts";
import { folderName } from "./ux";
import { duration, runTime, testsResult } from "./ux-more";
import { signatureColor } from "./model-signature";
import { WorkerXray } from "./WorkerXray";
import { buildWorkerTree } from "./worker-xray";
import { AgentOffice } from "./AgentOffice";
import { useDialog } from "./use-dialog";
import { useElasticPill } from "./motion";
import { displayName } from "@/lib/display-name";
import { accessLine, hasAccess, loadSessionAccess, outcomeLine, type Access, type AccessKind } from "./access-log";
import { MenuSelect } from "./MenuSelect";

export { agentHealth, DynamicIsland, HealthRing, PlanGauges, SessionHealth, useSessionHealth };

// ---------- 1. Mission Control ----------

/** The start of the agent's last reply, for a finished tile. */
const lastReply = (rows: readonly Row[] | undefined) => {
  const r = rows ? [...rows].reverse().find((x) => x.kind === "agent") : undefined;
  return r?.kind === "agent" ? r.text.replace(/[#*`>|_-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 140) : "";
};

const ORDER: Record<Session["state"], number> = { "needs-you": 0, running: 1, failed: 2, idle: 3 };

type MissionFilter = "all" | "needs" | "log" | "missions" | "crews" | "queue" | "sessions" | "workers" | "office";

const CREW_STATE_LABEL: Record<Job["state"], string> = {
  planning: "Planning",
  "split-approval": "Approve split",
  working: "Building",
  merging: "Merging",
  "final-review": "Final review",
  done: "Done",
  "needs-you": "Needs you",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function MissionControl({
  sessions,
  profiles,
  crewJobs = [],
  onOpen,
  onOpenJob,
  onOpenQueue,
  onOpenUsage,
  initialFilter = "all",
  finished = [],
  onRecap,
  onClose,
}: {
  sessions: Session[];
  profiles: Profile[];
  crewJobs?: Job[];
  onOpen: (threadId: string) => void;
  onOpenJob?: (jobId: string) => void;
  onOpenQueue?: () => void;
  onOpenUsage?: () => void;
  /** The filter it opens on: everything, or only what is waiting on you. */
  initialFilter?: MissionFilter;
  /** Sessions that finished, for the since-this-morning line; and the Day recap it links to. */
  finished?: { threadId: string; ok: boolean; at: number }[];
  onRecap?: () => void;
  onClose: () => void;
}) {
  const liveSig = useKerr((s) => {
    let out = "";
    for (const [k, v] of Object.entries(s.live)) if (v) out += `${k}\u001f`;
    return out;
  });
  const liveSet = useMemo(() => new Set(liveSig ? liveSig.split("\u001f").filter(Boolean) : []), [liveSig]);
  const rows = useKerr((s) => s.rows);
  const usage = useKerr((s) => s.usage);
  const [filter, setFilter] = useState<MissionFilter>(initialFilter);
  const mcTabs = useElasticPill<HTMLDivElement>(filter);
  const [missions, setMissions] = useState<MissionRecord[]>([]);
  const [ops, setOps] = useState(opsState);
  useEffect(() => subscribeMissions(setMissions), []);
  useEffect(() => subscribeOps(setOps), []);

  const dayAgo = Date.now() - 24 * 60 * 60_000;
  const sessionById = useMemo(() => new Map(sessions.map((s) => [s.threadId, s])), [sessions]);
  const profileById = useMemo(() => new Map(profiles.map((p) => [p.id, { ...p, name: displayName(p.name) }])), [profiles]);
  const visibleMissions = useMemo(
    () => missions
      .filter((m) => m.tracks.some((t) => sessionById.has(t.threadId)) || Date.now() - m.createdAt < 24 * 60 * 60_000)
      .slice(0, 8),
    [missions, sessionById],
  );
  const groupedThreads = useMemo(() => {
    const set = new Set<string>();
    for (const m of visibleMissions) for (const t of m.tracks) set.add(t.threadId);
    return set;
  }, [visibleMissions]);
  const activeCrews = useMemo(
    () => crewJobs.filter((j) => j.state !== "cancelled" && (j.state !== "done" || Date.now() - j.createdAt < 24 * 60 * 60_000)).slice(0, 8),
    [crewJobs],
  );
  const waitingQueue = useMemo(
    () => ops.queue.items.filter((i) => i.status === "waiting" || i.status === "running"),
    [ops.queue.items],
  );
  const shown = useMemo(
    () => sessions
      .filter((s) => s.state !== "idle" || s.updatedAt > dayAgo)
      .sort((a, b) => ORDER[a.state] - ORDER[b.state] || b.updatedAt - a.updatedAt)
      .slice(0, 24),
    [sessions, dayAgo],
  );
  const looseShown = useMemo(
    () => (filter === "all" ? shown.filter((s) => !groupedThreads.has(s.threadId)) : filter === "needs" ? sessions.filter((s) => s.state === "needs-you") : shown),
    [filter, shown, groupedThreads, sessions],
  );
  const workerNodes = useMemo(
    () => buildWorkerTree({ sessions, rows, missions, usage }),
    [sessions, rows, missions, usage],
  );

  // Tiles read each session's transcript; load the ones that are working or waiting.
  useEffect(() => {
    const toLoad = [...shown.slice(0, 12).map((s) => s.threadId), ...[...groupedThreads].slice(0, 12)];
    for (const tid of new Set(toLoad)) if (!rows[tid]) void openSession(tid).catch(() => undefined);
  }, [shown.map((s) => s.threadId).join(), [...groupedThreads].join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = useMemo(() => ({
    running: sessions.reduce((n, s) => n + (s.state === "running" ? 1 : 0), 0),
    needs: sessions.reduce((n, s) => n + (s.state === "needs-you" ? 1 : 0), 0),
  }), [sessions]);
  const [, tick] = useState(0);
  useEffect(() => {
    if (counts.running === 0) return;
    const t = window.setInterval(() => { if (!document.hidden) tick((n) => n + 1); }, 5000);
    return () => window.clearInterval(t);
  }, [counts.running]);
  useDialog(onClose);
  // The access log covers the 25 most recent sessions, whatever their age.
  const logSessions = useMemo(() => [...sessions].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 25), [sessions]);
  const showMissions = (filter === "all" || filter === "missions") && visibleMissions.length > 0;
  const crewsShown = filter === "needs" ? activeCrews.filter((j) => j.state === "needs-you" || j.state === "split-approval" || j.state === "final-review") : activeCrews;
  const showCrews = (filter === "all" || filter === "crews" || filter === "needs") && crewsShown.length > 0;
  const showQueue = (filter === "all" || filter === "queue") && waitingQueue.length > 0;
  const showSessions = (filter === "all" || filter === "sessions" || filter === "needs") && looseShown.length > 0;
  const nothingVisible = filter === "log" ? false : filter === "workers" ? workerNodes.length === 0
    : filter === "office" ? profiles.length === 0
      : !showMissions && !showCrews && !showQueue && !showSessions;

  return (
    <div className="mission" role="dialog" aria-modal="true" aria-label="Activity">
      <header className="mission-head">
        <div>
          <p className="eyebrow">Activity</p>
          <h2>{counts.running} working · {counts.needs} waiting on you</h2>
          {onOpenUsage && <button type="button" className="link" onClick={onOpenUsage}>Usage and evidence</button>}
        </div>
        <div ref={mcTabs.containerRef} className="mc-filters elastic-host" role="tablist" aria-label="Activity filter">
          <i ref={mcTabs.pillRef} className="elastic-pill" aria-hidden />
          <button type="button" role="tab" aria-selected={filter === "all"} className={`mc-filter${filter === "all" ? " on" : ""}`} onClick={() => setFilter("all")}>All</button>
          <button type="button" role="tab" aria-selected={filter === "needs"} className={`mc-filter${filter === "needs" ? " on" : ""}`} onClick={() => setFilter("needs")}>
            Needs you{counts.needs ? <b>{counts.needs}</b> : null}
          </button>
          <button type="button" role="tab" aria-selected={filter === "missions"} className={`mc-filter${filter === "missions" ? " on" : ""}`} onClick={() => setFilter("missions")}>
            Missions{visibleMissions.length ? <b>{visibleMissions.length}</b> : null}
          </button>
          <button type="button" role="tab" aria-selected={filter === "crews"} className={`mc-filter${filter === "crews" ? " on" : ""}`} onClick={() => setFilter("crews")}>
            Crews{activeCrews.length ? <b>{activeCrews.length}</b> : null}
          </button>
          <button type="button" role="tab" aria-selected={filter === "queue"} className={`mc-filter${filter === "queue" ? " on" : ""}`} onClick={() => setFilter("queue")}>
            Queue{waitingQueue.length ? <b>{waitingQueue.length}</b> : null}
          </button>
          <button type="button" role="tab" aria-selected={filter === "sessions"} className={`mc-filter${filter === "sessions" ? " on" : ""}`} onClick={() => setFilter("sessions")}>
            Sessions{shown.length ? <b>{shown.length}</b> : null}
          </button>
          <button type="button" role="tab" aria-selected={filter === "workers"} className={`mc-filter${filter === "workers" ? " on" : ""}`} onClick={() => setFilter("workers")}>
            Workers{workerNodes.length ? <b>{workerNodes.length}</b> : null}
          </button>
          <button type="button" role="tab" aria-selected={filter === "office"} className={`mc-filter${filter === "office" ? " on" : ""}`} onClick={() => setFilter("office")}>
            Office
          </button>
          <button type="button" role="tab" aria-selected={filter === "log"} className={`mc-filter${filter === "log" ? " on" : ""}`} onClick={() => setFilter("log")} title="What each agent did with its access: files edited, commands run, pages read">
            Access log
          </button>
        </div>
        <button className="ghost" onClick={onClose}>Close <kbd>Esc</kbd></button>
      </header>
      {(() => {
        // Today in one line: what finished, what failed, what waits on you, and the Day recap behind it.
        const morning = new Date(); morning.setHours(0, 0, 0, 0);
        const today = finished.filter((f) => f.at >= morning.getTime());
        const ok = today.filter((f) => f.ok).length;
        const failed = today.length - ok;
        return (
          <p className="mc-today">
            <span>Today:</span>
            <button type="button" className="link" onClick={() => setFilter("sessions")}>{ok} finished</button>
            <button type="button" className={`link${failed ? " bad" : ""}`} onClick={() => setFilter("sessions")}>{failed} failed</button>
            <button type="button" className={`link${counts.needs ? " warn" : ""}`} onClick={() => setFilter("needs")}>{counts.needs} waiting on you</button>
            {onRecap && <button type="button" className="ghost small mc-recap" onClick={onRecap}>Day recap</button>}
          </p>
        );
      })()}

      {nothingVisible ? (
        filter === "needs"
          ? <Empty title="Nothing needs you">Questions, approvals and crews waiting on you show here.</Empty>
          : <Empty title="Nothing in flight">Missions, coding crews, queued prompts, and active sessions show here together.</Empty>
      ) : (
        <div key={filter} className="mc-body choreo-reveal">
          {filter === "workers" && (
            <section className="mc-section" aria-label="Worker X-ray">
              <WorkerXray
                nodes={workerNodes}
                onOpen={(threadId) => { onOpen(threadId); onClose(); }}
                onStop={(threadId) => {
                  const session = sessions.find((item) => item.threadId === threadId);
                  if (session) void interrupt(session.profileId, threadId);
                }}
                onSteer={(threadId, text) => {
                  const session = sessions.find((item) => item.threadId === threadId);
                  if (session) return send(session.profileId, threadId, text);
                }}
              />
            </section>
          )}
          {filter === "log" && <AccessLog sessions={logSessions} profileById={profileById} onOpen={(threadId) => { onOpen(threadId); onClose(); }} />}
          {filter === "office" && (
            <section className="mc-section" aria-label="Agent Office">
              <AgentOffice profiles={profiles} sessions={sessions} onOpen={(threadId) => { onOpen(threadId); onClose(); }} />
            </section>
          )}
          {showMissions && (
            <section className="mc-section" aria-label="Grouped missions">
              {visibleMissions.map((m) => {
                const trackStates = m.tracks.map((t) => sessionById.get(t.threadId)?.state ?? "idle");
                const runN = trackStates.filter((st) => st === "running").length;
                const needN = trackStates.filter((st) => st === "needs-you").length;
                const doneN = trackStates.filter((st) => st === "idle").length;
                const statusTone = needN ? "needs-you" : runN ? "running" : "idle";
                return (
                  <div key={m.id} className={`mc-mission-card ${statusTone}`}>
                    <header className="mc-mission-head">
                      <span className="mc-mission-title">
                        <i className={`state ${statusTone}`} aria-hidden />
                        <strong>Mission · {m.title}</strong>
                        <small>{m.tracks.length} tracks · {runN ? `${runN} running` : `${doneN} done`}{needN ? ` · ${needN} needs you` : ""}</small>
                      </span>
                      <span className="mc-mission-right">
                        <span className={`mc-pill ${statusTone}`}>{needN ? "Needs you" : runN ? "Active" : "Complete"}</span>
                        <button type="button" className="link small" title="Dismiss mission group (keeps threads)" onClick={() => dismissMission(m.id)}>×</button>
                      </span>
                    </header>
                    <div className="mc-tracks">
                      {m.tracks.map((t) => {
                        const s = sessionById.get(t.threadId);
                        const st = s?.state ?? "idle";
                        const r = rows[t.threadId];
                        const todos = r ? latestTodos(r) : null;
                        const done = todos?.filter((x) => x.status === "completed").length ?? 0;
                        const pct = todos?.length ? Math.round((done / todos.length) * 100) : st === "idle" ? 100 : 35;
                        const agent = profileById.get(t.profileId)?.name ?? "Agent";
                        const stepText = st === "needs-you" ? "Waiting for your answer" : st === "running" && s ? latestStep(s, r, liveSet.has(t.threadId)) || "Working" : lastReply(r) || "Finished";
                        return (
                          <button key={t.threadId} type="button" className={`mc-track-row ${st}`} onClick={() => { onOpen(t.threadId); onClose(); }}>
                            <i className={`state ${st}`} aria-hidden />
                            <span className="mc-track-name">{t.title}</span>
                            <span className="mc-track-agent">{agent}</span>
                            <span className="mc-track-step">{stepText}</span>
                            <span className="mc-track-bar" aria-hidden><i style={{ width: `${pct}%` }} /></span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </section>
          )}

          {showCrews && (
            <section className="mc-section" aria-label="Coding crews">
              {crewsShown.map((job) => {
                const approved = job.parts.filter((p) => p.state === "approved").length;
                const total = job.parts.length;
                const tone = job.state === "needs-you" || job.state === "split-approval" || job.state === "final-review"
                  ? "needs-you" : job.state === "done" ? "idle" : job.state === "failed" ? "failed" : "running";
                return (
                  <button key={job.id} type="button" className={`mc-crew-card ${tone}`} onClick={() => onOpenJob?.(job.id)}>
                    <span className="mc-crew-left">
                      <i className={`state ${tone}`} aria-hidden />
                      <strong>Crew · {job.title}</strong>
                      <small>{folderName(job.repo)}{total ? ` · ${approved}/${total} parts approved` : ""}</small>
                    </span>
                    <span className={`mc-pill ${tone}`}>{CREW_STATE_LABEL[job.state]}{total ? ` · ${approved}/${total}` : ""}</span>
                  </button>
                );
              })}
            </section>
          )}

          {showQueue && (
            <section className="mc-section" aria-label="Work queue">
              <div className="mc-queue-strip">
                <div className="mc-queue-info">
                  <strong>{waitingQueue.length} {waitingQueue.length === 1 ? "item" : "items"} in Work Queue</strong>
                  <small>{waitingQueue[0]?.title ?? ""}{waitingQueue.length > 1 ? ` (+${waitingQueue.length - 1} more)` : ""}</small>
                </div>
                <div className="mc-queue-actions">
                  {waitingQueue.some((i) => i.status === "waiting") && (
                    <button type="button" className="ghost small" onClick={() => void runQueueNow()}>Run next →</button>
                  )}
                  {onOpenQueue && (
                    <button type="button" className="ghost small" onClick={onOpenQueue}>Open Queue</button>
                  )}
                </div>
              </div>
            </section>
          )}

          {showSessions && (
            <div className="mission-grid">
              {looseShown.map((s) => {
                const r = rows[s.threadId];
                const todos = r ? latestTodos(r) : null;
                const done = todos?.filter((t) => t.status === "completed").length ?? 0;
                const timing = s.state === "running" && r ? runTime(r, todos) : null;
                const tests = r ? testsResult(r) : "not-run";
                const color = signatureColor(s.model?.model ?? profileById.get(s.profileId)?.model ?? "", 60);
                return (
                  <button key={s.threadId} className={`mission-tile ${s.state}`} style={{ "--sig": color } as React.CSSProperties} onClick={() => { onOpen(s.threadId); onClose(); }}>
                    <span className="mt-top">
                      <i className={`state ${s.state}`} aria-hidden />
                      <strong>{s.title || "Session"}</strong>
                      <SessionHealth threadId={s.threadId} size={24} />
                    </span>
                    <span className="mt-sub">{profileById.get(s.profileId)?.name ?? "Agent"}{s.cwd ? ` · ${folderName(s.cwd)}` : ""}</span>
                    <span className="mt-step">{s.state === "needs-you" ? "Waiting for your answer" : s.state === "running" ? latestStep(s, r, liveSet.has(s.threadId)) || "Working" : s.state === "failed" ? "Stopped with an error" : lastReply(r) || "Finished"}</span>
                    {todos && <span className="mt-progress" aria-label={`${done} of ${todos.length} steps done`}><i style={{ width: `${(done / todos.length) * 100}%` }} /></span>}
                    <span className="mt-foot">
                      {timing ? <span>{timing.elapsed}{timing.left ? ` · ${timing.left}` : ""}</span> : <span>{duration(Date.now() - s.updatedAt)} ago</span>}
                      {tests !== "not-run" && <span className={`mt-tests ${tests}`}>tests {tests}</span>}
                    </span>
                    {s.state === "running" && <span className="mt-pulse" aria-hidden />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// DynamicIsland moved to boot-widgets.tsx (re-exported above) so App.tsx doesn't pull MissionControl into boot.

// ---------- 6. live plan board ----------

export function PlanBoard({ rows }: { rows: readonly Row[] }) {
  const todos = latestTodos(rows as Row[]);
  const [open, setOpen] = useState(() => { try { return localStorage.getItem("kerr.planBoard") !== "closed"; } catch { return true; } });
  if (!todos || todos.length < 2) return null;
  const lanes = planLanes(todos);
  const toggle = () => { setOpen(!open); try { localStorage.setItem("kerr.planBoard", open ? "closed" : "open"); } catch { /* this run */ } };
  return (
    <section className={`plan-board${open ? "" : " closed"}`} aria-label="The agent's plan">
      <button className="plan-board-head" onClick={toggle} aria-expanded={open}>
        <span>Plan</span>
        <span className="plan-meter"><i style={{ width: `${(lanes.done.length / todos.length) * 100}%` }} /></span>
        <b>{lanes.done.length}/{todos.length}</b>
      </button>
      {open && (
        <div className="plan-lanes">
          {(["todo", "doing", "done"] as const).map((lane) => (
            <div key={lane} className={`plan-lane ${lane}`}>
              <h4>{lane === "todo" ? "To do" : lane === "doing" ? "Doing" : "Done"} <span>{lanes[lane].length}</span></h4>
              {lanes[lane].map((t, i) => <div key={`${lane}-${i}`} className="plan-card">{t.content}</div>)}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ---------- 3. context X-ray ----------

export function ContextXray({ session, onHandoff }: { session: Session; onHandoff?: () => void }) {
  const rows = useKerr((s) => s.rows[session.threadId]);
  const [open, setOpen] = useState(false);
  const [exact, setExact] = useState<ExactSlice[] | null>(null);
  const [exactLoading, setExactLoading] = useState(false);
  useDialog(() => setOpen(false), open);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setExact(null);
    setExactLoading(true);
    void fetchContextBreakdown(session.profileId, session.threadId).then((breakdown) => {
      if (!live) return;
      setExact(contextXrayExact(breakdown));
      setExactLoading(false);
    });
    return () => { live = false; };
  }, [open, session.profileId, session.threadId]);
  const estimated = useMemo(() => contextXray(rows ?? [], session.contextTokens), [rows, session.contextTokens]);
  const slices = exact ?? estimated;
  const total = slices.reduce((a, s) => a + s.tokens, 0);
  return (
    <span className="xray" ref={box}>
      <button className={`link xray-btn${open ? " on" : ""}`} onClick={() => setOpen(!open)} title="What fills the context">X-ray</button>
      {open && (
        <div className="xray-pop" role="dialog" aria-label="Context X-ray">
          <p className="xray-title">Context <b>{tokens(total)}</b>{session.contextWindow ? <span> of {tokens(session.contextWindow)}</span> : null}</p>
          <div className="xray-bar">{slices.map((s) => <i key={s.id} className={`xs-${s.id}`} style={{ width: `${s.share * 100}%` }} title={`${s.label}: ${tokens(s.tokens)}`} />)}</div>
          <ul className="xray-legend">
            {slices.map((s) => <li key={s.id}><i className={`xs-${s.id}`} />{s.label}<b>{tokens(s.tokens)}</b><span>{Math.round(s.share * 100)}%</span></li>)}
          </ul>
          <p className="quiet small-text">
            {exact ? "Reported by the engine."
              : exactLoading ? "Reading the engine's categories…"
                : "Estimated from the transcript; the engine reports only the total."}
          </p>
          <div className="row-actions">
            <button className="primary small" onClick={() => { setOpen(false); void compact(session.profileId, session.threadId).then(() => toast("Compacting: the agent summarises the conversation to free context."), (e: Error) => toast(e.message, { tone: "error" })); }}>Compact now</button>
            {onHandoff && <button className="ghost small" onClick={() => { setOpen(false); onHandoff(); }}>Fresh session</button>}
          </div>
        </div>
      )}
    </span>
  );
}

// ---------- 4. blast radius ----------

export function BlastView({ tool, summary, cwd }: { tool: string; summary: string; cwd: string | null }) {
  const b: Blast = useMemo(() => blastRadius(tool, summary, cwd), [tool, summary, cwd]);
  const rings = [b.files.length, b.commands.length, b.hosts.length];
  return (
    <div className={`blast ${b.risk}`}>
      <svg className="blast-radar" viewBox="0 0 64 64" aria-hidden>
        {[28, 20, 12].map((r, i) => <circle key={r} cx="32" cy="32" r={r} className={`br-ring${rings[2 - i]! > 0 ? " hit" : ""}`} />)}
        <circle cx="32" cy="32" r="4" className="br-core" />
      </svg>
      <div className="blast-body">
        <strong>{b.risk === "high" ? "High risk" : b.risk === "medium" ? "Reaches outside the editor" : "Low risk"}</strong>
        {b.flags.map((f) => <span key={f} className="blast-flag">{f}</span>)}
        <div className="blast-chips">
          {b.files.map((f) => <span key={f} className="chip mono">{f}</span>)}
          {b.commands.map((c) => <span key={c} className="chip mono cmd">{c}</span>)}
          {b.hosts.map((h) => <span key={h} className="chip host">{h}</span>)}
        </div>
      </div>
    </div>
  );
}

export const riskyBlast = (tool: string, summary: string, cwd: string | null) => blastRadius(tool, summary, cwd).risk === "high";

// ---------- 5. before/after slider ----------

export function BeforeAfter({ threadId }: { threadId: string }) {
  const shots = useShots(threadId);
  const [at, setAt] = useState(50);
  if (!shots?.before || !shots.after) return null;
  return (
    <figure className="before-after">
      <figcaption>Preview before and after this turn <span className="quiet">drag to compare</span></figcaption>
      <div className="ba-stage">
        <img src={shots.after} alt="The preview after this turn" />
        <div className="ba-before" style={{ clipPath: `inset(0 ${100 - at}% 0 0)` }}><img src={shots.before} alt="The preview before this turn" /></div>
        <i className="ba-line" style={{ left: `${at}%` }} aria-hidden />
        <span className="ba-tag left">Before</span><span className="ba-tag right">After</span>
        <input type="range" min={0} max={100} value={at} onChange={(e) => setAt(Number(e.target.value))} aria-label="Compare before and after" />
      </div>
    </figure>
  );
}

// PlanGauges moved to boot-widgets.tsx (re-exported above) so App.tsx doesn't pull FeatureViews into boot.

// ---------- 17. project health dots ----------

const ciCache = new Map<string, { at: number; state: string }>();

export function HealthDots({ cwd }: { cwd: string }) {
  useHealth();
  const marks = healthOf(cwd).slice(-8);
  const [ci, setCi] = useState<string | null>(() => ciCache.get(cwd)?.state ?? null);
  useEffect(() => {
    const hit = ciCache.get(cwd);
    if (hit && Date.now() - hit.at < 5 * 60_000) return;
    let live = true;
    fetch(`/api/kerr/ops/ci?cwd=${encodeURIComponent(cwd)}`).then((r) => r.json()).then((b: { ci?: { state?: string } }) => {
      const state = b.ci?.state ?? "none";
      ciCache.set(cwd, { at: Date.now(), state });
      if (live) setCi(state);
    }, () => undefined);
    return () => { live = false; };
  }, [cwd]);
  if (!marks.length && (!ci || ci === "none")) return null;
  const passed = marks.filter((m) => m.ok).length;
  return (
    <span className="health-dots" title={`${marks.length ? `Checks: ${passed} of the last ${marks.length} passed` : "No checks run yet"}${ci && ci !== "none" ? ` · CI ${ci}` : ""}`}>
      {marks.map((m, i) => <i key={i} className={m.ok ? "ok" : "bad"} />)}
      {ci && ci !== "none" && <b className={`ci ${ci}`}>CI</b>}
    </span>
  );
}

// ---------- 12. day recap ----------

export function DayRecap({ sessions, finished, samples, onClose }: { sessions: Session[]; finished: { threadId: string; ok: boolean; at: number }[]; samples: { t: number; run: Record<string, number> }[]; onClose: () => void }) {
  useDialog(onClose);
  const ops = useOps();
  const since = useMemo(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }, []);
  const [git, setGit] = useState<{ commits: number; added: number; removed: number }[]>([]);
  const folders = useMemo(() => [...new Set(sessions.filter((s) => s.cwd && s.updatedAt >= since).map((s) => s.cwd!))].slice(0, 12), [sessions, since]);
  useEffect(() => {
    let live = true;
    void Promise.all(folders.map((cwd) => fetch(`/api/kerr/insight/day?cwd=${encodeURIComponent(cwd)}&since=midnight`).then((r) => (r.ok ? r.json() : null)).catch(() => null)))
      .then((list) => { if (live) setGit(list.filter(Boolean) as { commits: number; added: number; removed: number }[]); });
    return () => { live = false; };
  }, [folders]);
  // Worktrees of one repo share history: count each repo's commits once by keeping the largest reading per repo.
  const recap = dayRecap({
    finished, since,
    samples: samples.map((s) => ({ at: s.t, running: Object.values(s.run).reduce((a, b) => a + b, 0) })),
    verified: Object.values(ops.verified).filter((v) => !v.running).map((v) => ({ ok: v.ok, at: v.at })),
    git: git.length ? [git.reduce((a, b) => (b.commits > a.commits ? b : a))] : [],
  });
  const tiles: [string, string][] = [
    [String(recap.finished), "sessions finished"], [String(recap.failed), "stopped with errors"], [`${recap.hours}h`, "agents at work"],
    [String(recap.checksPassed), "check runs passed"], [String(recap.commits), "commits"], [`+${recap.added} / -${recap.removed}`, "lines changed"],
  ];
  const day = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  const save = () => {
    const c = document.createElement("canvas");
    c.width = 1200; c.height = 675;
    const g = c.getContext("2d");
    if (!g) return;
    const style = getComputedStyle(document.documentElement);
    const accent = style.getPropertyValue("--ice").trim() || "#ff5c68";
    const ink = style.getPropertyValue("--ink").trim() || "#f5f1ee";
    const dim = style.getPropertyValue("--dim").trim() || "#a39a94";
    const bg = g.createRadialGradient(600, 0, 60, 600, 200, 900);
    bg.addColorStop(0, style.getPropertyValue("--tint-4").trim() || "#2b2729");
    bg.addColorStop(1, style.getPropertyValue("--l0").trim() || "#050505");
    g.fillStyle = bg; g.fillRect(0, 0, 1200, 675);
    g.fillStyle = accent; g.font = "600 18px Segoe UI, sans-serif"; g.fillText("KERR  ·  DAY RECAP", 72, 92);
    g.fillStyle = ink; g.font = "600 44px Segoe UI, sans-serif"; g.fillText(day, 72, 150);
    tiles.forEach(([v, l], i) => {
      const x = 72 + (i % 3) * 360; const y = 250 + Math.floor(i / 3) * 190;
      g.fillStyle = ink; g.font = "600 64px Segoe UI, sans-serif"; g.fillText(v, x, y);
      g.fillStyle = dim; g.font = "400 22px Segoe UI, sans-serif"; g.fillText(l, x, y + 40);
    });
    g.fillStyle = accent; g.fillRect(72, 620, 120, 3);
    const a = document.createElement("a");
    a.href = c.toDataURL("image/png");
    a.download = `Kerr recap ${new Date().toISOString().slice(0, 10)}.png`;
    a.click();
  };
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="sheet recap" role="dialog" aria-modal="true" aria-label="Day recap" onMouseDown={(e) => e.stopPropagation()}>
        <p className="eyebrow">Day recap</p>
        <h2>{day}</h2>
        <div className="recap-grid">
          {tiles.map(([v, l], i) => <div key={l} className="recap-tile" style={{ animationDelay: `${i * 70}ms` }}><b>{v}</b><span>{l}</span></div>)}
        </div>
        <div className="row-actions">
          <button className="primary" onClick={save}>Save as image</button>
          <button className="ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

/** Activity's access log: one plain line per session on what the agent did with its access, filterable. */
function AccessLog({ sessions, profileById, onOpen }: { sessions: Session[]; profileById: Map<string, Profile>; onOpen: (threadId: string) => void }) {
  const [kind, setKind] = useState<AccessKind | null>(null);
  const [agent, setAgent] = useState("all");
  // Each session's tool calls come from its event log on the server; a reopened transcript keeps only messages.
  const [access, setAccess] = useState<Record<string, Access>>({});
  const [loading, setLoading] = useState(true);
  const ids = sessions.map((s) => s.threadId).join();
  useEffect(() => {
    let live = true;
    setLoading(true);
    void Promise.all(sessions.map((s) => loadSessionAccess(s.threadId).then((a) => [s.threadId, a] as const, () => null)))
      .then((pairs) => { if (!live) return; setAccess(Object.fromEntries(pairs.filter((p): p is readonly [string, Access] => p !== null))); setLoading(false); });
    return () => { live = false; };
  }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps
  const agents = [...new Set(sessions.map((s) => s.profileId))];
  const items = sessions
    .flatMap((s) => (access[s.threadId] ? [{ s, a: access[s.threadId]! }] : []))
    .filter(({ s, a }) => hasAccess(a, kind) && (agent === "all" || s.profileId === agent));
  const kinds: [AccessKind | null, string][] = [[null, "Everything"], ["edit", "Edits"], ["command", "Commands"], ["web", "Web"], ["computer", "Computer"]];
  return (
    <section className="mc-section access-log" aria-label="Access log">
      <div className="access-filters">
        {kinds.map(([k, label]) => (
          <button key={label} type="button" aria-pressed={kind === k} className={`mc-filter${kind === k ? " on" : ""}`} onClick={() => setKind(k)}>{label}</button>
        ))}
        <MenuSelect label="Agent" value={agent} onChange={setAgent}
          options={[{ value: "all", label: "All agents" }, ...agents.map((id) => ({ value: id, label: profileById.get(id)?.name ?? "Agent" }))]} />
      </div>
      {items.length === 0 ? (
        <p className="quiet">{loading ? "Reading your recent sessions" : "No matching activity in your recent sessions."}</p>
      ) : (
        <ul className="access-list">
          {items.map(({ s, a }) => (
            <li key={s.threadId}>
              <button type="button" className="access-row" onClick={() => onOpen(s.threadId)}>
                <strong>{accessLine(profileById.get(s.profileId)?.name ?? "Agent", s.cwd ? folderName(s.cwd) : null, a, kind)}</strong>
                <small>{s.title}{outcomeLine(a, kind) ? ` \u00b7 ${outcomeLine(a, kind)}` : ""}</small>
              </button>
              {(!kind || kind === "edit" && a.edited.length > 0 || kind === "command" && a.commands.length > 0 || kind === "web" && a.web.length > 0 || kind === "computer" && a.computer > 0) && <details>
                <summary>Details</summary>
                {(!kind || kind === "edit") && a.edited.length > 0 && <p><b>Files</b> {a.edited.map((f) => <code key={f}>{f}</code>)}</p>}
                {(!kind || kind === "command") && a.commands.length > 0 && <p><b>Commands</b> {a.commands.slice(0, 12).map((c, i) => <code key={i}>{c}</code>)}</p>}
                {(!kind || kind === "web") && a.web.length > 0 && <p><b>Web</b> {a.web.slice(0, 8).map((w, i) => <code key={i}>{w}</code>)}</p>}
                {(!kind || kind === "computer") && a.computer > 0 && <p><b>Computer</b> {a.computer} {a.computer === 1 ? "attempt" : "attempts"} in your apps</p>}
              </details>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
