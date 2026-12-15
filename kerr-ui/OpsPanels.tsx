// Round five, the panels: the context meter and session tools in a Code session, the Work panel (queue, GitHub, Kerr
// Bench, your commands, budget and automation), and the Chief of Staff's morning briefing on the Brain.
import { useEffect, useState } from "react";
import { latestTodos, rowsOf, type Profile, type Row, type Session } from "./client";
import {
  benchScores, browserCheckPrompt, contextLevel, crewModelScores, inboxCounts, issuePrompt, nextReview, nextStartTime, partitionQueue, validCommandName,
  type Command, type QueueItem,
} from "./ops";
import {
  benchTaskFrom, mergeSession, pauseQueue, runChecks, runQueueNow, saveBench, saveBudget, saveCommands, saveQueue, saveSettings,
  startBench, startIssue, startSteps, stopBench, stopSteps, type OpsSettings, type OpsState,
} from "./ops-driver";
import { BriefingCard, PHONE_SETTINGS_EVENT, useOps } from "./boot-widgets";
import { toast } from "./Toasts";
import { useDialog } from "./use-dialog";
import { LookTab } from "./LookTab";
import { DuelTab } from "./Duel";
import { MemoryTab } from "./MemoryTab";
import { RoutinesTab } from "./RoutinesTab";
import { companionBridge } from "@/lib/companion-bridge";
import type { CompanionState } from "@/lib/companion-types";
import { subscribeJobs } from "./crew-driver";
import type { Job } from "./crew-engine";
import {
  GoalContractsPanelConnected,
  LiveDesktopsPanelConnected,
  PacksPanelConnected,
  SignalRadarPanelConnected,
} from "./adoption-panels";
import { ArtifactsPanel } from "./ArtifactsPanel";
import { SpecPlanPanel } from "./SpecPlanPanel";
import { ResearchCampaignPanel } from "./ResearchCampaignPanel";
import { ImprovementRunPanel } from "./ImprovementRunPanel";
import { ChartersPanel, OpsIntakePanel, RegressionsPanel, ToolBundlesPanel } from "./RoadmapPanels";
import { CredentialPoolPanel } from "./CredentialPoolPanel";
import { usePilotFlags } from "./use-pilot-flags";
import {
  CaptureSharePanel,
  DebugComparatorPanel,
  DelegationInboxPanel,
  QuietWorkspacePanel,
  SelectiveReviewPanel,
} from "./PilotWorkflowPanels";
import type { KerrSettingsPage } from "./app-settings-pages";
import type { InboxItem } from "./UxPanels";

export { BriefingCard, PHONE_SETTINGS_EVENT, useOps };

const isWorktree = (cwd: string | null) => Boolean(cwd && /[\\/](\.kerr-worktrees|worktrees)[\\/]/i.test(cwd));
const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

// ---------- in a session ----------

export function ContextMeter({ session }: { session: Session }) {
  const level = contextLevel(session);
  if (!level) return null;
  const pct = Math.min(100, Math.round(level.ratio * 100));
  const arc = ((pct / 100) * 44).toFixed(1);
  return (
    <span className={`context-meter ${level.tone}`} title={`Context: ${tokens(level.used)} of ${tokens(level.window)} tokens. Kerr compacts it on its own when it is nearly full.`}>
      <svg className="ctx-ring" width="14" height="14" viewBox="0 0 20 20" aria-hidden>
        <circle className="ctx-track" cx="10" cy="10" r="7" />
        <circle className="ctx-fill" cx="10" cy="10" r="7" strokeDasharray={`${arc} 44`} />
      </svg>
      <span className="track"><i style={{ width: `${pct}%` }} /></span>
      <b>{pct}%</b>
      <small className="ctx-used">{tokens(level.used)}</small>
    </span>
  );
}

/** The verified result of the project's checks after the last turn, for the review card. */
export function verifiedTests(threadId: string, ops: OpsState): "passed" | "failed" | "not-run" | null {
  const v = ops.verified[threadId];
  if (!v || v.running) return null;
  return v.runs.length ? (v.ok ? "passed" : "failed") : null;
}

