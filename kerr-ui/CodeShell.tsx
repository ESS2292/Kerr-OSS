// Lazy-loaded Code tab shell: keeps CodeTab, Workspace, Changes, Terminal, FilesPane, GitBar, Composer, ModelSwitcher,
// Maps, Crew, Delegate, and CodeSettings out of App.js so Brain boots ~70% lighter. Also adds progressive transcript
// windowing (renders latest 36 items immediately, auto-expanding on scroll-up or Ctrl+K Find).
import { connectorPreview, transportLabel } from "./connector-preview";
import { memo, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { isSideTitle } from "./side-chat";
import { Replay } from "./Replay";
import { Constellation } from "./Constellation";
import { HoldButton } from "./HoldButton";
import { CheckpointRail, TranscriptMap } from "./TranscriptMarks";
import { isRiskyAsk, recoveredFailures } from "./liveliness";
import { toast } from "./Toasts";
import { costPerTurn, money, plainStatus, STARTERS, titleFrom, type Starter } from "./ux";
import { editDraft } from "./drafts";
import { lastTurn, projectPrefs, rememberProject, removeStarter, runTime, saveStarter, testsResult } from "./ux-more";
import { Explain, NextSteps, ReviewCard } from "./UxMore";
import { ContextMeter, SessionTools, useOps, verifiedTests } from "./OpsPanels";
import { BeforeAfter, BlastView, ContextXray, PlanBoard, riskyBlast } from "./FeatureViews";
import { Atlas, BranchMap } from "./Maps";
import { canShoot, clearShots, shootPreview } from "./shots";
import { findMoment } from "./features";
import { afterCommit, userSent } from "./ops-driver";
import { Changes, DiffCounter, useChanges } from "./Changes";
import { TerminalPanel } from "./Terminal";
import { GitBar } from "./GitBar";
import { SideChat } from "./SideChat";
import { SidePeek } from "./SidePeek";
import { RulesPane } from "./RulesPane";
import { PreviewPane } from "./PreviewPane";
import { FilesTree, FileView, OPEN_FILE_EVENT, QuickOpen, requestOpenFile } from "./FilesPane";
import { toolFilePath } from "./file-paths";
import { splitAttachments } from "./composer-logic";
import { UsagePane, useThreadUsage, type ThreadUsage } from "./UsagePane";
import { SessionTitle } from "./SessionMenu";
import { replyBefore, turnFooter } from "./turn-footer";
import { JobView } from "./Crew";
import { AskAgentSheet, HandToCrew } from "./Delegate";
import type { Job } from "./crew-engine";
import { needsThinkingRow, shapeTranscript, toolsLabel, VIEW_MODES, viewModeOrDefault, workedFor, type Item, type ViewMode } from "./transcript-view";
import { ThinkingRow } from "./thinking";
import { ModelSwitcher } from "./ModelSwitcher";
import { Markdown } from "./lazy-tabs";
import { CodeSettings } from "./CodeSettings";
import { WorkReceipt } from "./WorkReceipt";
import { CodeTab } from "./CodeTab";
import { Composer } from "./Composer";
import { LoopCard } from "./LoopCard";
import { AgentManagerView, CodeViewSwitch, ShipBar, SpecFlowView, useQueueRunner } from "./CodeViews";
import { groupOf, PANEL_GROUPS, readCodeView, saveCodeView, type CodeView } from "./code-views";
import { createSession, interrupt, latestTodos, refreshThread, reportThreadPresence, respond, rowsOf, send, turnCount, useKerr, useKerrLive, type Profile, type Row, type Session } from "./client";
import { copyText } from "@/lib/copy-text";
import { type ArtifactSource, clearArtifactSource, readArtifactSource, useArtifactSource } from "./artifact-source";
import { handoffNote } from "./ops";
import { markCodeThreads } from "./org-client";
import * as Icon from "./Icons";
import { Skeleton } from "./EmptyState";
import { ErrorBoundary } from "./ErrorBoundary";
import { useElasticPill } from "./motion";

export const FIND_EVENT = "kerr:find-moment";
const OPEN_MODEL_EVENT = "kerr:open-model";
const POPOUT = new Set<string>(["changes", "preview", "plan", "usage", "files"]);
const NO_ROWS: readonly Row[] = [];
const STATE_LABEL: Record<Session["state"], string> = { running: "Running", "needs-you": "Needs you", idle: "Idle", failed: "Failed" };

const INITIAL_WINDOW_ITEMS = 36;
const WINDOW_STEP_ITEMS = 40;

function bringTranscriptRowIntoView(scroller: HTMLDivElement | null, id: string): boolean {
  const element = scroller?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`);
  if (!element) return false;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  element.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  element.classList.remove("found"); void element.offsetWidth; element.classList.add("found");
  return true;
}

const SCROLL_KEY = "kerr.scroll";
const PAUSED_KEY = "kerr.paused";
let pausedCache: string[] | null = null;
let scrollCache: Record<string, number> | null = null;

function pausedList(): string[] {
  if (pausedCache) return pausedCache;
  try {
    const raw = JSON.parse(localStorage.getItem(PAUSED_KEY) ?? "[]") as unknown;
    pausedCache = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch { pausedCache = []; }
  return pausedCache;
}
function isPaused(threadId: string): boolean { return pausedList().includes(threadId); }
function markPaused(threadId: string, on: boolean): void {
  const rest = pausedList().filter((id) => id !== threadId);
  const next = on ? [...rest, threadId].slice(-50) : rest;
  pausedCache = next;
  try { localStorage.setItem(PAUSED_KEY, JSON.stringify(next)); } catch { /* this view only */ }
}
function scrollMemory(): Record<string, number> {
  if (scrollCache) return scrollCache;
  try {
    const raw = JSON.parse(localStorage.getItem(SCROLL_KEY) ?? "{}") as unknown;
    scrollCache = raw && typeof raw === "object" ? (raw as Record<string, number>) : {};
  } catch { scrollCache = {}; }
  return scrollCache;
}
function rememberScroll(threadId: string, top: number): void {
  const all = scrollMemory();
  const rounded = Math.round(top);
  if (all[threadId] === rounded) return;
  delete all[threadId];
  all[threadId] = rounded;
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - 40))) delete all[k];
  try { localStorage.setItem(SCROLL_KEY, JSON.stringify(all)); } catch { /* this session only */ }
}

/** Adaptive streaming throttle: 0 ms on the first token of a reply, 32 ms (~30 fps) under 2,500 chars, and 65 ms for long replies. */
function useThrottledValue(value: string): string {
  const [shown, setShown] = useState(value);
  const lastAt = useRef(0);
  const hadValue = useRef(Boolean(value));
  const timer = useRef<number | null>(null);
  useEffect(() => {
    if (!value) {
      if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; }
      lastAt.current = 0;
      hadValue.current = false;
      setShown("");
      return;
    }
    const intervalMs = value.length < 2500 ? 32 : 65;
    const elapsed = performance.now() - lastAt.current;
    if (!hadValue.current || elapsed >= intervalMs) {
      if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; }
      hadValue.current = true;
      lastAt.current = performance.now();
      setShown(value);
      return;
    }
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      hadValue.current = true;
      lastAt.current = performance.now();
      setShown(value);
    }, intervalMs - elapsed);
  }, [value]);
  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current); }, []);
  return shown;
}

type Tab = "changes" | "peek" | "map" | "preview" | "plan" | "rules" | "files" | "usage" | "branches" | "atlas";

export interface CodeShellProps {
  sessions: Session[];
  profiles: Profile[];
  profileById: ReadonlyMap<string, Profile>;
  active: string | null;
  activeJob: string | null;
  crewJob: Job | null;
  current: Session | undefined;
  codeSettings: boolean;
  visible: boolean;
  modelAsk: number;
  peekThreadId: string | null;
  peekSignal: number;
  mine: Starter[];
  lastCwd: string | null;
  onOpen: (threadId: string) => void;
  onOpenJob: (jobId: string) => void;
  onClearJob: () => void;
  onClosed: () => void;
  onNew: (opts: { cwd?: string; starter?: Starter }) => void;
  onPeek: (threadId: string) => void;
  onSetPeek: (threadId: string | null) => void;
  onSetCodeSettings: (open: boolean) => void;
  onRemoveStarter: (id: string) => void;
}

export function CodeShell({
  sessions,
  profiles,
  profileById,
  active,
  activeJob,
  crewJob,
  current,
  codeSettings,
  visible,
  modelAsk,
  peekThreadId,
  peekSignal,
  mine,
  lastCwd,
  onOpen,
  onOpenJob,
  onClearJob,
  onClosed,
  onNew,
  onPeek,
  onSetPeek,
  onSetCodeSettings,
  onRemoveStarter,
}: CodeShellProps) {
  const [view, setViewState] = useState<CodeView>(readCodeView);
  const setView = (next: CodeView) => { setViewState(next); saveCodeView(next); };
  const [reviewAsk, setReviewAsk] = useState(0);
  const codeSessions = useMemo(() => sessions.filter((s) => !isSideTitle(s.title) && !/^(Lead|Part|Review|Ask) · /.test(s.title)), [sessions]);
  useQueueRunner(codeSessions);
  return (
    <CodeTab
      sessions={sessions}
      profiles={profiles}
      active={activeJob || codeSettings ? null : active}
      activeJob={activeJob}
      visible={visible}
      onOpen={(t) => { onClearJob(); onSetCodeSettings(false); onOpen(t); }}
      onOpenJob={(id) => { onSetCodeSettings(false); onOpenJob(id); }}
      onNew={(cwd) => onNew({ cwd })}
      onPeek={onPeek}
      onSettings={() => onSetCodeSettings(true)}
      settingsOn={codeSettings}
    >
      {codeSettings ? (
        <CodeSettings onClose={() => onSetCodeSettings(false)} />
      ) : activeJob && crewJob ? (
        <JobView job={crewJob} onOpenThread={(t) => { onClearJob(); onOpen(t); }} />
      ) : view === "manager" ? (
        <AgentManagerView
          sessions={codeSessions}
          profiles={profiles}
          onOpen={(t) => { setView("cockpit"); onClearJob(); onOpen(t); }}
          onReview={(t) => { setView("cockpit"); onClearJob(); onOpen(t); setReviewAsk((n) => n + 1); }}
          header={<div className="ws-head am-title"><div className="ws-head-left"><h2 className="session-title">Agent manager</h2></div><div className="ws-head-right"><CodeViewSwitch view={view} onView={setView} /></div></div>}
        />
      ) : current ? (
        <Workspace
          view={view}
          onView={setView}
          reviewAsk={reviewAsk}
          session={current}
          profile={profileById.get(current.profileId)}
          visible={visible}
          onOpen={onOpen}
          onOpenJob={onOpenJob}
          onClosed={onClosed}
          modelAsk={modelAsk}
          peekThreadId={peekThreadId}
          peekSignal={peekSignal}
          onSetPeek={onSetPeek}
        />
      ) : (
        <div className="empty-code">
          <div className="empty-code-views"><CodeViewSwitch view={view} onView={setView} /></div>
          <span className="empty-art" aria-hidden />
          <h1>What should we <em>build</em>?</h1>
          <p className="quiet">Pick a starter, drop a project folder anywhere on Kerr, or start your own.</p>
          <div className="starter-grid">
            {STARTERS.map((s) => <button key={s.id} className="starter" onClick={() => onNew({ cwd: lastCwd ?? undefined, starter: s })}><strong>{s.label}</strong><span>{s.blurb}</span></button>)}
            {mine.map((s) => (
              <div key={s.id} className="starter mine">
                <button className="starter-go" onClick={() => onNew({ cwd: lastCwd ?? undefined, starter: s })}><strong>{s.label}</strong><span>{s.blurb}</span></button>
                <button className="starter-x" aria-label={`Remove ${s.label}`} title="Remove from your starters" onClick={() => onRemoveStarter(s.id)}>×</button>
              </div>
            ))}
          </div>
          <button className="primary" onClick={() => onNew({})}>New session</button>
        </div>
      )}
    </CodeTab>
  );
}

/** Isolated streaming leaf: owns the 30 fps live-text subscription and rAF auto-scroll so Workspace, Composer,
 * GitBar, side panels, and finished TranscriptItems render zero times per streamed token. */
const LiveStreamBubble = memo(function LiveStreamBubble({
  threadId,
  agentName,
  scrollerRef,
}: {
  threadId: string;
  agentName: string;
  scrollerRef: RefObject<HTMLDivElement | null>;
}) {
  const live = useKerrLive(threadId);
  const liveShown = useThrottledValue(live);
  const rafRef = useRef(0);
  useEffect(() => {
    if (!liveShown) return;
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const el = scrollerRef.current;
      if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 260) {
        el.scrollTop = el.scrollHeight;
      }
    });
  }, [liveShown, scrollerRef]);
  useEffect(() => () => { if (rafRef.current) cancelAnimationFrame(rafRef.current); }, []);
  if (!liveShown) return null;
  return (
    <div className="msg agent">
      <h3>{agentName}</h3>
      <div className="md"><Markdown text={liveShown} streaming /><span className="caret" aria-hidden /></div>
    </div>
  );
});

/** Isolated 1 s elapsed clock for running sessions so Workspace never re-renders on timer ticks. */
const SessionElapsedPill = memo(function SessionElapsedPill({
  running,
  rows,
  todos,
}: {
  running: boolean;
  rows: readonly Row[];
  todos: ReturnType<typeof latestTodos>;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const bump = () => { if (!document.hidden) setNow(Date.now()); };
    setNow(Date.now());
    const timer = window.setInterval(bump, 1_000);
    document.addEventListener("visibilitychange", bump);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", bump); };
  }, [running]);
  if (!running) return null;
  const timing = runTime(rows, todos, now);
  if (!timing) return null;
  return <span className="time-left"> · {timing.elapsed}{timing.left ? ` · ${timing.left}` : ""}</span>;
});

function SidePeekSlot({ currentThreadId, peekThreadId, onPick, onSwap }: { currentThreadId: string; peekThreadId: string | null; onPick: (id: string | null) => void; onSwap: (id: string) => void }) {
  const sessions = useKerr((s) => s.sessions);
  const profiles = useKerr((s) => s.profiles);
  return <SidePeek currentThreadId={currentThreadId} peekThreadId={peekThreadId} sessions={sessions} profiles={profiles} onPick={onPick} onSwap={onSwap} />;
}

function BranchMapSlot({ cwd, onOpen }: { cwd: string; onOpen: (threadId: string) => void }) {
  const sessions = useKerr((s) => s.sessions);
  return <BranchMap cwd={cwd} sessions={sessions} onOpen={onOpen} />;
}

function DelegateSlot({ kind, session, rows, onClose, onStarted }: { kind: "ask" | "crew"; session: Session; rows: readonly Row[]; onClose: () => void; onStarted: (id: string) => void }) {
  const profiles = useKerr((s) => s.profiles);
  return kind === "ask"
    ? <AskAgentSheet session={session} profiles={profiles} onClose={onClose} />
    : <HandToCrew session={session} rows={rows as Row[]} profiles={profiles} onClose={onClose} onStarted={onStarted} />;
}

function Workspace({ session, profile, visible = true, view, onView, reviewAsk = 0, onOpen, onOpenJob, onClosed, modelAsk = 0, peekThreadId = null, peekSignal = 0, onSetPeek }: { session: Session; profile?: Profile; visible?: boolean; view: CodeView; onView: (v: CodeView) => void; reviewAsk?: number; onOpen: (threadId: string) => void; onOpenJob?: (jobId: string) => void; onClosed?: () => void; modelAsk?: number; peekThreadId?: string | null; peekSignal?: number; onSetPeek?: (threadId: string | null) => void }) {
  const rows = useKerr((s) => s.rows[session.threadId]);
  const hasLive = useKerr((s) => Boolean(s.live[session.threadId]));
  const turnsDone = turnCount(rows);
  const threadUsage = useThreadUsage(session.threadId, rows ? turnsDone : null);
  const [tab, setTabState] = useState<Tab>("changes");
  const [panel, setPanelState] = useState(() => { try { return localStorage.getItem("kerr.panel") === "open"; } catch { return false; } });
  const panelTabs = useElasticPill<HTMLDivElement>(`${tab}:${panel}:${visible}`);
  const setPanel = (open: boolean) => { setPanelState(open); rememberProject(session.cwd, { panel: open }); try { localStorage.setItem("kerr.panel", open ? "open" : "closed"); } catch { /* this view only */ } };
  const setTab = (next: Tab) => { setTabState(next); setPanel(true); };
  useEffect(() => { if (peekSignal > 0) { setTabState("peek"); setPanel(true); } }, [peekSignal]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (reviewAsk > 0) { setTabState("changes"); setPanel(true); } }, [reviewAsk]); // eslint-disable-line react-hooks/exhaustive-deps
  const [modelSignal, setModelSignal] = useState(0);
  const [branch, setBranch] = useState<{ cwd: string; name: string } | null>(null);
  useEffect(() => { if (modelAsk) setModelSignal((n) => n + 1); }, [modelAsk]);
  useEffect(() => {
    const open = () => setModelSignal((n) => n + 1);
    window.addEventListener(OPEN_MODEL_EVENT, open);
    return () => window.removeEventListener(OPEN_MODEL_EVENT, open);
  }, []);
  const [paused, setPaused] = useState(() => isPaused(session.threadId));
  useEffect(() => { setPaused(isPaused(session.threadId)); }, [session.threadId]);
  // Tell the server this conversation is open in front of you so its warm CLI engine stays alive for 10 min (not 30 s)
  // and pre-spawns cleanly while you read or type. Pauses automatically when hidden/minimized.
  useEffect(() => {
    if (!visible) return;
    const ping = () => { if (!document.hidden) reportThreadPresence(session.threadId, false); };
    ping();
    const timer = window.setInterval(ping, 120_000);
    window.addEventListener("focus", ping);
    document.addEventListener("visibilitychange", ping);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", ping);
      document.removeEventListener("visibilitychange", ping);
    };
  }, [session.threadId, visible]);
  const pause = () => { markPaused(session.threadId, true); setPaused(true); void interrupt(session.profileId, session.threadId).catch(() => undefined); toast("Paused. Resume when you're ready."); };
  const resume = () => { markPaused(session.threadId, false); setPaused(false); void send(session.profileId, session.threadId, "Continue where you left off.").catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "error" })); };
  const [fullReview, setFullReview] = useState(false);
  const [terminal, setTerminal] = useState(false);
  const [side, setSide] = useState(false);
  const [delegate, setDelegate] = useState<null | "ask" | "crew">(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: MouseEvent) => { if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMoreOpen(false); };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [moreOpen]);
  const [preview, setPreview] = useState<string | null>(null);
  const [devUrlList, setDevUrlList] = useState<string[]>([]);
  const [file, setFile] = useState<string | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  useEffect(() => { setFile(null); }, [session.threadId]);
  useEffect(() => {
    const open = (event: Event) => { const path = (event as CustomEvent<string>).detail; if (session.cwd && typeof path === "string") setFile(path); };
    window.addEventListener(OPEN_FILE_EVENT, open);
    return () => window.removeEventListener(OPEN_FILE_EVENT, open);
  }, [session.cwd]);
  useEffect(() => {
    if (!visible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.altKey && event.key.toLowerCase() === "p") { event.preventDefault(); if (session.cwd) setQuickOpen(true); }
      if (event.ctrlKey && event.key === "`") { event.preventDefault(); if (session.cwd) setTerminal((t) => !t); }
      if (event.ctrlKey && event.key === ";") { event.preventDefault(); setSide((v) => !v); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [session.cwd, visible]);
  const [viewMode, setViewModeState] = useState<ViewMode>(() => { try { return viewModeOrDefault(localStorage.getItem("kerr.viewMode")); } catch { return "summary"; } });
  const viewModeSeg = useElasticPill<HTMLDivElement>(`${viewMode}:${visible}`);
  const setViewMode = (mode: ViewMode) => { setViewModeState(mode); rememberProject(session.cwd, { viewMode: mode }); try { localStorage.setItem("kerr.viewMode", mode); } catch { /* this view only */ } };
  useEffect(() => {
    const prefs = projectPrefs(session.cwd);
    if (prefs.viewMode) setViewModeState(prefs.viewMode);
    if (typeof prefs.panel === "boolean") setPanelState(prefs.panel);
  }, [session.cwd]);
  const items = useMemo(() => shapeTranscript(rows ?? [], viewMode), [rows, viewMode]);

  // Progressive transcript windowing: render the latest 36 items immediately (<12 ms switch even on 300-turn sessions),
  // automatically expanding +40 items as you scroll near the top or on Ctrl+K Find jump.
  const [windowSize, setWindowSize] = useState(INITIAL_WINDOW_ITEMS);
  useEffect(() => { setWindowSize(INITIAL_WINDOW_ITEMS); }, [session.threadId, viewMode]);
  const hiddenCount = Math.max(0, items.length - windowSize);
  const visibleItems = useMemo(
    () => (hiddenCount > 0 ? items.slice(hiddenCount) : items),
    [items, hiddenCount],
  );
  const lastVisible = visibleItems[visibleItems.length - 1];
  const showThinking = !hasLive && needsThinkingRow(viewMode, session.state === "running", lastVisible);
  const thinkingStartedAt = useMemo(() => {
    const all = rows ?? [];
    for (let i = all.length - 1; i >= 0; i--) {
      const row = all[i]!;
      if (row.kind === "user") return row.at;
    }
    return undefined;
  }, [rows]);
  const expandWindow = (extra = WINDOW_STEP_ITEMS) => {
    const el = scroller.current;
    const prevHeight = el ? el.scrollHeight : 0;
    const prevTop = el ? el.scrollTop : 0;
    setWindowSize((n) => n + extra);
    if (el) {
      requestAnimationFrame(() => {
        const delta = el.scrollHeight - prevHeight;
        if (delta > 0) el.scrollTop = prevTop + delta;
      });
    }
  };

  const changes = useChanges(session);
  const end = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const artifactSource = useArtifactSource(visible ? session.threadId : null);
  const refreshedSource = useRef<ArtifactSource | null>(null);
  useEffect(() => {
    if (!artifactSource || !rows) return;
    const id = artifactSource.messageId;
    const index = items.findIndex(item => item.kind === "row" ? item.row.id === id : item.tools.some(tool => tool.id === id));
    if (index < 0) {
      if (rows.some(row => row.id === id) && viewMode === "summary") {
        setViewModeState("normal");
      } else if (refreshedSource.current !== artifactSource) {
        refreshedSource.current = artifactSource;
        const unavailable = () => {
          if (readArtifactSource() !== artifactSource) return;
          toast("Couldn’t load the source message.", { tone: "error" });
          clearArtifactSource(artifactSource);
        };
        void refreshThread(artifactSource.threadId).then(() => {
          if (!rowsOf(artifactSource.threadId)?.some(row => row.id === id)) unavailable();
        }, unavailable);
      }
      return;
    }
    if (items.length - index > windowSize) {
      setWindowSize(size => Math.max(size, items.length - index));
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (readArtifactSource() !== artifactSource) return;
      if (!bringTranscriptRowIntoView(scroller.current, id)) toast("The source message isn’t available in this chat.", { tone: "error" });
      clearArtifactSource(artifactSource);
    });
    return () => cancelAnimationFrame(frame);
  }, [artifactSource, items, rows, viewMode, windowSize]);
  const recovered = useMemo(() => recoveredFailures(rows ?? []), [rows]);
  const [focus, setFocus] = useState(false);
  useEffect(() => {
    document.documentElement.classList.toggle("focus-mode", visible && focus);
    return () => document.documentElement.classList.remove("focus-mode");
  }, [focus, visible]);
  useEffect(() => {
    if (!visible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "f") { event.preventDefault(); setFocus((v) => !v); }
      else if (event.key === "Escape" && document.documentElement.classList.contains("focus-mode") && !document.querySelector(".scrim, [role=dialog]")) setFocus(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible]);

  const wasRunning = useRef(session.state === "running");
  useEffect(() => {
    const now = session.state === "running";
    if (now && !wasRunning.current && preview && panel && tab === "preview" && canShoot()) void shootPreview(session.threadId, "before");
    if (!now && wasRunning.current && preview && panel && tab === "preview" && canShoot()) { const t = window.setTimeout(() => void shootPreview(session.threadId, "after"), 2500); wasRunning.current = now; return () => window.clearTimeout(t); }
    wasRunning.current = now;
    return undefined;
  }, [session.state]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => clearShots(session.threadId), [session.threadId]);
  // Search jumps: auto-expand window if the target row sits above the current slice.
  useEffect(() => {
    const jump = (event: Event) => {
      const { threadId, query } = (event as CustomEvent<{ threadId: string; query: string }>).detail;
      if (threadId !== session.threadId) return;
      setWindowSize(Number.MAX_SAFE_INTEGER);
      let tries = 0;
      const look = () => {
        const id = findMoment(rowsOf(session.threadId) ?? [], query);
        if ((!id || !bringTranscriptRowIntoView(scroller.current, id)) && tries++ < 20) window.setTimeout(look, 150);
      };
      window.setTimeout(look, 120);
    };
    window.addEventListener(FIND_EVENT, jump);
    return () => window.removeEventListener(FIND_EVENT, jump);
  }, [session.threadId]);

  const currentTodos = rows ? latestTodos(rows) : null;
  const status = plainStatus(session, rows, currentTodos, hasLive);
  const lastRow = rows?.[rows.length - 1];
  const settled = !hasLive && session.state !== "running" && session.state !== "needs-you" && lastRow?.kind === "turn";
  const tests = useMemo(() => (rows ? testsResult(lastTurn(rows)) : "not-run"), [rows]);
  const opsNow = useOps();
  const sendNow = (text: string) => { userSent(session.threadId); markPaused(session.threadId, false); setPaused(false); void send(session.profileId, session.threadId, text).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "error" })); };
  const placed = useRef<string | null>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el || !rows) return;
    if (placed.current !== session.threadId) {
      placed.current = session.threadId;
      const saved = scrollMemory()[session.threadId];
      if (typeof saved === "number" && saved < el.scrollHeight) { el.scrollTop = saved; return; }
      el.scrollTop = el.scrollHeight;
      return;
    }
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 240) el.scrollTop = el.scrollHeight;
  }, [rows?.length, session.threadId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [scrolledUp, setScrolledUp] = useState(false);
  const hiddenCountRef = useRef(hiddenCount);
  hiddenCountRef.current = hiddenCount;
  const expandingRef = useRef(false);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let timer = 0;
    let rafId = 0;
    const measure = () => {
      rafId = 0;
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      setScrolledUp(dist > 150);
      // Auto-expand earlier transcript items seamlessly when scrolling close to the top.
      if (el.scrollTop < 120 && hiddenCountRef.current > 0 && !expandingRef.current) {
        expandingRef.current = true;
        expandWindow(WINDOW_STEP_ITEMS);
        window.setTimeout(() => { expandingRef.current = false; }, 180);
      }
      clearTimeout(timer);
      timer = window.setTimeout(() => rememberScroll(session.threadId, el.scrollTop), 250);
    };
    const onScroll = () => {
      if (!rafId) rafId = requestAnimationFrame(measure);
    };
    measure();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      clearTimeout(timer);
      el.removeEventListener("scroll", onScroll);
    };
  }, [session.threadId, rows?.length]);

  const jumpTurn = (delta: -1 | 1) => {
    const el = scroller.current;
    if (!el) return;
    const anchors = [...el.querySelectorAll<HTMLElement>(".msg.user, .checkpoint.turn-foot")];
    if (!anchors.length) return;
    const currentTop = el.scrollTop + 28;
    const target = delta < 0
      ? [...anchors].reverse().find((n) => n.offsetTop < currentTop - 16) ?? anchors[0]
      : anchors.find((n) => n.offsetTop > currentTop + 16) ?? anchors[anchors.length - 1];
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const jumpBottom = () => { end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); };

  const composerEl = (
    <>
      <LoopCard botId={session.profileId} threadId={session.threadId} />
      <Composer
        key={session.threadId}
        session={session}
        projectBranch={branch?.cwd === session.cwd ? branch?.name : undefined}
        profile={profile}
        empty={Boolean(rows && rows.every((r) => r.kind !== "user"))}
        costHint={(() => { const c = costPerTurn(threadUsage); return c === null ? null : `about ${money(c)} a turn`; })()}
        actions={{
          openModel: () => setModelSignal((n) => n + 1),
          openReview: () => setTab("changes"),
          clear: () => { if (profile) void createSession(profile.id, "New session", session.cwd ?? undefined).then((t) => { void markCodeThreads([t]).catch(() => undefined); onOpen(t); }); },
        }}
      />
    </>
  );

  return (
    <section className={`workspace view-${view}`}>
      {focus && <button className="focus-exit" onClick={() => setFocus(false)}>Leave focus <kbd>Esc</kbd></button>}
      <div className="ws-head">
        <div className="ws-head-left">
          <SessionTitle session={session} rows={rows ?? []} agent={profile?.name ?? "Agent"} onGone={() => onClosed?.()} />
          <GitBar key={session.cwd} session={session} onBranchChange={setBranch} />
          {(session.state !== "idle" || paused) && (
            <span className={`ws-status-pill ${paused && session.state !== "running" ? "paused" : session.state}`}>
              {paused && session.state !== "running" ? "Paused" : status === "Idle" ? STATE_LABEL[session.state] : status}
              <SessionElapsedPill running={session.state === "running"} rows={rows ?? NO_ROWS} todos={currentTodos} />
            </span>
          )}
          <ContextMeter session={session} />
        </div>
        <div className="ws-head-right">
          <CodeViewSwitch view={view} onView={onView} />
          <div className="ws-tools" role="group" aria-label="Session tools">
            <button type="button" className={`ws-tool${side ? " on" : ""}`} aria-pressed={side} onClick={() => setSide((v) => !v)} title="Side chat: ask about this session without adding to it (Ctrl+;)">Side chat</button>
            <button type="button" className="ws-tool" onClick={() => setDelegate("ask")} title="Ask another agent about this session">Ask agent</button>
            <button type="button" className="ws-tool" onClick={() => setDelegate("crew")} title="Hand this work to a coding crew">Crew</button>
            <button type="button" className={`ws-tool${focus ? " on" : ""}`} aria-pressed={focus} onClick={() => setFocus((v) => !v)} title="Focus mode (Ctrl+Shift+F)">Focus</button>
          </div>
          {session.state === "running" && <button className="ghost small pause-btn" onClick={pause} title="Stop this turn and keep the session where it is">Pause</button>}
          {paused && session.state !== "running" && <button className="primary small" onClick={resume} title="Ask the agent to carry on">Resume</button>}
          <DiffCounter changes={changes} onOpen={() => setFullReview(true)} />
          <ModelSwitcher session={session} openSignal={modelSignal} />
          {session.cwd && (
            <button className={`ghost small ws-icon-btn${terminal ? " on" : ""}`} onClick={() => setTerminal((t) => !t)} title="Terminal (Ctrl+`)">
              <Icon.Terminal size={14} aria-hidden />
              <span>Terminal</span>
            </button>
          )}
          <button className={`ghost small ws-icon-btn panel-toggle${panel ? " on" : ""}`} aria-pressed={panel} onClick={() => setPanel(!panel)} title="Changes, preview, plan, rules, files and usage">
            <Icon.PanelRight size={14} aria-hidden />
            <span>Panel</span>
          </button>
          <div className="ws-more-host" ref={moreRef}>
            <button
              type="button"
              className={`ghost small ws-more-btn${moreOpen ? " on" : ""}`}
              aria-expanded={moreOpen}
              aria-haspopup="menu"
              aria-label="Session tools and view options"
              title="More session tools (Side chat, Ask agent, Crew, Focus, Density)"
              onClick={() => setMoreOpen((v) => !v)}
            >
              <Icon.MoreHorizontal size={16} aria-hidden />
            </button>
            {moreOpen && (
              <div className="ag-popover ws-more-menu" role="menu" aria-label="Session tools">
                {session.cwd && <div className="ws-more-path mono" title={session.cwd}>{session.cwd}</div>}
                <div className="ws-more-meta">
                  <span className="quiet">{profile?.name ?? "Agent"}</span>
                  <ContextXray session={session} onHandoff={profile ? () => { setMoreOpen(false); const note = handoffNote(rows ?? [], rows ? latestTodos(rows) : null, []); void createSession(profile.id, `${session.title || "Session"} (fresh)`, session.cwd ?? undefined).then((t) => { void markCodeThreads([t]).catch(() => undefined); editDraft(t, note); onOpen(t); }); } : undefined} />
                </div>
                <div className="ws-more-divider" />
                <button type="button" role="menuitem" className={side ? "on" : ""} onClick={() => { setMoreOpen(false); setSide((v) => !v); }}>
                  <span>Side chat</span><kbd>Ctrl ;</kbd>
                </button>
                <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); setDelegate("ask"); }}>
                  <span>Ask another agent…</span>
                </button>
                <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); setDelegate("crew"); }}>
                  <span>Hand to coding crew…</span>
                </button>
                <button type="button" role="menuitem" className={focus ? "on" : ""} onClick={() => { setMoreOpen(false); setFocus((v) => !v); }}>
                  <span>{focus ? "Exit focus mode" : "Focus mode"}</span><kbd>Ctrl⇧F</kbd>
                </button>
                <div className="ws-more-divider" />
                <div className="ws-more-section">
                  <span className="ws-more-label">Transcript detail</span>
                  <div ref={viewModeSeg.containerRef} className="segmented view-modes elastic-host" role="radiogroup" aria-label="Transcript detail">
                    <i ref={viewModeSeg.pillRef} className="elastic-pill" aria-hidden />
                    {VIEW_MODES.map((m) => <button key={m.id} role="radio" aria-checked={viewMode === m.id} className={viewMode === m.id ? "on" : ""} onClick={() => setViewMode(m.id)}>{m.label}</button>)}
                  </div>
                </div>
                <div className="ws-more-tools">
                  <SessionTools session={session} devUrl={preview ?? devUrlList[0] ?? null} onSend={(t) => { setMoreOpen(false); sendNow(t); }} />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="ws-main">
      <div className={`ws-body${panel ? "" : " panel-closed"}`}>
        {view === "spec" ? <SpecFlowView session={session} composer={composerEl} /> : <div className="transcript-wrap">
        <div className="transcript" ref={scroller}>
          {rows && <PlanBoard rows={rows} />}
          {hiddenCount > 0 && (
            <div className="transcript-more-wrap">
              <button type="button" className="ghost small transcript-more-btn" onClick={() => expandWindow(WINDOW_STEP_ITEMS)}>
                Show earlier ({hiddenCount} more {hiddenCount === 1 ? "item" : "items"})
              </button>
              {hiddenCount > WINDOW_STEP_ITEMS && (
                <button type="button" className="link" onClick={() => expandWindow(hiddenCount)}>Show all</button>
              )}
            </div>
          )}
          {visibleItems.map((item, index) => {
            const isTurn = item.kind === "row" && item.row.kind === "turn";
            const needsSession = isTurn || (item.kind === "row" && item.row.kind === "ask");
            return (
              <TranscriptItem
                key={item.kind === "row" ? item.row.id : item.id}
                item={item}
                profile={profile?.name ?? "Agent"}
                session={needsSession ? session : null}
                threadId={session.threadId}
                cwd={session.cwd}
                rows={isTurn ? (rows ?? NO_ROWS) : NO_ROWS}
                usage={isTurn ? threadUsage : null}
                recovered={recovered}
                live={session.state === "running" && !hasLive && index === visibleItems.length - 1}
              />
            );
          })}
          {showThinking && <ThinkingRow running startedAt={thinkingStartedAt} />}
          <LiveStreamBubble threadId={session.threadId} agentName={profile?.name ?? "Agent"} scrollerRef={scroller} />
          {!rows && <Skeleton label="Loading the session" lines={6} />}
          {settled && session.cwd && (
            <WorkReceipt
              session={session}
              profile={profile}
              rows={rows ?? []}
              files={changes.view?.files.map((file) => file.path) ?? []}
              tests={verifiedTests(session.threadId, opsNow) ?? tests}
              cost={threadUsage?.cost ?? null}
              onOpenDiff={changes.view?.files.length ? () => setFullReview(true) : undefined}
            />
          )}
          {settled && session.cwd && (
            <ReviewCard cwd={session.cwd} bot={session.profileId} title={session.title || "Changes from Kerr"} changes={changes} tests={verifiedTests(session.threadId, opsNow) ?? tests}
              onReview={() => setFullReview(true)} onSend={sendNow} onCommitted={() => afterCommit(session.threadId)} />
          )}
          {settled && <BeforeAfter threadId={session.threadId} />}
          {settled && <NextSteps code={Boolean(session.cwd)} onSend={sendNow} onModel={() => setModelSignal((n) => n + 1)} />}
          <div ref={end} />
          {scrolledUp && (
            <div className="jump-live-wrap">
              <div className="jump-live-pill">
                <button type="button" className="jump-turn-btn" onClick={() => jumpTurn(-1)} title="Previous turn">↑ Prev</button>
                <button type="button" className="jump-turn-btn" onClick={() => jumpTurn(1)} title="Next turn">↓ Next</button>
                <button type="button" className="primary small jump-bottom-btn" onClick={jumpBottom}>
                  {session.state === "running" || hasLive ? "Jump to live ↓" : "Jump to latest ↓"}
                </button>
              </div>
            </div>
          )}
          {composerEl}
        </div>
        <TranscriptMap items={visibleItems} scroller={scroller} />
        {session.cwd && <CheckpointRail items={visibleItems} checkpoints={changes.view?.checkpoints ?? []} scroller={scroller} current={changes.from} onPick={(hash) => { changes.setFrom(hash); setTab("changes"); }} />}
        </div>}
        {panel && <aside className="context">
          <div ref={panelTabs.containerRef} className="tabs elastic-host panel-groups" role="tablist" aria-label="Panel">
            <i ref={panelTabs.pillRef} className="elastic-pill" aria-hidden />
            {PANEL_GROUPS.map((g) => (
              <button key={g.id} role="tab" aria-selected={groupOf(tab) === g.id} className={groupOf(tab) === g.id ? "on" : ""} onClick={() => { if (groupOf(tab) !== g.id) setTab(g.tabs[0]!.id); }}>{g.label}</button>
            ))}
            {window.ogb?.kerrWin && POPOUT.has(tab) && <button className="popout-btn" title="Pop this panel out into its own window" aria-label="Pop out" onClick={() => void window.ogb?.kerrWin?.popout(tab, session.threadId)}><Icon.ExternalLink size={14} aria-hidden /></button>}
          </div>
          {PANEL_GROUPS.find((g) => g.id === groupOf(tab))!.tabs.length > 1 && (
            <div className="panel-subtabs" role="tablist" aria-label="Section">
              {PANEL_GROUPS.find((g) => g.id === groupOf(tab))!.tabs.map((t) => (
                <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>{t.label}</button>
              ))}
            </div>
          )}
          <div key={tab} className="tab-body choreo-reveal">
            {tab === "changes" ? (
              <>
                <Changes session={session} changes={changes} onToggleFull={() => setFullReview(true)} />
                <ShipBar session={session} />
              </>
            ) : tab === "peek" ? (
              <ErrorBoundary label="Side Peek">
                <SidePeekSlot
                  currentThreadId={session.threadId}
                  peekThreadId={peekThreadId}
                  onPick={(id) => onSetPeek?.(id)}
                  onSwap={(targetId) => {
                    onSetPeek?.(session.threadId);
                    onOpen(targetId);
                  }}
                />
              </ErrorBoundary>
            ) : tab === "map" ? (
              session.cwd ? <Constellation changes={changes} /> : <p className="quiet">This session has no folder. The map shows for sessions that run in a project.</p>
            ) : tab === "preview" ? (
              <>
                {preview && canShoot() && (
                  <div className="shot-bar">
                    <span className="quiet">Before/after</span>
                    <button className="link" onClick={() => void shootPreview(session.threadId, "before").then((ok) => toast(ok ? "Took the before shot" : "Couldn't take a shot"))}>Shoot before</button>
                    <button className="link" onClick={() => void shootPreview(session.threadId, "after").then((ok) => toast(ok ? "Took the after shot. The slider shows under the review card." : "Couldn't take a shot"))}>Shoot after</button>
                  </div>
                )}
                <PreviewPane key={session.threadId} url={preview} setUrl={setPreview} suggested={devUrlList} />
              </>
            ) : tab === "rules" ? (
              <RulesPane cwd={session.cwd} />
            ) : tab === "plan" ? (
              <PlanPane session={session} />
            ) : tab === "files" ? (
              session.cwd ? (
                <div className="files-pane">
                  <button className="ghost files-quick" onClick={() => setQuickOpen(true)} title="Open a file by name (Ctrl+Alt+P)">Open file…</button>
                  <FilesTree cwd={session.cwd} current={file} onOpen={setFile} />
                </div>
              ) : <p className="quiet">This session has no folder. Files show for sessions that run in a project.</p>
            ) : tab === "usage" ? (
              <UsagePane session={session} rows={rows ?? []} agent={profile?.name ?? "Agent"} usage={threadUsage} />
            ) : tab === "branches" ? (
              session.cwd ? <BranchMapSlot cwd={session.cwd} onOpen={onOpen} /> : <p className="quiet">This session has no folder. The branch map shows for sessions in a git project.</p>
            ) : tab === "atlas" ? (
              session.cwd ? <Atlas cwd={session.cwd} /> : <p className="quiet">This session has no folder. The atlas shows for sessions in a git project.</p>
            ) : (
              null
            )}
          </div>
        </aside>}
      </div>
      {delegate && <DelegateSlot kind={delegate} session={session} rows={rows ?? []} onClose={() => setDelegate(null)} onStarted={(id) => { setDelegate(null); onOpenJob?.(id); }} />}
      {side && <SideChat key={session.threadId} session={session} profile={profile} onClose={() => setSide(false)} />}
      {terminal && session.cwd && (
        <ErrorBoundary label="Terminal">
          <TerminalPanel key={session.threadId} cwd={session.cwd} onClose={() => setTerminal(false)} onUrls={setDevUrlList} onPreview={(url) => { setPreview(url); setTab("preview"); }} />
        </ErrorBoundary>
      )}
      </div>
      {file && session.cwd && (
        <ErrorBoundary label="File Viewer">
          <FileView key={session.threadId} cwd={session.cwd} path={file} onPick={setFile} onClose={() => setFile(null)} />
        </ErrorBoundary>
      )}
      {quickOpen && session.cwd && <QuickOpen cwd={session.cwd} onClose={() => setQuickOpen(false)} onPick={(path) => { setQuickOpen(false); setFile(path); }} />}
      {fullReview && (
        <div className="review-full" role="dialog" aria-label="Review changes" onKeyDown={(e) => { if (e.key === "Escape") setFullReview(false); }}>
          <Changes session={session} changes={changes} full onToggleFull={() => setFullReview(false)} />
        </div>
      )}
    </section>
  );
}