export function SessionTools({ session, devUrl, onSend }: { session: Session; devUrl: string | null; onSend: (text: string) => void }) {
  const ops = useOps();
  const rows: readonly Row[] = rowsOf(session.threadId) ?? [];
  const todos = latestTodos(rows);
  const v = ops.verified[session.threadId];
  const stepping = ops.stepping[session.threadId];
  const ci = ops.ci[session.threadId];
  const merging = ops.merging[session.threadId];
  return (
    <div className="session-tools" role="group" aria-label="Session tools">
      {session.cwd && (
        <button className={`ghost small check-chip${v ? (v.running ? " running" : v.ok ? " ok" : " bad") : ""}`} title={v?.runs.length ? v.runs.map((r) => `${r.ok ? "✓" : "✗"} ${r.label}: ${r.command}`).join("\n") : "Run this project's own checks now"}
          onClick={() => void runChecks(session.threadId).then((r) => { if (!r) toast("Kerr found no checks to run in this project (no test, lint or type check scripts)."); })}>
          {v?.running ? "Checking" : v ? (v.ok ? "Checks pass" : "Checks fail") : "Run checks"}
        </button>
      )}
      {todos?.length ? (stepping
        ? <button className="ghost small on" onClick={() => stopSteps(session.threadId)} title="Stop after the current step">Stop the steps</button>
        : <button className="ghost small" onClick={() => startSteps(session.threadId)} title="Run the plan one step at a time; each step gets its own checkpoint">Step by step</button>) : null}
      {devUrl && <button className="ghost small" onClick={() => onSend(browserCheckPrompt(devUrl))} title={`Have the agent open ${devUrl} in its browser, look, and fix what it sees`}>Check in browser</button>}
      {isWorktree(session.cwd) && <button className="ghost small" disabled={Boolean(merging)} onClick={() => void mergeSession(session.threadId)} title="Merge this session's branch into the project's main branch; conflicts go to the agent">{merging ? "Merging" : "Merge into main"}</button>}
      {ci && <span className={`ci-chip ${ci.state}`} title={ci.note ?? ""}>{ci.pr ? <a href={ci.pr.url} target="_blank" rel="noreferrer">PR #{ci.pr.number}</a> : "PR"} · {ci.state === "pending" ? "checks running" : ci.state === "passing" ? "checks pass" : ci.state === "failing" ? `fixing (${ci.rounds})` : ci.state === "pushing" ? "pushing" : "stopped"}</span>}
      {session.cwd && rows.some((r) => r.kind === "user") && (
        <button className="ghost small" title="Save this task to Kerr Bench to rerun it on any model later" onClick={() => {
          const first = rows.find((r): r is Extract<Row, { text: string }> => r.kind === "user");
          if (first) benchTaskFrom(session, first.text, "");
        }}>Save to Bench</button>
      )}
    </div>
  );
}

// Morning briefing moved to boot-widgets.tsx (re-exported above) so App.tsx doesn't pull WorkPanel into boot.

/** Reviewers rate every crew part 1 to 10: the average per writing model, across every crew job so far. */
function CrewScores() {
  const [jobs, setJobs] = useState<Job[]>([]);
  useEffect(() => subscribeJobs(setJobs), []);
  const rows = crewModelScores(jobs);
  if (!rows.length) return null;
  return (
    <>
      <h3>Crew reviews <span className="quiet">average reviewer rating per writing model</span></h3>
      <table className="bench-table"><thead><tr><th>Model</th><th>Rating</th><th>Parts</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.model}><td>{r.model}</td><td>{r.average.toFixed(1)}/10</td><td>{r.parts}</td></tr>)}</tbody></table>
    </>
  );
}

// ---------- the Work panel ----------

type WorkTab = "queue" | "goals" | "charters" | "ops" | "bundles" | "regressions" | "routines" | "github" | "bench" | "duel" | "commands" | "memory" | "rules" | "desktops" | "packs" | "radar" | "look" | "artifacts" | "spec" | "research" | "improve" | "pools" | "capture" | "debug" | "selective" | "delegation" | "quiet";
const TAB_GROUPS: readonly { group: string; items: readonly { id: WorkTab; label: string }[] }[] = [
  {
    group: "Operations",
    items: [
      { id: "queue", label: "Queue" },
      { id: "goals", label: "Goals" },
      { id: "charters", label: "Charters" },
      { id: "ops", label: "Ops queue" },
      { id: "routines", label: "Routines" },
    ],
  },
  {
    group: "Workflows",
    items: [
      { id: "capture", label: "Capture & Share" },
      { id: "debug", label: "Debug" },
      { id: "selective", label: "Selective review" },
      { id: "delegation", label: "Delegation" },
      { id: "quiet", label: "Quiet & Layout" },
    ],
  },
  {
    group: "Quality & tools",
    items: [
      { id: "bundles", label: "Tool bundles" },
      { id: "regressions", label: "Regressions" },
      { id: "artifacts", label: "Artifacts" },
      { id: "spec", label: "Spec runner" },
      { id: "improve", label: "Improve" },
    ],
  },
  {
    group: "Workspace",
    items: [
      { id: "research", label: "Research" },
      { id: "github", label: "GitHub" },
      { id: "bench", label: "Kerr Bench" },
      { id: "duel", label: "Duel" },
      { id: "commands", label: "Commands" },
      { id: "memory", label: "Memory" },
    ],
  },
  {
    group: "System",
    items: [
      { id: "pools", label: "Key pools" },
      { id: "rules", label: "Budget & auto" },
      { id: "desktops", label: "Desktops" },
      { id: "packs", label: "Packs" },
      { id: "radar", label: "Radar" },
      { id: "look", label: "Look" },
    ],
  },
];

export function WorkPanel({ profiles, defaultCwd, onClose, onOpen, onOpenSettings, initialTab = "queue", initialRecordId, onUseArtifact, reviewItems = [] }: {
  profiles: Profile[]; defaultCwd: string | null; onClose: () => void; onOpen: (threadId: string, messageId?: string) => void;
  onOpenSettings?: (page: KerrSettingsPage, anchor?: string) => void; initialTab?: WorkTab; initialRecordId?: string;
  onUseArtifact?: (source: { id: string; title: string; detail: string }) => void;
  reviewItems?: readonly InboxItem[];
}) {
  const [tab, setTab] = useState<WorkTab>(initialTab);
  const { flags: pilotFlags } = usePilotFlags();
  const pilotTabVisible = (id: WorkTab): boolean => {
    if (id === initialTab) return true;
    if (id === "capture") return pilotFlags.windowsCapture === true;
    if (id === "debug") return pilotFlags.debugFixtures === true;
    if (id === "selective") return pilotFlags.selectiveReviewUndo === true;
    if (id === "delegation") return pilotFlags.specialistDelegation === true;
    if (id === "quiet") return Boolean(pilotFlags.quietRoutines || pilotFlags.fieldGuideRefresh || pilotFlags.workspaceLayouts || pilotFlags.desktopControlGuard);
    return true;
  };
  const ops = useOps();
  const counts = inboxCounts(ops.queue.items);
  const queuedCount = counts.ready + counts.active + counts.failed;
  useDialog(onClose);
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="palette sheet work-panel work-panel-hub" role="dialog" aria-modal="true" aria-label="Work" onMouseDown={(e) => e.stopPropagation()}>
        <header className="work-head">
          <div className="work-head-title">
            <span className="eyebrow">Work hub</span>
            <h2>Work</h2>
          </div>
          <button className="toast-x" aria-label="Close" onClick={onClose}>×</button>
        </header>
        <div className="work-shell">
          <nav className="work-rail" role="tablist" aria-label="Work sections">
            {TAB_GROUPS.map((section) => {
              const items = section.items.filter((t) => pilotTabVisible(t.id));
              if (!items.length) return null;
              return (
              <div key={section.group} className="work-rail-group">
                <span className="work-rail-label">{section.group}</span>
                {items.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={tab === t.id}
                    className={`work-rail-item${tab === t.id ? " on" : ""}`}
                    onClick={() => setTab(t.id)}
                  >
                    <span>{t.label}</span>
                    {t.id === "queue" && queuedCount > 0 && <b className="work-tab-badge">{queuedCount}</b>}
                  </button>
                ))}
              </div>
              );
            })}
          </nav>
          <div key={tab} className="work-body roadmap-reveal">
            {tab === "queue" && <QueueTab profiles={profiles} defaultCwd={defaultCwd} onOpen={onOpen} />}
            {tab === "goals" && <GoalContractsPanelConnected profiles={profiles} defaultCwd={defaultCwd} onOpen={onOpen} initialGoalId={initialTab === "goals" ? initialRecordId : undefined} />}
            {tab === "charters" && <ChartersPanel profiles={profiles} initialDepartment={initialTab === "charters" ? initialRecordId : undefined} />}
            {tab === "ops" && <OpsIntakePanel initialRequestId={initialTab === "ops" ? initialRecordId : undefined} />}
            {tab === "bundles" && <ToolBundlesPanel />}
            {tab === "regressions" && <RegressionsPanel initialRegressionId={initialTab === "regressions" ? initialRecordId : undefined} onOpen={onOpen} />}
            {tab === "artifacts" && <ReviewQueue items={reviewItems} profiles={profiles} onOpen={onOpen}
              initialArtifactId={initialTab === "artifacts" ? initialRecordId : undefined} onUseArtifact={onUseArtifact} />}
            {tab === "spec" && <SpecPlanPanel defaultCwd={defaultCwd} profiles={profiles} />}
            {tab === "research" && <ResearchCampaignPanel />}
            {tab === "improve" && <ImprovementRunPanel defaultCwd={defaultCwd} profiles={profiles} />}
            {tab === "pools" && <CredentialPoolPanel />}
            {tab === "routines" && <RoutinesTab profiles={profiles} onOpen={onOpen} initialRoutineId={initialTab === "routines" ? initialRecordId : undefined} />}
            {tab === "github" && <GithubTab profiles={profiles} defaultCwd={defaultCwd} onOpen={onOpen} />}
            {tab === "bench" && <BenchTab profiles={profiles} onOpen={onOpen} />}
            {tab === "duel" && <DuelTab profiles={profiles} defaultCwd={defaultCwd} onOpen={onOpen} />}
            {tab === "commands" && <CommandsTab />}
            {tab === "memory" && <MemoryTab defaultCwd={defaultCwd} profiles={profiles} />}
            {tab === "rules" && <RulesTab />}
            {tab === "desktops" && <LiveDesktopsPanelConnected profiles={profiles} onOpenSettings={onOpenSettings ?? (() => undefined)} />}
            {tab === "packs" && <PacksPanelConnected profiles={profiles} />}
            {tab === "radar" && <SignalRadarPanelConnected />}
            {tab === "look" && <LookTab />}
            {tab === "capture" && <CaptureSharePanel profiles={profiles} />}
            {tab === "debug" && <DebugComparatorPanel defaultCwd={defaultCwd} />}
            {tab === "selective" && <SelectiveReviewPanel profiles={profiles} />}
            {tab === "delegation" && <DelegationInboxPanel profiles={profiles} />}
            {tab === "quiet" && <QuietWorkspacePanel />}
          </div>
        </div>
      </div>
    </div>
  );
}