function AskCard({ row, session }: { row: Extract<Row, { kind: "ask" }>; session: Session }) {
  const [busy, setBusy] = useState(false);
  const outgoing = row.question || row.resolved ? null : connectorPreview(row.tool, row.summary ?? "");
  const [reviewedHash, setReviewedHash] = useState(outgoing?.payloadHash ?? null);
  const payloadChanged = Boolean(outgoing && reviewedHash !== outgoing.payloadHash);
  const [error, setError] = useState<string | null>(null);
  const answer = async (behavior: "allow" | "deny" | "answer", options: { always?: boolean; message?: string } = {}) => {
    setBusy(true);
    setError(null);
    try { await respond(session.profileId, session.threadId, row.requestId, behavior, options); } catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(false); }
  };
  const risky = !row.resolved && !row.question && (isRiskyAsk(row.tool, row.summary) || riskyBlast(row.tool, row.summary ?? "", session.cwd));
  return (
    <div className={`ask${row.resolved ? " done" : ""}${risky ? " risky" : ""}`}>
      <div className="ask-rail" aria-hidden />
      <div className="ask-head">
        <strong>{row.question ? "Question" : `Allow ${row.tool}?`}</strong>
        {row.resolved ? <span className="ask-status done">{row.resolved}</span> : !row.question && <span className={`ask-status${risky ? " risky" : ""}`}>{risky ? "Elevated risk" : "Needs approval"}</span>}
      </div>
      {row.summary && <pre>{row.summary}</pre>}
      {!row.resolved && !row.question && <BlastView tool={row.tool} summary={row.summary ?? ""} cwd={session.cwd} />}
      {!row.resolved && !row.question && <Explain tool={row.tool} summary={row.summary ?? ""} />}
      {outgoing && (
        <div className="outgoing" role="group" aria-label="Outgoing data">
          <strong>Review outgoing fields</strong>
          <dl>
            <dt>Destination</dt><dd>{outgoing.destination}</dd>
            <dt>Route</dt><dd>{transportLabel(outgoing)}</dd>
            <dt>Included</dt><dd>{outgoing.fields ? (outgoing.fields.length ? outgoing.fields.map((f) => <span key={f.name} className="outgoing-field"><code>{f.name}</code> {f.preview}</span>) : "No fields") : "Kerr can't read this payload's fields. Only allow it if the summary above says enough."}</dd>
          </dl>
          {payloadChanged && <p className="error" role="alert">The payload changed after you looked at it. <button type="button" className="link" onClick={() => setReviewedHash(outgoing.payloadHash)}>I've reviewed the new fields</button></p>}
        </div>
      )}
      {!row.resolved && (
        <div className="ask-actions">
          {row.question && row.choices.length
            ? row.choices.map((choice) => <button key={choice} className="ghost" disabled={busy} onClick={() => void answer("answer", { message: choice })}>{choice}</button>)
            : (
              <>
                {isRiskyAsk(row.tool, row.summary) || riskyBlast(row.tool, row.summary ?? "", session.cwd)
                  ? <HoldButton className="primary small risky" disabled={busy || payloadChanged} onConfirm={() => void answer("allow")}>Hold to allow</HoldButton>
                  : <button className="primary small" disabled={busy || payloadChanged} onClick={() => void answer("allow")}>Allow once</button>}
                {row.allowSession && <button className="ghost" disabled={busy || payloadChanged} onClick={() => void answer("allow", { always: true })}>Allow for this session</button>}
                <button className="ghost danger-inline" disabled={busy} onClick={() => void answer("deny")}>Deny</button>
              </>
            )}
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

function PlanPane({ session }: { session: Session }) {
  const rows = useKerr((s) => s.rows[session.threadId]);
  const todos = latestTodos(rows ?? []);
  if (!todos) return <p className="quiet">The agent's to-do list shows here once it writes one.</p>;
  const done = todos.filter((t) => t.status === "completed").length;
  return (
    <div className="todos">
      <p className="quiet">{done} of {todos.length} done</p>
      <ul>
        {todos.map((t, i) => <li key={i} className={t.status}><i aria-hidden />{t.content}</li>)}
      </ul>
    </div>
  );
}

const TranscriptItem = memo(function TranscriptItem({ item, profile, session, threadId, cwd, rows, usage, recovered, live = false }: { item: Item; profile: string; session: Session | null; threadId: string; cwd: string | null; rows: readonly Row[]; usage: ThreadUsage | null; recovered: ReadonlySet<string>; live?: boolean }) {
  if (item.kind === "row" && item.row.kind === "turn" && session) return <TurnFoot row={item.row} rows={rows} usage={usage} session={session} />;
  if (item.kind === "row") return <TranscriptRow row={item.row} profile={profile} session={session} threadId={threadId} cwd={cwd} open={item.open} recovered={recovered} />;
  return (
    <details className="tool group">
      <summary>
        <i className={item.running || live ? "state running" : item.failed ? "state failed" : "state idle"} aria-hidden />
        {workedFor(item.seconds, item.running > 0 || live)} · {item.tools.length} steps <span>{toolsLabel(item.tools)}{item.failed ? ` · ${item.failed} failed` : ""}</span>
      </summary>
      <div className="tool-list">
        {item.tools.length > 1 && <Replay tools={item.tools} />}
        {item.tools.map((t) => <TranscriptRow key={t.id} row={t} profile={profile} session={session} threadId={threadId} cwd={cwd} recovered={recovered} />)}
      </div>
    </details>
  );
});

function TurnFoot({ row, rows, usage, session }: { row: Extract<Row, { kind: "turn" }>; rows: readonly Row[]; usage: ThreadUsage | null; session: Session }) {
  const [copied, setCopied] = useState(false);
  const reply = replyBefore(rows, row.id);
  const line = turnFooter(row.id, usage?.turns ?? []);
  const turns = rows.filter((r) => r.kind === "turn");
  const latest = turns[turns.length - 1]?.id === row.id && session.state !== "running";
  const asked = latest ? askedBefore(rows, row.id) : null;
  return (
    <div className={`checkpoint turn-foot${row.ok ? "" : " failed"}`}>
      <span>{row.ok ? line ?? "Turn complete" : `Turn failed${line ? ` · ${line}` : ""}`}</span>
      {reply && <button className="link" onClick={() => { void copyText(reply).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => toast("Could not copy", { tone: "error" })); }}>{copied ? "Copied" : "Copy"}</button>}
      {asked && <button className="link" title="Send the same message again" onClick={() => void send(session.profileId, session.threadId, asked).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "error" }))}>Retry</button>}
      {asked && <button className="link" title="Pick another model, then send it again" onClick={() => { editDraft(session.threadId, asked); window.dispatchEvent(new Event(OPEN_MODEL_EVENT)); }}>Retry on another model</button>}
    </div>
  );
}