function ReviewQueue({ items, profiles, onOpen, initialArtifactId, onUseArtifact }: {
  items: readonly InboxItem[]; profiles: Profile[]; onOpen: (threadId: string, messageId?: string) => void;
  initialArtifactId?: string; onUseArtifact?: (source: { id: string; title: string; detail: string }) => void;
}) {
  const [filter, setFilter] = useState<"outputs" | "needs-you" | "failed">("outputs");
  const [selection, select] = useState<string | null>(null);
  const visible = items.filter(item => item.kind === filter);
  const selected = visible.find(item => item.id === selection) ?? visible[0];
  return <section aria-label="Review queue">
    <div className="founder-actions review-queue-filters" role="group" aria-label="Review type">
      {([["outputs", "Outputs"], ["needs-you", "Decisions"], ["failed", "Failures"]] as const).map(([key, label]) =>
        <button type="button" className="ghost small" key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>)}
    </div>
    {filter === "outputs" ? <ArtifactsPanel profiles={profiles} onOpen={onOpen} initialArtifactId={initialArtifactId} onUseContext={onUseArtifact} /> :
      <div className="founder-split">
        <ul className="founder-list founder-list-pane">
          {visible.length ? visible.map(item => <li key={item.id}>
            <button type="button" className="founder-row" aria-pressed={item.id === selected?.id} onClick={() => select(item.id)}>{item.title || "Session"}</button>
          </li>) : <li className="quiet">{filter === "failed" ? "No failures to review." : "No decisions waiting."}</li>}
        </ul>
        {selected && <section className="founder-reader" aria-label="Review source">
          <h3>{selected.title || "Session"}</h3>
          <p className="quiet">{selected.agent} · {new Date(selected.at).toLocaleString()}</p>
          <button type="button" className="primary small" onClick={() => onOpen(selected.threadId)}>Open source</button>
        </section>}
      </div>}
  </section>;
}

const chief = (profiles: Profile[]) => profiles.find((p) => p.chief)?.id ?? profiles[0]?.id ?? "";
const STATUS: Record<QueueItem["status"], string> = { waiting: "waiting", running: "working", done: "done", failed: "failed", "needs-you": "needs you" };

/** Finished work, work in flight and failures, grouped as one background inbox. */
export function QueueInbox({ items, onOpen, onRemove }: {
  items: QueueItem[];
  onOpen: (threadId: string) => void;
  onRemove: (id: string) => void;
}) {
  const groups = partitionQueue(items);
  const counts = inboxCounts(items);
  const review = nextReview(items);
  const section = (title: string, empty: string, list: QueueItem[]) => (
    <section className="queue-section" aria-label={title}>
      <h3>{title} <span className="quiet">{list.length}</span></h3>
      {list.length ? (
        <ul className="queue-list">
          {list.map((i) => (
            <li key={i.id} className={i.status}>
              <i aria-hidden />
              {i.threadId ? <button className="link" onClick={() => onOpen(i.threadId!)}>{i.title}</button> : <span>{i.title}</span>}
              <em>{STATUS[i.status]}{i.note ? ` · ${i.note}` : ""}</em>
              {i.status === "waiting" && <button className="toast-x" aria-label={`Remove ${i.title}`} onClick={() => onRemove(i.id)}>×</button>}
            </li>
          ))}
        </ul>
      ) : <p className="quiet queue-empty">{empty}</p>}
    </section>
  );
  return (
    <div className="queue-inbox">
      <div className="queue-inbox-head">
        <p className="queue-summary">{counts.ready} ready · {counts.active} active · {counts.failed} failed</p>
        {review && (
          <button
            type="button"
            className="primary small"
            aria-label={`Review ${review.title}`}
            disabled={!review.threadId}
            onClick={() => review.threadId && onOpen(review.threadId)}
          >
            Review next
          </button>
        )}
      </div>
      {section("Ready for review", "Finished work will wait here for review.", groups.ready)}
      {section("In progress", "Queued and running work appears here.", groups.active)}
      {section("Failed", "Failed tasks stay here until you clear them.", groups.history)}
    </div>
  );
}

function QueueTab({ profiles, defaultCwd, onOpen }: { profiles: Profile[]; defaultCwd: string | null; onOpen: (threadId: string) => void }) {
  const { queue } = useOps();
  const [prompt, setPrompt] = useState("");
  const [cwd, setCwd] = useState(defaultCwd ?? "");
  const [profileId, setProfileId] = useState(() => chief(profiles));
  const add = () => {
    const text = prompt.trim();
    if (!text || !profileId) return;
    const title = text.split(/\n/)[0]!.replace(/\s+/g, " ").slice(0, 70);
    saveQueue({ ...queue, items: [...queue.items, { id: `q-${Date.now().toString(36)}`, title, prompt: text, cwd: cwd.trim() || null, profileId, status: "waiting" }] });
    setPrompt("");
  };
  const done = queue.items.filter((i) => i.status !== "waiting" && i.status !== "running");
  const startsAt = queue.startAt ? nextStartTime(queue.startAt) : null;
  return (
    <div className="queue-tab">
      <p className="quiet">Line up tasks. Each runs in its own copy of the repo, one after another (or side by side), and checks itself. Kerr keeps working from the tray while the window is closed.</p>
      <textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="What should be done? One task per entry." />
      <div className="row-fields">
        <input className="mono" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="Project folder (optional)" aria-label="Project folder (optional)" />
        <select value={profileId} onChange={(e) => setProfileId(e.target.value)}>{profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <button className="ghost small" disabled={!prompt.trim()} onClick={add}>Add</button>
      </div>
      <QueueInbox
        items={queue.items}
        onOpen={onOpen}
        onRemove={(id) => saveQueue({ ...queue, items: queue.items.filter((item) => item.id !== id) })}
      />
      <div className="row-fields">
        {queue.running ? <button className="ghost small" onClick={pauseQueue}>Pause the queue</button> : <button className="primary small" disabled={!queue.items.some((i) => i.status === "waiting")} onClick={runQueueNow}>Run now</button>}
        <label className="inline">Side by side
          <select value={queue.parallel} onChange={(e) => saveQueue({ ...queue, parallel: Number(e.target.value) })}>{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}</select>
        </label>
        <label className="inline">Start at
          <input type="time" value={queue.startAt ?? ""} onChange={(e) => saveQueue({ ...queue, startAt: e.target.value || null })} />
        </label>
        {done.length > 0 && <button className="link" onClick={() => saveQueue({ ...queue, items: queue.items.filter((i) => i.status === "waiting" || i.status === "running") })}>Clear finished</button>}
      </div>
      {startsAt && !queue.running && <p className="quiet">Starts {new Date(startsAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}.</p>}
      {done.length > 0 && <p className="quiet report">Report: {done.filter((i) => i.status === "done").length} done, {done.filter((i) => i.status === "failed").length} failed, {done.filter((i) => i.status === "needs-you").length} need you.</p>}
    </div>
  );
}

function GithubTab({ profiles, defaultCwd, onOpen }: { profiles: Profile[]; defaultCwd: string | null; onOpen: (threadId: string) => void }) {
  const [cwd, setCwd] = useState(defaultCwd ?? "");
  const [issues, setIssues] = useState<{ number: number; title: string; body: string; url: string; labels: string[] }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [profileId, setProfileId] = useState(() => chief(profiles));
  const [busy, setBusy] = useState<number | null>(null);
  const load = () => {
    setError(null); setIssues(null);
    fetch(`/api/kerr/ops/issues?cwd=${encodeURIComponent(cwd.trim())}`).then((r) => r.json()).then((b: { ok?: boolean; issues?: typeof issues; reason?: string; error?: string }) => {
      if (b.issues) setIssues(b.issues); else setError(b.reason ?? b.error ?? "Could not read the issues");
    }, (e: Error) => setError(e.message));
  };
  return (
    <div className="github-tab">
      <p className="quiet">Pick an issue: Kerr starts a session on its own branch, the agent fixes it, Kerr opens the pull request and watches GitHub's checks, sending failures back until they pass (three rounds at most).</p>
      <div className="row-fields">
        <input className="mono" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="Project folder with a GitHub remote" aria-label="Project folder with a GitHub remote" />
        <select value={profileId} onChange={(e) => setProfileId(e.target.value)}>{profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <button className="ghost small" disabled={!cwd.trim()} onClick={load}>Load issues</button>
      </div>
      {error && <p className="error">{error}</p>}
      {issues && !issues.length && <p className="quiet">No open issues.</p>}
      <ul className="issue-list">
        {issues?.map((i) => (
          <li key={i.number}>
            <span><b>#{i.number}</b> {i.title}{i.labels.length ? <em> {i.labels.join(", ")}</em> : null}</span>
            <button className="ghost small" disabled={busy !== null} onClick={() => { setBusy(i.number); void startIssue({ cwd: cwd.trim(), profileId, issue: i, prompt: issuePrompt(i) }).then(onOpen, (e: Error) => toast(e.message, { tone: "error" })).finally(() => setBusy(null)); }}>{busy === i.number ? "Starting" : "Fix it"}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function BenchTab({ profiles, onOpen }: { profiles: Profile[]; onOpen: (threadId: string) => void }) {
  const { bench, benchRunning } = useOps();
  const [task, setTask] = useState({ title: "", prompt: "", cwd: "", check: "" });
  const [setup, setSetup] = useState({ label: "", profileId: chief(profiles), model: "" });
  const run = bench.runs[0];
  const scores = run ? benchScores(run, bench.configs) : [];
  return (
    <div className="bench-tab">
      <p className="quiet">The same tasks on different setups, scored: pass rate (by the task's check command), how often you had to step in, time, tokens and cost. Use your own repos; each run works in its own copy.</p>
      <h3>Tasks <span className="quiet">{bench.tasks.length}</span></h3>
      <ul className="bench-list">
        {bench.tasks.map((t) => <li key={t.id}><span><b>{t.title}</b> <em className="mono">{t.check || "no check: passes when the session finishes cleanly"}</em></span><button className="toast-x" aria-label={`Remove ${t.title}`} onClick={() => saveBench({ ...bench, tasks: bench.tasks.filter((x) => x.id !== t.id) })}>×</button></li>)}
      </ul>
      <div className="bench-form">
        <input value={task.title} onChange={(e) => setTask({ ...task, title: e.target.value })} placeholder="Task name" />
        <input className="mono" value={task.cwd} onChange={(e) => setTask({ ...task, cwd: e.target.value })} placeholder="Project folder" />
        <textarea rows={2} value={task.prompt} onChange={(e) => setTask({ ...task, prompt: e.target.value })} placeholder="What to ask the agent" />
        <input className="mono" value={task.check} onChange={(e) => setTask({ ...task, check: e.target.value })} placeholder="Check command that passes when it's done right (e.g. pnpm test)" />
        <button className="ghost small" disabled={!task.title.trim() || !task.prompt.trim() || !task.cwd.trim()} onClick={() => { saveBench({ ...bench, tasks: [...bench.tasks, { id: `t-${Date.now().toString(36)}`, ...task, title: task.title.trim(), cwd: task.cwd.trim() }] }); setTask({ title: "", prompt: "", cwd: task.cwd, check: "" }); }}>Add task</button>
      </div>
      <h3>Setups to compare <span className="quiet">{bench.configs.length}</span></h3>
      <ul className="bench-list">
        {bench.configs.map((c) => <li key={c.id}><span><b>{c.label}</b> <em>{profiles.find((p) => p.id === c.profileId)?.name ?? "agent"}{c.model ? ` · ${c.model.model}` : " · its own model"}</em></span><button className="toast-x" aria-label={`Remove ${c.label}`} onClick={() => saveBench({ ...bench, configs: bench.configs.filter((x) => x.id !== c.id) })}>×</button></li>)}
      </ul>
      <div className="bench-form">
        <input value={setup.label} onChange={(e) => setSetup({ ...setup, label: e.target.value })} placeholder="Name, e.g. Claude Code (Opus)" />
        <select value={setup.profileId} onChange={(e) => setSetup({ ...setup, profileId: e.target.value })}>{profiles.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.model}</option>)}</select>
        <input className="mono" value={setup.model} onChange={(e) => setSetup({ ...setup, model: e.target.value })} placeholder="engine::model to switch to (optional)" />
        <button className="ghost small" disabled={!setup.label.trim() || !setup.profileId} onClick={() => {
          const [instanceId, ...rest] = setup.model.trim().split("::");
          const model = setup.model.includes("::") && instanceId && rest.join("::") ? { instanceId, model: rest.join("::") } : null;
          saveBench({ ...bench, configs: [...bench.configs, { id: `c-${Date.now().toString(36)}`, label: setup.label.trim(), profileId: setup.profileId, model }] });
          setSetup({ ...setup, label: "", model: "" });
        }}>Add setup</button>
      </div>
      <div className="row-fields">
        {benchRunning ? <button className="ghost small" onClick={stopBench}>Stop after this task</button> : <button className="primary small" disabled={!bench.tasks.length || !bench.configs.length} onClick={() => startBench("")}>Run Kerr Bench</button>}
        <span className="quiet">{bench.tasks.length * bench.configs.length} runs, one at a time</span>
      </div>
      <CrewScores />
      {run && (
        <>
          <h3>Latest run <span className="quiet">{new Date(run.at).toLocaleString()}{benchRunning === run.id ? " · running" : ""}</span></h3>
          <table className="bench-table">
            <thead><tr><th>Setup</th><th>Passed</th><th>Stepped in</th><th>Avg time</th><th>Tokens</th><th>Cost</th></tr></thead>
            <tbody>{scores.map((s) => <tr key={s.configId}><td>{s.label}</td><td>{s.passed}/{s.tasks} ({Math.round(s.passRate * 100)}%)</td><td>{s.interventions}</td><td>{s.avgMinutes === null ? "–" : `${s.avgMinutes.toFixed(1)} min`}</td><td>{tokens(s.tokens)}</td><td>${s.cost.toFixed(2)}</td></tr>)}</tbody>
          </table>
          <ul className="bench-results">
            {run.results.map((r) => { const t = bench.tasks.find((x) => x.id === r.taskId), c = bench.configs.find((x) => x.id === r.configId); return (
              <li key={`${r.taskId}-${r.configId}`} className={r.passed === true ? "ok" : r.passed === false ? "bad" : ""}>
                <i aria-hidden />{r.threadId ? <button className="link" onClick={() => onOpen(r.threadId!)}>{t?.title ?? r.taskId}</button> : <span>{t?.title ?? r.taskId}</span>}
                <em>{c?.label}{r.endedAt ? "" : " · running"}{r.note ? ` · ${r.note}` : ""}</em>
              </li>
            ); })}
          </ul>
          {bench.runs.length > 1 && <p className="quiet">History: {bench.runs.slice(0, 8).map((x) => { const best = benchScores(x, bench.configs).sort((a, b) => b.passRate - a.passRate)[0]; return `${new Date(x.at).toLocaleDateString()} ${best ? `${best.label} ${Math.round(best.passRate * 100)}%` : "–"}`; }).join(" · ")}</p>}
        </>
      )}
    </div>
  );
}

function CommandsTab() {
  const { commands } = useOps();
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const ok = validCommandName(name) && prompt.trim().length > 0;
  const upsert = (c: Command) => saveCommands([...commands.filter((x) => x.name !== c.name), c].sort((a, b) => a.name.localeCompare(b.name)));
  return (
    <div className="commands-tab">
      <p className="quiet">Type <code>/name</code> in any Code session's box to run one. Anything after the name is added as extra detail.</p>
      <ul className="command-list">
        {commands.map((c) => (
          <li key={c.name}>
            <button className="link" onClick={() => { setName(c.name); setPrompt(c.prompt); }}><code>/{c.name}</code></button>
            <span>{c.prompt}</span>
            <button className="toast-x" aria-label={`Delete /${c.name}`} onClick={() => saveCommands(commands.filter((x) => x.name !== c.name))}>×</button>
          </li>
        ))}
      </ul>
      <div className="bench-form">
        <input className="mono" value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/\s+/g, "-"))} placeholder="name (letters, numbers, dashes)" />
        <textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="What the agent should do" />
        <button className="ghost small" disabled={!ok} onClick={() => { upsert({ name, prompt: prompt.trim() }); setName(""); setPrompt(""); }}>Save command</button>
      </div>
    </div>
  );
}

const AUTO: { key: keyof OpsSettings; label: string; hint: string }[] = [
  { key: "selfCheck", label: "Check before done", hint: "After a turn that changed files, run the project's tests, lint and type checks; failures go back to the agent (twice at most)." },
  { key: "autoRepair", label: "Repair failed edits", hint: "An edit that failed and was never redone goes back to the agent to redo." },
  { key: "resume", label: "Resume after a crash", hint: "Sessions cut off by a restart, a crash or sleep pick up where they left off." },
  { key: "autoCompact", label: "Compact when full", hint: "Compact a session's context when it is nearly full, before it overflows." },
  { key: "notesAfterCommit", label: "Project notes after commit", hint: "After you commit from the review card, the agent updates the project notes in AGENTS.md so new sessions start smart." },
  { key: "router", label: "Pick the model for me", hint: "New sessions get a model by how big the job is and what you have left on each plan. Pay-per-use models only if billing allows them." },
];

/**
 * Phone approvals from anywhere, over Tailscale: a private network of your own devices, encrypted end to end, with no
 * port opened on your router and nothing reachable by anyone outside it. A phone still has to be paired before it can
 * act (Settings, Devices), so another device on the tailnet sees only the sign-in.
 */
function PhoneAnywhere() {
  const bridge = typeof window !== "undefined" ? companionBridge() : null;
  const [c, setC] = useState<CompanionState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (bridge) void bridge.state().then(setC, () => undefined); }, [bridge]);
  if (!bridge) return null;
  const on = c?.routes?.tailscale?.on === true;
  // The phone link's own tailnet address (it signs a paired phone in), or this server's HTTPS share when that is on.
  const tailnetUrl = (c as { endpoints?: { url: string; kind: string }[] } | null)?.endpoints?.find((e) => e.kind === "tailnet")?.url ?? null;
  const origin = c?.tailnetShare?.origin ?? (tailnetUrl ? tailnetUrl.replace(/\/+$/, "") : null);
  const link = origin ? `${origin}/kerr#approvals` : null;
  const problem = c?.tailscaleProblem ?? null;
  return (
    <>
      <h3>Phone approvals from anywhere</h3>
      <p className="quiet">Through Tailscale, the private network your PC and iPhone are already on: encrypted, no router port opened, nobody outside your own devices can reach it. Your phone signs in once by pairing.</p>
      <div className="row-fields">
        {on
          ? <span className="ci-chip passing">On{origin ? "" : ": starting"}</span>
          : <button className="primary small" disabled={busy} onClick={() => { setBusy(true); void (bridge.setTailscale ? bridge.setTailscale(true) : bridge.start(["tailscale"])).then(setC, (e: Error) => toast(e.message, { tone: "error" })).finally(() => setBusy(false)); }}>{busy ? "Turning on" : "Turn on"}</button>}
        {on && <button className="ghost small" disabled={busy} onClick={() => { setBusy(true); void (bridge.setTailscale ? bridge.setTailscale(false) : bridge.stop()).then(setC, () => undefined).finally(() => setBusy(false)); }}>Turn off</button>}
        <button className="ghost small" onClick={() => window.dispatchEvent(new CustomEvent(PHONE_SETTINGS_EVENT))}>Pair your phone</button>
      </div>
      {link && <p className="phone-link"><code>{link}</code> <button className="link" onClick={() => void navigator.clipboard.writeText(link).then(() => toast("Copied. Open it on your phone after pairing."))}>Copy</button></p>}
      {problem && <p className="error">Tailscale: {problem.replace(/-/g, " ")}. Open Settings, Devices to fix it.</p>}
    </>
  );
}

function RulesTab() {
  const { settings, budget, blocked } = useOps();
  const [session, setSession] = useState(budget.perSession?.toString() ?? "");
  const [day, setDay] = useState(budget.perDay?.toString() ?? "");
  const num = (v: string) => (v.trim() === "" ? null : Math.max(0, Number(v)) || 0);
  return (
    <div className="rules-tab">
      <h3>Budget guard</h3>
      <p className="quiet">Dollar caps on pay-per-use spending, from the usage ledger. At a cap Kerr stops the session and sends nothing more until you raise it. Subscriptions and local models cost $0 here.</p>
      <div className="row-fields">
        <label className="inline">Per session $<input type="number" min="0" step="0.5" value={session} onChange={(e) => setSession(e.target.value)} placeholder="no cap" /></label>
        <label className="inline">Per day $<input type="number" min="0" step="1" value={day} onChange={(e) => setDay(e.target.value)} placeholder="no cap" /></label>
        <button className="ghost small" onClick={() => { saveBudget({ perSession: num(session), perDay: num(day) }); toast("Budget saved"); }}>Save caps</button>
      </div>
      {blocked && <p className="error">{blocked}</p>}
      <PhoneAnywhere />
      <h3>Kerr does this on its own</h3>
      {AUTO.map((a) => (
        <label key={a.key} className="auto-row">
          <input type="checkbox" checked={settings[a.key]} onChange={(e) => saveSettings({ [a.key]: e.target.checked })} />
          <span><b>{a.label}</b><small>{a.hint}</small></span>
        </label>
      ))}
    </div>
  );
}