function askedBefore(rows: readonly Row[], turnId: string): string | null {
  const at = rows.findIndex((r) => r.id === turnId);
  for (let i = at - 1; i >= 0; i--) { const r = rows[i]!; if (r.kind === "turn") return null; if (r.kind === "user") return r.text; }
  return null;
}

function TranscriptRow({ row, profile, session, threadId, cwd, open, recovered }: { row: Row; profile: string; session: Session | null; threadId: string; cwd: string | null; open?: boolean; recovered?: ReadonlySet<string> }) {
  const [copied, setCopied] = useState(false);
  if (row.kind === "ask" && session) return <AskCard row={row} session={session} />;
  if (row.kind === "tool") {
    const file = toolFilePath(row.tool.input, cwd);
    return (
      <details data-row={row.id} className={`tool${row.tool.done && row.tool.ok === false ? (recovered?.has(row.id) ? " recovered" : ` failed${Date.now() - row.at < 8000 ? " fresh" : ""}`) : ""}`} open={open}>
        <summary>
          <i className={row.tool.done ? (row.tool.ok ? "state idle" : "state failed") : "state running"} aria-hidden />
          {row.tool.title} <span>{row.tool.summary}</span>
          {file && <button className="link open-file" title={`Open ${file}`} onClick={(e) => { e.preventDefault(); requestOpenFile(file); }}>Open</button>}
        </summary>
        <pre>{row.tool.input}</pre>
      </details>
    );
  }
  if (row.kind === "turn") return <div className="checkpoint">{row.ok ? "Turn complete" : "Turn failed"}</div>;
  if (row.kind === "ask") return null;

  const shown = row.kind === "user" ? splitAttachments(row.text) : { text: row.text, files: [] };
  return (
    <div className={`msg ${row.kind}`} data-row={row.id}>
      <h3>{row.kind === "user" ? "You" : profile}</h3>
      <div className="md"><Markdown text={shown.text} /></div>
      {shown.files.length > 0 && <div className="msg-files">{shown.files.map((f, i) => <span key={i} className="chip">{f.kind === "image" ? <Icon.Image size={12} aria-hidden /> : <Icon.Paperclip size={12} aria-hidden />} {f.name}</span>)}</div>}
      {row.kind === "agent" && shown.text.trim() && (
        <div className="msg-tools">
          <button type="button" className="link" onClick={() => { void copyText(shown.text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => toast("Could not copy", { tone: "error" })); }}>{copied ? "Copied" : "Copy"}</button>
        </div>
      )}
      {row.kind === "user" && shown.text.trim() && (
        <div className="msg-tools">
          <button className="link" title="Put this back in the box to change and send again" onClick={() => editDraft(threadId, shown.text)}>Edit</button>
          <button className="link" title="Keep this as one of your starters on New session" onClick={() => {
            const label = titleFrom(shown.text);
            const saved = saveStarter(label, shown.text);
            const id = saved[saved.length - 1]?.id;
            toast(`Saved "${label}" to your starters`, id ? { action: { label: "Undo", run: () => removeStarter(id) } } : {});
          }}>Save as starter</button>
        </div>
      )}
    </div>
  );
}
