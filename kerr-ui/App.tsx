import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { brainNodes } from "./brain-nodes";
import { useWindowChrome, WindowControls } from "./WindowControls";
import { useKerrDictation } from "./dictation";
import { Waveform } from "./Waveform";
import { HoldButton } from "./HoldButton";
import { DayScrubber, deriveBrainReplayState, type ReplayEventItem } from "./DayScrubber";
import {
  ACTIVE_JOB_EVENT,
  createActiveJobLoader,
  getJob,
  readActiveJobId,
  readJobViewState,
  resolveOrCreateJob,
  saveJobViewState,
  setActiveJobId,
  type JobRecord,
} from "./jobs-client";
import { nextNavigationGeneration, type ThreadSelectionTarget } from "@/lib/composer-binding";
import { BootSequence, bootDue } from "./BootSequence";
import { addSample, loadSamples, sampleOf, saveSamples, type Sample } from "./activity-history";
import { isRiskyAsk } from "./liveliness";
import { Toasts, toast } from "./Toasts";
import { AskBox, type FailedSendNotice } from "./AskBox";
import { classifyPromptComplexity, reportAgentOutcome } from "./complexity-router";
import { SetupCard } from "./SetupCard";
import { ErrorWithFix, FIX_EVENT, Hint, InboxPanel, inboxItems, loadFinished, saveFinished, ShortcutsSheet, type Finished, type InboxItem } from "./UxPanels";
import { applyDisplay, DISPLAY_EVENT, loadDisplay, stepScale, updateDisplay, type Display } from "./display";
import { useDialog } from "./use-dialog";
import { folderName, isAgentFolder, plainStatus, STARTERS, titleFrom, type Fix, type Route, type Starter } from "./ux";
import { hasSavedDraft, SAVED_DRAFT_EVENT, setPendingDraft } from "./drafts";
import { accessLabel, awayDigest, modelInfo, myStarters, projectPrefs, removeStarter, type Away } from "./ux-more";
import { AwayCard, TAKE_TOUR_EVENT, Tour, tourDue, useInstances } from "./UxMore";
import { CHOOSE_PROJECT_EVENT } from "./changes-copy";
import { decisionQueue, type Decision } from "./decisions";
import { ADD_API_KEY_EVENT } from "./api-keys";
const AddApiKey = lazy(() => import("./AddApiKey").then((m) => ({ default: m.AddApiKey })));
import { agentHealth, BriefingCard, DynamicIsland, OPEN_WORK_EVENT, PHONE_SETTINGS_EVENT, PlanGauges, SessionHealth, useOps } from "./boot-widgets";
import { acceptMemoryHandoff, fetchMemoryBriefing, loadMemoryStatus, type MemoryHandoffItem, type MemoryStatus } from "./ai-memory-client";
import { buildBrainRadar, deriveSynapses, missionRecipients, smartRouteAsk, type MissionTrack, type PlanRateEntry, type RadarAction } from "./brain-smart";
import { recordMission } from "./missions";
import { BrainMemoryDrawer, BrainNodeDrawer, BrainRadar, MemoryNeighborhood, type BrainMemoryItem } from "./BrainPanels";
import { chime, setSounds, setTheme, soundsOn, theme as currentTheme, THEMES, type ThemeId } from "./look";
import { welcomeDue } from "./welcome-state";
import { opsState, saveQueue, setHandoff, startOps } from "./ops-driver";
import { briefing, chiefPlanPrompt, FROM_CHATS_EVENT, fromChatsPrompt, routeModel, type Briefing } from "./ops";
import { requestOpenChat, startRehearsedChat } from "./chats-client";
import { requestResumeChatDraft, useLatestChatDraft } from "./chat-drafts";
import { subscribeJobs } from "./crew-driver";
import { startApprover } from "./approver";
import { settingsRequest, type KerrSettingsPage } from "./app-settings-pages";
import { isMausStoreMounted, LazyStoreHost } from "./LazyStoreHost";
import { onTrimMemory, registerMausStoreCheck, reportWarmTabs, trimMemoryNow } from "./perf-health";
import { loadChain, record as recordChain, subscribeTeamEdges, watchAsks, watchHandoffs, type ChainEntry, type TeamEdge } from "./chain";
import type { Job } from "./crew-engine";
import { AgentsTab, AppSettings, Brain, ChatsTab, LazyCodeShell, LazyDayRecap, LazyMissionControl, LazyOperatingBrief, LazyPracticeWorkspace, LazyUsageEvidence, LazyVoiceDock, LazyWelcome, LazyWorkPanel, preloadTab } from "./lazy-tabs";
import { agentSpeedsNow } from "./agent-speeds";
import { connect, createSession, interrupt, latestTodos, loadModels, onAsk, onTurnDone, openSession, refresh, refreshThread, respond, rowsOf, send, setActiveThread, switchModel, takeAskAhead, useKerr, warmAskAhead, type Profile, type Session } from "./client";
import { CODE_THREADS_EVENT, createScratchProject, importEnginesOnFirstRun, isolatedCodeFolder, loadCodeThreads, loadOrg, markCodeThreads, seedCodeThreads, type CodeThreadsReply } from "./org-client";
import type { OrgState } from "./org-view";
import { isCodeSession, seedList, type CodeThreadState } from "./code-sessions";
import * as Icon from "./Icons";
import { Empty, Skeleton } from "./EmptyState";
import { ErrorBoundary } from "./ErrorBoundary";
import { useElasticPill } from "./motion";
import { FOCUSABLE_SELECTOR, nextTabIndex } from "./a11y";
import { displayName } from "@/lib/display-name";
import { MenuSelect } from "./MenuSelect";
import { OPEN_SETTINGS_EVENT, StarterCard } from "./StarterTeams";
import type { ContextSource, SourceDestination } from "./operating-brief";
import { linkedSources } from "./memory-neighborhood";
import { requestProjectPortfolio } from "./project-portfolio";
import { requestArtifactSource } from "./artifact-source";

const FIND_EVENT = "kerr:find-moment";

function scheduleIdle(run: () => void, fallbackMs = 350): () => void {
  let cancelled = false;
  let idleId = 0;
  const timer = window.setTimeout(() => {
    if (cancelled) return;
    if (typeof window.requestIdleCallback === "function") {
      idleId = window.requestIdleCallback(() => { if (!cancelled) run(); }, { timeout: 1_200 });
    } else {
      run();
    }
  }, fallbackMs);
  return () => {
    cancelled = true;
    window.clearTimeout(timer);
    if (idleId && typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idleId);
  };
}

type View = "brain" | "agents" | "chats" | "code" | "settings";
const TABS: { id: View; label: string }[] = [
  { id: "brain", label: "Brain" },
  { id: "agents", label: "Agents" },
  { id: "chats", label: "Chats" },
  { id: "code", label: "Code" },
];
const STATE_LABEL: Record<Session["state"], string> = { running: "Running", "needs-you": "Needs you", idle: "Idle", failed: "Failed" };
const RESUME_KEY = "kerr.resume";
function resumeState(): { view: View; active: string | null } {
  try {
    const r = JSON.parse(localStorage.getItem(RESUME_KEY) ?? "null") as { view?: string; active?: string | null } | null;
    const view = (["brain", "agents", "chats", "code"] as const).find((v) => v === r?.view) ?? "brain";
    return { view, active: typeof r?.active === "string" ? r.active : null };
  } catch { return { view: "brain", active: null }; }
}
/** The project and agent last used in Code: cached by reference so AskBox useMemo isn't busted every render. */
let lastCodeCache: { cwd: string | null; profileId: string | null } = { cwd: null, profileId: null };
function lastCode(): { cwd: string | null; profileId: string | null } {
  try {
    const cwd = localStorage.getItem("kerr.lastProject") || null;
    const profileId = localStorage.getItem("kerr.lastCodeAgent") || null;
    if (lastCodeCache.cwd !== cwd || lastCodeCache.profileId !== profileId) {
      lastCodeCache = { cwd, profileId };
    }
    return lastCodeCache;
  } catch {
    return lastCodeCache;
  }
}
const SEEN_KEY = "kerr.lastSeen";
const BRIEF_KEY = "kerr.briefedOn";
const AWAY_MS = 60 * 60_000;
const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

export function App() {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      const tab = target?.closest<HTMLElement>('[role="tab"]');
      const list = tab?.closest<HTMLElement>('[role="tablist"]');
      if (tab && list) {
        const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]:not([disabled]):not([aria-disabled="true"])')];
        const next = nextTabIndex(tabs.indexOf(tab), tabs.length, event.key);
        if (next !== null) {
          event.preventDefault();
          tabs[next]?.focus();
          tabs[next]?.click();
          return;
        }
      }
      if (event.key !== "Tab") return;
      const dialogs = [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].filter((el) => el.offsetParent !== null);
      const dialog = dialogs.at(-1);
      if (!dialog) return;
      const focusables = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter((el) => el.offsetParent !== null);
      if (!focusables.length) { event.preventDefault(); return; }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const profiles = useKerr((s) => s.profiles);
  const profileById = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);
  const sessions = useKerr((s) => s.sessions);
  const connected = useKerr((s) => s.connected);
  const loaded = useKerr((s) => s.loaded);
  const error = useKerr((s) => s.error);
  // Pick up where you left off: the tab and session open when Kerr last closed.
  const [view, setView] = useState<View>(() => resumeState().view);
  // Stop rendering a hidden Brain: Brain only mounts when view === "brain", reclaiming GPU/CPU/heap on other tabs.
  // Keep the active non-Brain tab + 1 most recent background tab warm for instant back-and-forth flipping.
  const [kept, setKept] = useState<ReadonlySet<View>>(() => new Set([view]));
  const tabTouchedRef = useRef<Map<View, number>>(new Map([[view, Date.now()]]));
  useEffect(() => {
    tabTouchedRef.current.set(view, Date.now());
    setKept((k) => (k.has(view) ? k : new Set([...k, view])));
  }, [view]);
  useEffect(() => {
    registerMausStoreCheck(isMausStoreMounted);
  }, []);
  useEffect(() => {
    reportWarmTabs([...kept].filter((t) => t !== "settings"));
  }, [kept]);
  useEffect(() => {
    const TAB_IDLE_MS = 90_000;
    const sweep = (aggressive: boolean) => {
      const now = Date.now();
      setKept((prev) => {
        if (prev.size <= 1) return prev;
        // Keep the active tab; in normal sweeps also keep the single most-recently-visited other tab warm.
        const others = [...prev]
          .filter((t) => t !== view && t !== "settings")
          .sort((a, b) => (tabTouchedRef.current.get(b) ?? 0) - (tabTouchedRef.current.get(a) ?? 0));
        const next = new Set<View>([view]);
        for (let i = 0; i < others.length; i++) {
          const tab = others[i]!;
          const age = now - (tabTouchedRef.current.get(tab) ?? 0);
          // Protect a warm Code tab if an interactive terminal is still mounted inside it.
          const hasLiveTerminal = tab === "code" && Boolean(document.querySelector(".term-pane"));
          if (hasLiveTerminal || (!aggressive && i === 0 && age < TAB_IDLE_MS)) {
            next.add(tab);
          }
        }
        return next.size === prev.size ? prev : next;
      });
    };
    const timer = window.setInterval(() => { if (!document.hidden) sweep(false); }, 30_000);
    const offTrim = onTrimMemory(() => sweep(true));
    // Also listen for Electron minimize/tray background memory trim notifications if present.
    const trimListener = () => { trimMemoryNow(); };
    window.addEventListener("kerr:trim-memory", trimListener);
    return () => {
      window.clearInterval(timer);
      offTrim();
      window.removeEventListener("kerr:trim-memory", trimListener);
    };
  }, [view]);
  const [active, setActive] = useState<string | null>(() => resumeState().active);
  useEffect(() => {
    setActiveThread(active);
    if (active) void openSession(active);
  }, [active]);
  useEffect(() => { try { localStorage.setItem(RESUME_KEY, JSON.stringify({ view: view === "settings" ? "brain" : view, active })); } catch { /* this session only */ } }, [view, active]);
  const [codeSettings, setCodeSettings] = useState(false);
  const [peekThreadId, setPeekThreadId] = useState<string | null>(null);
  const [peekSignal, setPeekSignal] = useState(0);
  const [activeJob, setActiveJob] = useState<string | null>(null);
  const [crewJobs, setCrewJobs] = useState<Job[]>([]);
  useEffect(() => subscribeJobs(setCrewJobs), []);
  const crewJob = crewJobs.find((j) => j.id === activeJob) ?? null;
  const [previous, setPrevious] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [newOpen, setNewOpen] = useState<false | { cwd?: string; starter?: Starter }>(false);
  const [settingsAt, setSettingsAt] = useState<{ page: KerrSettingsPage; anchor?: string }>({ page: "ai" });
  const lastViewRef = useRef<Exclude<View, "settings">>(view === "settings" ? "brain" : view);
  useEffect(() => { if (view !== "settings") lastViewRef.current = view; }, [view]);
  const openSettings = useCallback((page: KerrSettingsPage, anchor?: string) => { setSettingsAt({ page, anchor }); setView("settings"); }, []);
  // The desktop menu's Settings item.
  useEffect(() => window.ogb?.onOpenAppSettings?.((section) => {
    const target = settingsRequest((section ?? "ai") as Parameters<typeof settingsRequest>[0]);
    openSettings(target.page, target.anchor);
  }), [openSettings]);
  // The 3D Brain needs room for its labels; below about 1200 px it shows the flat layout unless you pick 3D yourself.
  const [brainPick, setBrainMode] = useState<"3d" | "2d" | null>(() => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "2d" : null));
  const narrowBrain = useMediaQuery("(max-width: 1199px)");
  // The side panel folds away below 1100 px (kerr.css); the Brain's cards follow it.
  const sideHidden = useMediaQuery("(max-width: 1100px)");
  const brainMode: "3d" | "2d" = brainPick ?? (narrowBrain ? "2d" : "3d");

  useEffect(() => connect(), []);
  // Defer background ops & first-run engine import into an idle slice so Frame 1 belongs 100% to UI + /api/bots + SSE.
  useEffect(() => {
    let stopOps: (() => void) | null = null;
    const cancel = scheduleIdle(() => { stopOps = startOps(); }, 300);
    return () => { cancel(); stopOps?.(); };
  }, []);
  const ops = useOps();
  const [workOpen, setWorkOpen] = useState<false | "queue" | "goals" | "charters" | "ops" | "bundles" | "regressions" | "routines" | "github" | "bench" | "commands" | "memory" | "rules" | "look" | "duel" | "desktops" | "packs" | "radar" | "artifacts" | "spec" | "research" | "improve" | "pools" | "capture" | "debug" | "selective" | "delegation" | "quiet">(false);
  const [workRecord, setWorkRecord] = useState<string>();
  const [founderDialog, setFounderDialog] = useState<"brief" | "usage" | "practice" | null>(null);
  const [briefSelection, setBriefSelection] = useState<string | null>(null);
  const [experimentsRequest, setExperimentsRequest] = useState(0);
  const [workbenchRequest, setWorkbenchRequest] = useState(0);
  const [contextSources, setContextSources] = useState<ContextSource[]>([]);
  const [brainDraft, setBrainDraft] = useState<{ text: string; id: number } | null>(null);
  const draftCount = useRef(0);
  const [voiceOpen, setVoiceOpen] = useState(false);
  useEffect(() => scheduleIdle(() => { void importEnginesOnFirstRun(); }, 600), []);
  // Warm the lightweight Code and Chats chunks after Frame 1 settles so Ctrl+3 / Ctrl+4 tab switches are instant.
  useEffect(() => scheduleIdle(() => { preloadTab("code"); preloadTab("chats"); }, 1_500), []);
  const rosterRef = useRef<Profile[]>([]);
  rosterRef.current = profiles;
  useEffect(() => { watchHandoffs(); watchAsks(); }, []);
  useEffect(() => { startApprover(() => rosterRef.current.map((p) => ({ id: p.id, name: p.name, section: p.section, chiefOfStaff: p.chief, threads: 0 }))); }, []);

  // Code lists only its own sessions; agent chats stay in Agents (Emilio, 2026-12-01). Cached so Code renders at once.
  const [codeState, setCodeState] = useState<CodeThreadState & { loaded: boolean }>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem("kerr.codeThreads") ?? "null") as CodeThreadsReply | null;
      if (raw) return { threads: new Set(raw.threads), root: raw.worktreeRoot, seeded: raw.seeded, loaded: false };
    } catch { /* storage unavailable */ }
    return { threads: new Set(), root: null, seeded: false, loaded: false };
  });
  useEffect(() => {
    const apply = (event: Event) => {
      const r = (event as CustomEvent<CodeThreadsReply>).detail;
      setCodeState({ threads: new Set(r.threads), root: r.worktreeRoot, seeded: r.seeded, loaded: true });
      try { localStorage.setItem("kerr.codeThreads", JSON.stringify(r)); } catch { /* storage unavailable */ }
    };
    window.addEventListener(CODE_THREADS_EVENT, apply);
    void loadCodeThreads().catch(() => undefined);
    return () => window.removeEventListener(CODE_THREADS_EVENT, apply);
  }, []);
  useEffect(() => {
    if (codeState.loaded && !codeState.seeded && sessions.length) void seedCodeThreads(seedList(sessions)).catch(() => undefined);
  }, [codeState.loaded, codeState.seeded, sessions]);
  // Another window or an agent may have promoted a session: read the list again whenever Code is opened.
  useEffect(() => { if (view === "code") void loadCodeThreads().catch(() => undefined); }, [view]);
  const codeSessions = useMemo(() => sessions.filter((x) => isCodeSession(x, codeState)), [sessions, codeState]);
  const [agentFocus, setAgentFocus] = useState<(Omit<ThreadSelectionTarget, "agentId"> & { agentId: string | null }) | null>(null);
  const [linkedJob, setLinkedJob] = useState<JobRecord | null>(null);
  const [jobMenuOpen, setJobMenuOpen] = useState(false);
  const focusedThreadId = view === "code" ? active : agentFocus?.threadId ?? active;
  const activeJobLoader = useMemo(() => createActiveJobLoader(getJob), []);
  useEffect(() => {
    const syncId = () => {
      const stored = readActiveJobId();
      if (!stored) return;
      void activeJobLoader.load(stored, (fetched) => {
        if (!fetched) return;
        setLinkedJob(fetched);
        const saved = readJobViewState(fetched.id);
        const targetThread = saved?.threadId ?? fetched.threadId ?? null;
        if (targetThread && view === "code" && targetThread !== active) setActive(targetThread);
      });
    };
    syncId();
    window.addEventListener(ACTIVE_JOB_EVENT, syncId);
    return () => {
      activeJobLoader.cancel();
      window.removeEventListener(ACTIVE_JOB_EVENT, syncId);
    };
  }, [activeJobLoader, view, active]);
  useEffect(() => {
    if (!focusedThreadId) return;
    const sess = sessions.find((s) => s.threadId === focusedThreadId);
    if (!sess) return;
    let alive = true;
    void resolveOrCreateJob({
      title: sess.title || "Untitled session",
      threadId: sess.threadId,
      cwd: sess.cwd ?? undefined,
      workerId: sess.profileId,
      workerName: profileById.get(sess.profileId)?.name,
    }).then((job) => {
      if (!alive) return;
      setLinkedJob(job);
      setActiveJobId(job.id);
      saveJobViewState(job.id, {
        threadId: sess.threadId,
        artifactId: job.artifactId ?? null,
        revision: job.revision,
        unsentNotes: job.unsentNotes ?? "",
      });
    }, () => undefined);
    return () => { alive = false; };
  }, [focusedThreadId, sessions, profileById]);
  /** Opens any session where it lives: Code's in Code, an agent chat in Agents. */
  const openAnywhere = (threadId: string, meta?: { agentId?: string | null; project?: string | null; jobId?: string | null }) => {
    const known = sessions.find((x) => x.threadId === threadId);
    if (known && !isCodeSession(known, codeState)) {
      const generation = nextNavigationGeneration();
      setAgentFocus({
        generation,
        threadId,
        agentId: known.profileId ?? meta?.agentId ?? null,
        project: known.cwd ?? meta?.project ?? null,
        jobId: meta?.jobId ?? (linkedJob?.threadId === threadId ? linkedJob.id : readActiveJobId()),
        at: Date.now(),
      });
      setView("agents");
      return;
    }
    if (!known && meta?.agentId) {
      setAgentFocus({
        generation: nextNavigationGeneration(),
        threadId,
        agentId: meta.agentId,
        project: meta.project ?? null,
        jobId: meta.jobId ?? readActiveJobId(),
        at: Date.now(),
      });
      setView("agents");
      return;
    }
    openThread(threadId);
  };
  const openThread = (threadId: string) => {
    if (active && active !== threadId) setPrevious(active);
    setActive(threadId);
    setView("code");
  };
  const openBriefSource = (destination: SourceDestination) => {
    setFounderDialog(null);
    if ("threadId" in destination) {
      const known = sessions.find(session => session.threadId === destination.threadId);
      if (known) openAnywhere(destination.threadId, { agentId: known.profileId, project: known.cwd ?? null, jobId: linkedJob?.threadId === destination.threadId ? linkedJob.id : readActiveJobId() });
      else toast("That source is no longer available.", { tone: "error" });
    } else {
      setWorkRecord(destination.id);
      setWorkOpen(destination.drawer);
    }
  };
  const draftWithSource = (source: ContextSource) => {
    setFounderDialog(null);
    setWorkOpen(false);
    setView("brain");
    setContextSources(items => [source, ...items.filter(item => item.id !== source.id)].slice(0, 6));
    setBrainDraft({ id: ++draftCount.current, text: `Follow up on ${source.title}.` });
  };

  const keyDepsRef = useRef({ previous, settingsPage: settingsAt.page, view, active, codeSessions, openThread, openSettings });
  keyDepsRef.current = { previous, settingsPage: settingsAt.page, view, active, codeSessions, openThread, openSettings };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      } else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "n") {
        if (document.querySelector('[aria-modal="true"]')) return;
        event.preventDefault();
        if (keyDepsRef.current.view === "chats") {
          window.dispatchEvent(new Event("kerr:chats-new"));
        } else {
          setNewOpen({});
        }
      } else if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
        if (keyDepsRef.current.view !== "code" || typing(event.target) || document.querySelector('[aria-modal="true"]')) return;
        const list = keyDepsRef.current.codeSessions;
        if (list.length < 2) return;
        event.preventDefault();
        const cur = list.findIndex((s) => s.threadId === keyDepsRef.current.active);
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const nextIdx = cur === -1 ? 0 : (cur + delta + list.length) % list.length;
        keyDepsRef.current.openThread(list[nextIdx]!.threadId);
      } else if (event.ctrlKey && event.key === "Tab" && keyDepsRef.current.previous) {
        event.preventDefault();
        keyDepsRef.current.openThread(keyDepsRef.current.previous);
      } else if ((event.ctrlKey || event.metaKey) && event.key === ",") {
        event.preventDefault();
        keyDepsRef.current.openSettings(keyDepsRef.current.settingsPage);
      } else if (event.ctrlKey && /^[1-4]$/.test(event.key)) {
        event.preventDefault();
        setMissionOpen(false);
        setView(TABS[Number(event.key) - 1]!.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---------- Ease of use ----------
  const [inboxOpen, setInboxOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [display, setDisplay] = useState<Display>(loadDisplay);
  useEffect(() => { applyDisplay(display); }, [display]);
  useEffect(() => {
    const sync = () => setDisplay(loadDisplay());
    window.addEventListener(DISPLAY_EVENT, sync);
    return () => window.removeEventListener(DISPLAY_EVENT, sync);
  }, []);
  const [finished, setFinished] = useState<Finished[]>(loadFinished);
  const [cleared, setCleared] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => onTurnDone((_threadId, ok) => chime(ok ? "done" : "error")), []);
  useEffect(() => onTurnDone((threadId, ok) => {
    setFinished((list) => { const next = [...list, { threadId, ok, at: Date.now() }]; saveFinished(next); return next; });
    const session = sessionsRef.current.find((x) => x.threadId === threadId);
    if (session?.profileId) {
      void reportAgentOutcome({
        botId: session.profileId,
        tier: classifyPromptComplexity(session.title || ""),
        ok,
        attemptId: `${threadId}:${session.updatedAt}:${ok ? "ok" : "fail"}`,
      });
    }
  }), []);
  const inbox = useMemo(() => inboxItems(sessions, profiles, finished, cleared), [sessions, profiles, finished, cleared]);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  // An agent asks permission while Kerr is not in front: a Windows notification with Allow, Deny and Open.
  useEffect(() => onAsk((asked) => {
    if (document.hasFocus() || !window.ogb?.kerrAsks) return;
    const s = sessionsRef.current.find((x) => x.threadId === asked.threadId);
    if (!s) return;
    const agent = rosterRef.current.find((p) => p.id === s.profileId)?.name ?? "An agent";
    void window.ogb.kerrAsks.notify({ botId: s.profileId, threadId: s.threadId, requestId: asked.requestId, title: `${agent} wants to use ${asked.tool}`, body: `${s.title}: ${asked.summary}`.slice(0, 380), risky: isRiskyAsk(asked.tool, asked.summary) });
  }), []);
  const openAnywhereRef = useRef<(threadId: string) => void>(() => undefined);
  openAnywhereRef.current = openAnywhere;
  useEffect(() => window.ogb?.kerrAsks?.onAct((act) => {
    if (act.action === "open") { openAnywhereRef.current(act.threadId); return; }
    void respond(act.botId, act.threadId, act.requestId, act.action).then(() => toast(act.action === "allow" ? "Allowed from the notification" : "Denied from the notification"), (e: Error) => toast(e.message, { tone: "error" }));
  }), []);
  // While you were away: after an hour or more gone (Kerr closed, minimised or in the background), what finished,
  // what failed and what is waiting on you.
  const [away, setAway] = useState<Away | null>(null);
  const finishedRef = useRef(finished);
  finishedRef.current = finished;
  useEffect(() => {
    const seen = () => { try { localStorage.setItem(SEEN_KEY, String(Date.now())); } catch { /* ok */ } };
    const back = () => {
      let since = 0;
      try { since = Number(localStorage.getItem(SEEN_KEY) ?? 0); } catch { /* ok */ }
      if (since && Date.now() - since >= AWAY_MS) {
        const digest = awayDigest(since, sessionsRef.current, finishedRef.current);
        if (digest) setAway(digest);
      }
      seen();
    };
    // On launch, the last time Kerr was in use; give the session list a moment to load first.
    const first = window.setTimeout(back, 4_000);
    const onVis = () => (document.visibilityState === "hidden" ? seen() : back());
    const beat = window.setInterval(() => { if (document.hasFocus()) seen(); }, 60_000);
    addEventListener("blur", seen);
    addEventListener("focus", back);
    document.addEventListener("visibilitychange", onVis);
    return () => { clearTimeout(first); clearInterval(beat); removeEventListener("blur", seen); removeEventListener("focus", back); document.removeEventListener("visibilitychange", onVis); };
  }, []);
  // The morning briefing: once a day (from 5am), what finished, what is stuck and what is next, from what Kerr already
  // knows. Asking the Chief of Staff to plan the day is the only part that spends tokens.
  const [brief, setBrief] = useState<Briefing | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const now = new Date();
      const day = now.toDateString();
      let seen: string | null = null;
      try { seen = localStorage.getItem(BRIEF_KEY); } catch { /* ok */ }
      if (now.getHours() < 5 || seen === day) return;
      const b = briefing(sessionsRef.current, finishedRef.current, opsState().queue, Date.now() - 24 * 3600_000);
      if (b.done.length || b.stuck.length || b.next.length) setBrief(b);
    }, 5_000);
    return () => clearTimeout(timer);
  }, []);
  const closeBrief = () => { setBrief(null); try { localStorage.setItem(BRIEF_KEY, new Date().toDateString()); } catch { /* ok */ } };
  // The Work panel's "Pair your phone": Settings at Devices.
  useEffect(() => {
    const go = () => { setWorkOpen(false); keyDepsRef.current.openSettings("devices", "phones"); };
    window.addEventListener(PHONE_SETTINGS_EVENT, go);
    return () => window.removeEventListener(PHONE_SETTINGS_EVENT, go);
  }, []);
  // Any screen can open Settings at a page (a starter team with no AI connected sends you to AI).
  useEffect(() => {
    const go = (e: Event) => keyDepsRef.current.openSettings(((e as CustomEvent<string>).detail || "ai") as Parameters<typeof openSettings>[0]);
    window.addEventListener(OPEN_SETTINGS_EVENT, go);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, go);
  }, []);
  // The Chats room's "Do this in Code" and "Add to the queue".
  useEffect(() => {
    const take = (event: Event) => {
      const d = (event as CustomEvent<{ question: string; answer: string; queue: boolean }>).detail;
      const prompt = fromChatsPrompt(d.question, d.answer);
      const title = titleFrom(d.question);
      if (d.queue) {
        const profileId = lastCode().profileId ?? rosterRef.current.find((p) => p.chief)?.id ?? rosterRef.current[0]?.id;
        if (!profileId) { toast("Add an agent first"); return; }
        const q = opsState().queue;
        saveQueue({ ...q, items: [...q.items, { id: `q-${Date.now().toString(36)}`, title, prompt, cwd: lastCode().cwd, profileId, status: "waiting" }] });
        toast(`Queued "${title}"`, { action: { label: "Open the queue", run: () => setWorkOpen("queue") } });
        return;
      }
      setNewOpen({ cwd: lastCode().cwd ?? undefined, starter: { id: `chats-${Date.now()}`, label: "From Chats", title, blurb: "The room's answer, built", prompt } });
    };
    window.addEventListener(FROM_CHATS_EVENT, take);
    return () => window.removeEventListener(FROM_CHATS_EVENT, take);
  }, []);
  // The one-minute tour: once, the first time Kerr opens (after the boot sequence); again from Ctrl+K.
  const [touring, setTouring] = useState(tourDue);
  const [tourRun, setTourRun] = useState(0);
  const startTour = useCallback(() => { setView("brain"); setTourRun((n) => n + 1); setTouring(true); }, []);
  useEffect(() => {
    window.addEventListener(TAKE_TOUR_EVENT, startTour);
    return () => window.removeEventListener(TAKE_TOUR_EVENT, startTour);
  }, [startTour]);
  // The tour points at the Brain's pieces, so it runs there, also on first run.
  useEffect(() => { if (touring) setView("brain"); }, [touring]);
  // Your own starters (saved from any message you sent), next to the built-in ones.
  const [mine, setMine] = useState(myStarters);
  useEffect(() => { setMine(myStarters()); }, [view, paletteOpen, newOpen]);
  /** Stops every running session's current turn. */
  const stopAll = () => {
    const live = sessionsRef.current.filter((s) => s.state === "running");
    void Promise.allSettled(live.map((s) => interrupt(s.profileId, s.threadId))).then((r) => toast(`Stopped ${r.filter((x) => x.status === "fulfilled").length} of ${live.length}`));
  };
  // An error's fix button.
  const [modelAsk, setModelAsk] = useState(0);
  useEffect(() => {
    const onFix = (event: Event) => {
      const kind = (event as CustomEvent<Fix["kind"]>).detail;
      if (kind === "settings") keyDepsRef.current.openSettings("ai");
      else if (kind === "engines") keyDepsRef.current.openSettings("engines");
      else if (kind === "model") { setView("code"); setModelAsk((n) => n + 1); }
      else void refresh().then(() => toast("Reconnected"), () => toast("Still can't reach the harness", { tone: "error" }));
    };
    window.addEventListener(FIX_EVENT, onFix);
    return () => window.removeEventListener(FIX_EVENT, onFix);
  }, []);
  // Shortcuts that work anywhere: the inbox and this sheet. (Ctrl = / - / 0 zoom is the app menu's own.)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === "i") { event.preventDefault(); setInboxOpen((v) => !v); }
      else if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "v") { event.preventDefault(); setVoiceOpen((v) => !v); }
      else if (event.key === "?" && !event.ctrlKey && !typing(event.target)) { event.preventDefault(); setShortcutsOpen((v) => !v); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Drop a project folder anywhere on Kerr to start a Code session in it.
  const [dropping, setDropping] = useState(false);
  useEffect(() => {
    const over = (e: DragEvent) => { if (e.dataTransfer?.types.includes("Files") && !(e.target as Element | null)?.closest?.(".composer, .chats-composer, .files-pane")) { e.preventDefault(); setDropping(true); } };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDropping(false); };
    const drop = (e: DragEvent) => {
      setDropping(false);
      const file = e.dataTransfer?.files[0];
      if (!file || (e.target as Element | null)?.closest?.(".composer, .chats-composer, .files-pane")) return;
      e.preventDefault();
      const path = window.ogb?.getPathForFile?.(file) ?? "";
      if (!path) { toast("Drop a folder from File Explorer to start there"); return; }
      // A file stands for its folder.
      const folder = file.type || /\.[\w]{1,8}$/.test(file.name) ? path.replace(/[\\/][^\\/]*$/, "") : path;
      setNewOpen({ cwd: folder });
    };
    addEventListener("dragover", over);
    addEventListener("dragleave", leave);
    addEventListener("drop", drop);
    return () => { removeEventListener("dragover", over); removeEventListener("dragleave", leave); removeEventListener("drop", drop); };
  }, []);
  const chief = profiles.find((p) => p.chief)?.id ?? null;
  const bootWarmedRef = useRef(false);
  useEffect(() => {
    if (bootWarmedRef.current || profiles.length === 0) return;
    bootWarmedRef.current = true;
    const timer = window.setTimeout(() => {
      const target = smartRouteAsk({
        text: "hi",
        profiles: rosterRef.current,
        chief: rosterRef.current.find((p) => p.chief)?.id ?? null,
        lastCode: lastCode(),
        org: orgStateRef.current,
        planRates: planRatesRef.current,
        pinnedIds: [],
        speeds: agentSpeedsNow(),
      }).route;
      if (target.to === "agent") warmAskAhead(target.profileId);
    }, 2_500);
    return () => window.clearTimeout(timer);
  }, [profiles.length]);
  const [failedSend, setFailedSend] = useState<FailedSendNotice | null>(null);
  /** "Just ask": start the request where it was routed. */
  const sendAsk = async (text: string, route: Route) => {
    if (route.to === "chats") {
      const chat = await startRehearsedChat(text, route.rehearsalKey);
      requestOpenChat(chat.id);
      setView("chats");
      return;
    }
    if (route.to === "agent") {
      const threadId = await takeAskAhead(route.profileId) ?? await createSession(route.profileId, titleFrom(text));
      await send(route.profileId, threadId, text, route.specMode ? { specMode: true } : undefined);
      openAnywhere(threadId);
      window.setTimeout(() => warmAskAhead(route.profileId), 2_000);
      return;
    }
    const profileId = missionRecipients(route, profiles, chief)[0]?.id;
    if (!profileId) throw new Error("Add an agent first: Agents, then +.");
    const folder = route.cwd && !route.inPlace ? await isolatedCodeFolder(route.cwd, titleFrom(text)) : route.cwd ?? undefined;
    const briefPromise = folder ? fetchMemoryBriefing(route.cwd ?? folder).catch(() => null) : Promise.resolve(null);
    const threadId = await createSession(profileId, titleFrom(text), folder);
    void markCodeThreads([threadId]).catch(() => undefined);
    try { localStorage.setItem("kerr.lastCodeAgent", profileId); } catch { /* this session only */ }
    // Open the Code workspace immediately so the user sees the session live instead of waiting on memory fetch + send.
    openThread(threadId);
    const memoryBrief = await briefPromise;
    await send(profileId, threadId, memoryBrief ? `${memoryBrief}\n\n${text}` : text, route.specMode ? { specMode: true } : undefined);
  };
  // Quick ask from anywhere in Windows (Ctrl+Alt+Space): routed the way the Brain's smart router routes it.
  const sendAskRef = useRef(sendAsk);
  sendAskRef.current = sendAsk;
  const orgStateRef = useRef<OrgState | null>(null);
  const planRatesRef = useRef<PlanRateEntry[] | null>(null);
  useEffect(() => window.ogb?.kerrQuick?.onAsk((text) => {
    const smart = smartRouteAsk({
      text,
      profiles: rosterRef.current,
      chief: rosterRef.current.find((p) => p.chief)?.id ?? null,
      lastCode: lastCode(),
      org: orgStateRef.current,
      planRates: planRatesRef.current,
      speeds: agentSpeedsNow(),
    });
    const route = smart.quotaWarning?.suggestedProfile
      ? smart.route.to === "code"
        ? { ...smart.route, profileId: smart.quotaWarning.suggestedProfile.id }
        : { to: "agent" as const, profileId: smart.quotaWarning.suggestedProfile.id, why: `Shifted from ${smart.quotaWarning.companyName}` }
      : smart.route;
    void sendAskRef.current(text, route).then(() => toast("Sent from quick ask"), (e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "error" }));
  }), []);
  const attention = useMemo(() => sessions.filter((s) => s.state === "needs-you"), [sessions]);
  const decisions = useMemo(() => decisionQueue(sessions, profiles), [sessions, profiles]);
  const [addingKey, setAddingKey] = useState<{ opener: HTMLElement | null } | null>(null);
  useEffect(() => {
    const open = (event: Event) => {
      const opener = (event as CustomEvent<HTMLElement | null>).detail;
      setAddingKey({ opener: opener instanceof HTMLElement ? opener : null });
    };
    window.addEventListener(ADD_API_KEY_EVENT, open);
    return () => window.removeEventListener(ADD_API_KEY_EVENT, open);
  }, []);
  const running = useMemo(() => sessions.reduce((n, s) => n + (s.state === "running" ? 1 : 0), 0), [sessions]);
  // The tray menu: what is running and what needs you, and its Open and Stop all.
  const trayPayload = useMemo(() => ({
    running,
    needsYou: attention.slice(0, 6).map((s) => ({ threadId: s.threadId, title: s.title })),
  }), [running, attention]);
  const traySig = useMemo(
    () => `${trayPayload.running}|${trayPayload.needsYou.map((n) => `${n.threadId}:${n.title}`).join(",")}`,
    [trayPayload],
  );
  useEffect(() => { window.ogb?.kerrTray?.state(trayPayload); }, [traySig]); // eslint-disable-line react-hooks/exhaustive-deps
  // A soft cue when something new needs you (only when interface sounds are on).
  const needsCount = useRef(0);
  useEffect(() => {
    const n = attention.length;
    if (n > needsCount.current) chime("needs");
    needsCount.current = n;
  }, [attention.length]);
  const stopAllRef = useRef(stopAll);
  stopAllRef.current = stopAll;
  useEffect(() => window.ogb?.kerrTray?.onStopAll(() => stopAllRef.current()), []);
  // Jump-list starts from the Windows taskbar: a new Code session, or the queue.
  useEffect(() => {
    const tray = window.ogb?.kerrTray;
    const run = (id: string | null) => { if (id === "new") setNewOpen({}); else if (id === "work") setWorkOpen("queue"); };
    void tray?.takeTask?.().then(run, () => undefined);
    return tray?.onTask?.(run);
  }, []);
  useEffect(() => window.ogb?.kerrTray?.onOpen((threadId) => openAnywhereRef.current(threadId)), []);
  useEffect(() => {
    const choose = () => setNewOpen({});
    window.addEventListener(CHOOSE_PROJECT_EVENT, choose);
    return () => window.removeEventListener(CHOOSE_PROJECT_EVENT, choose);
  }, []);
  const [listFilter, setListFilter] = useState<"all" | "code" | "agents" | "running" | "needs-you">("all");

  const pickProfile = (profileId: string) => {
    const mine = sessions.filter((s) => s.profileId === profileId);
    if (mine.length) openAnywhere(mine[0]!.threadId);
    else setNewOpen({});
  };

  // ---------- Brain v2 state: plan rates, org roles, ai-memory cortex, synapses, pins & quick-inspect ----------
  const [planRates, setPlanRates] = useState<PlanRateEntry[] | null>(null);
  planRatesRef.current = planRates;
  useEffect(() => {
    let live = true;
    const pull = () => {
      if (document.hidden) return;
      fetch("/api/kerr/usage/plans")
        .then((r) => (r.ok ? r.json() : null))
        .then((b: { companies?: PlanRateEntry[] } | null) => {
          if (live && b?.companies) setPlanRates(b.companies);
        }, () => undefined);
    };
    const onVis = () => { if (!document.hidden) pull(); };
    const cancelFirst = scheduleIdle(pull, 450);
    const t = window.setInterval(pull, 5 * 60_000);
    document.addEventListener("visibilitychange", onVis);
    return () => { live = false; cancelFirst(); window.clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, []);

  const [orgState, setOrgState] = useState<OrgState | null>(null);
  orgStateRef.current = orgState;
  useEffect(() => {
    if (view !== "brain") return;
    let live = true;
    const cancel = scheduleIdle(() => { void loadOrg().then((o) => { if (live) setOrgState(o); }, () => undefined); }, 350);
    return () => { live = false; cancel(); };
  }, [view]);

  const [memoryStatus, setMemoryStatus] = useState<MemoryStatus | null>(null);
  const [memoryRingOn, setMemoryRingOn] = useState<boolean>(() => {
    try { return localStorage.getItem("kerr.brainMemoryRing") !== "off"; } catch { return true; }
  });
  const toggleMemoryRing = () => {
    setMemoryRingOn((prev) => {
      const next = !prev;
      try { localStorage.setItem("kerr.brainMemoryRing", next ? "on" : "off"); } catch { /* ok */ }
      if (!next) setInspectMemory(null);
      return next;
    });
  };
  useEffect(() => {
    if (view !== "brain") return;
    let live = true;
    const pull = () => {
      if (document.hidden) return;
      void loadMemoryStatus().then((st) => { if (live) setMemoryStatus(st); }, () => { if (live) setMemoryStatus(null); });
    };
    const onVis = () => { if (!document.hidden) pull(); };
    const cancelFirst = scheduleIdle(pull, 550);
    const t = window.setInterval(pull, 45_000);
    document.addEventListener("visibilitychange", onVis);
    return () => { live = false; cancelFirst(); window.clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [view]);

  const [chainEntries, setChainEntries] = useState<ChainEntry[]>([]);
  const [teamEdges, setTeamEdges] = useState<TeamEdge[]>([]);
  useEffect(() => {
    if (view !== "brain") return;
    let live = true;
    const offEdges = subscribeTeamEdges((edges) => { if (live) setTeamEdges(edges); });
    const pull = () => {
      if (document.hidden) return;
      void loadChain().then((list) => { if (live) setChainEntries(list); }, () => undefined);
    };
    const onVis = () => { if (!document.hidden) pull(); };
    const cancelFirst = scheduleIdle(pull, 650);
    const intervalMs = running > 0 ? 10_000 : 30_000;
    const t = window.setInterval(pull, intervalMs);
    document.addEventListener("visibilitychange", onVis);
    return () => { live = false; cancelFirst(); offEdges(); window.clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [view, running > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const synapses = useMemo(
    () => deriveSynapses({ teamEdges, chain: chainEntries, crewJobs }),
    [teamEdges, chainEntries, crewJobs],
  );

  const memoryRingNodes = useMemo<BrainMemoryItem[]>(() => {
    if (!memoryRingOn || !memoryStatus?.running) return [];
    const handoffNodes: BrainMemoryItem[] = memoryStatus.handoffs.slice(0, 2).map((h) => ({
      kind: "handoff",
      id: `mem-handoff-${h.id}`,
      label: `handoff: ${h.fromAgent || "agent"}`,
      handoff: h,
    }));
    const pageNodes: BrainMemoryItem[] = memoryStatus.recentPages.slice(0, Math.max(2, 4 - handoffNodes.length)).map((p) => ({
      kind: "page",
      id: `mem-page-${p.path}`,
      label: p.title.length > 26 ? `${p.title.slice(0, 24)}…` : p.title,
      page: p,
    }));
    return [...handoffNodes, ...pageNodes].slice(0, 4);
  }, [memoryRingOn, memoryStatus]);

  const [pinnedIds, setPinnedIds] = useState<string[]>([]);
  const togglePin = (profileId: string) => {
    setPinnedIds((prev) => {
      if (prev.includes(profileId)) return prev.filter((id) => id !== profileId);
      if (prev.length >= 4) { toast("You can pin up to 4 agents at a time"); return prev; }
      return [...prev, profileId];
    });
  };
  const [inspectProfileId, setInspectProfileId] = useState<string | null>(null);
  const [inspectMemory, setInspectMemory] = useState<Exclude<BrainMemoryItem, { kind: "source" }> | null>(null);
  const [graphLinks, setGraphLinks] = useState(false);
  const [linkedSelection, setLinkedSelection] = useState<string | null>(null);
  const inspectedProfile = inspectProfileId ? profiles.find((p) => p.id === inspectProfileId) ?? null : null;
  const linkedWork = useMemo(() => inspectProfileId ? linkedSources(inspectProfileId, sessions, chainEntries, profiles) : [],
    [inspectProfileId, sessions, chainEntries, profiles]);
  const brainMemoryNodes = useMemo(() => {
    if (!graphLinks || !inspectProfileId || !linkedWork.length) return memoryRingNodes;
    return linkedWork.map(source => ({ kind: "source" as const, id: source.id, label: source.title,
      profileId: inspectProfileId, source }));
  }, [graphLinks, inspectProfileId, linkedWork, memoryRingNodes]);

  useEffect(() => {
    if (view !== "brain" || (!inspectProfileId && !inspectMemory)) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector('[aria-modal="true"]')) {
        setInspectProfileId(null); setInspectMemory(null);
      }
    };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [inspectProfileId, inspectMemory, view]);

  const sendPinned = async (text: string, profileIds: string[]) => {
    const title = titleFrom(text);
    const created = await Promise.all(profileIds.map(async (id) => {
      const threadId = await createSession(id, title);
      await send(id, threadId, text);
      return { profileId: id, threadId };
    }));
    if (created.length === 1) {
      openAnywhere(created[0]!.threadId);
    } else if (created.length > 1) {
      recordMission({
        title,
        tracks: created.map((c) => ({
          profileId: c.profileId,
          threadId: c.threadId,
          title: profiles.find((p) => p.id === c.profileId)?.name ?? title,
          to: "agent",
        })),
      });
      toast(`Sent to ${created.length} pinned agents`, { action: { label: "Activity", run: () => setMissionOpen(true) } });
    }
  };

  const launchMission = async (tracks: MissionTrack[]) => {
    const code = lastCode();
    const scopedTracks = await Promise.all(tracks.map(async (track) => ({
      track,
      folder: track.to === "code" && code.cwd ? await isolatedCodeFolder(code.cwd, track.title) : undefined,
    })));
    const sharedBrief = tracks.some((t) => t.to === "code") && code.cwd
      ? fetchMemoryBriefing(code.cwd).catch(() => null)
      : Promise.resolve(null);
    const results = await Promise.all(scopedTracks.map(async ({ track, folder }) => {
      const pid = profiles.some((p) => p.id === track.profileId) ? track.profileId : chief ?? profiles[0]?.id;
      if (!pid) return null;
      if (track.to === "code") {
        const threadId = await createSession(pid, track.title, folder);
        void markCodeThreads([threadId]).catch(() => undefined);
        const memBrief = folder ? await sharedBrief : null;
        await send(pid, threadId, memBrief ? `${memBrief}\n\n${track.prompt}` : track.prompt);
        return { profileId: pid, threadId, title: track.title, to: "code" as const };
      }
      const threadId = await createSession(pid, track.title);
      await send(pid, threadId, track.prompt);
      return { profileId: pid, threadId, title: track.title, to: "agent" as const };
    }));
    const launched = results.filter((x): x is { profileId: string; threadId: string; title: string; to: "code" | "agent" } => x !== null);
    if (launched.length) {
      recordMission({
        title: launched.length > 1 ? `${launched[0]!.title} (+${launched.length - 1})` : launched[0]!.title,
        tracks: launched,
      });
    }
    // Record live chain links between sequential tracks so 3D/2D synapses fire immediately on the Brain.
    for (let i = 0; i < launched.length - 1; i++) {
      const a = launched[i]!;
      const b = launched[i + 1]!;
      if (a.profileId !== b.profileId) {
        void recordChain({ from: a.profileId, to: b.profileId, thread: b.threadId, kind: "handoff", note: b.title });
      }
    }
    void loadChain().then(setChainEntries, () => undefined);
    toast(`Mission launched (${launched.length} tracks)`, { action: { label: "Activity", run: () => setMissionOpen(true) } });
  };

  const resumeMemoryHandoff = async (handoff: MemoryHandoffItem) => {
    const targetId = chief ?? profiles[0]?.id;
    if (!targetId) { toast("Add an agent first"); return; }
    await acceptMemoryHandoff(handoff.id).catch(() => undefined);
    const steps = handoff.nextSteps.length ? `\n\nNext steps:\n${handoff.nextSteps.map((s) => `- ${s}`).join("\n")}` : "";
    const prompt = `Resuming ai-memory handoff from ${handoff.fromAgent || "previous agent"}:\n\n${handoff.summary}${steps}`;
    const threadId = await createSession(targetId, `Resume · ${titleFrom(handoff.summary)}`);
    await send(targetId, threadId, prompt);
    void loadMemoryStatus().then(setMemoryStatus, () => undefined);
    openAnywhere(threadId);
  };

  const askAboutMemoryPage = async (title: string, path: string, body: string) => {
    const targetId = chief ?? profiles[0]?.id;
    if (!targetId) { toast("Add an agent first"); return; }
    const threadId = await createSession(targetId, `Memory · ${titleFrom(title)}`);
    await send(targetId, threadId, `Context from ai-memory (${path}):\n\n${body.slice(0, 2600)}\n\nSummarize the current state and propose what we should tackle next.`);
    openAnywhere(threadId);
  };

  const radarItems = useMemo(
    () => buildBrainRadar({ planRates, sessions, profiles, memoryStatus }),
    [planRates, sessions, profiles, memoryStatus],
  );

  const handleRadarAction = (action: RadarAction) => {
    if (action.kind === "open-thread") { openAnywhere(action.threadId); return; }
    if (action.kind === "open-settings") { openSettings(action.page); return; }
    if (action.kind === "pin-profile") {
      setPinnedIds([action.profileId]);
      toast(`Pinned ${action.label} as AskBox target`);
      return;
    }
    if (action.kind === "accept-handoff") {
      const h = memoryStatus?.handoffs.find((x) => x.id === action.handoffId);
      if (h) void resumeMemoryHandoff(h);
    }
  };

  // No system title bar on Windows: the top bar drags the window and carries the caption buttons.
  const chrome = useWindowChrome();
  const chromeDrag = chrome.draggable ? { "data-window-drag": "", style: { WebkitAppRegion: "drag" } as CSSProperties } : {};
  // The Brain over a day: a sample a minute while Kerr is open; the scrubber can replay any of them.
  const [samples, setSamples] = useState<Sample[]>(loadSamples);
  const sessionsNow = useRef(sessions);
  sessionsNow.current = sessions;
  useEffect(() => {
    const take = () => setSamples((list) => { const next = addSample(list, sampleOf(sessionsNow.current)); if (next !== list) saveSamples(next); return next; });
    const first = setTimeout(take, 5_000);
    const timer = setInterval(take, 60_000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, []);
  const [replayAt, setReplayAt] = useState<number | null>(null);
  // Only warm transcripts for actively running or needs-you threads (max 3) — idle agents show their cached health
  // badge immediately without flooding SQLite or thrashing the 10-thread LRU cache on boot.
  const activeBrainIds = useMemo(
    () => sessions.filter((s) => s.state === "running" || s.state === "needs-you").slice(0, 3).map((s) => s.threadId),
    [sessions],
  );
  const activeBrainKey = activeBrainIds.join(",");
  const healthSig = useKerr((s) => (view === "brain" && activeBrainIds.length ? activeBrainIds.map((t) => s.rows[t]?.length ?? 0).join(",") : ""));
  const liveNodes = useMemo(
    () => brainNodes(profiles, sessions).map((n) => ({ ...n, health: agentHealth(n.profile.id, sessions) })),
    [profiles, sessions, healthSig], // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => {
    if (view !== "brain" || !activeBrainKey) return;
    const missing = activeBrainKey.split(",").filter((t) => t && !rowsOf(t));
    if (!missing.length) return;
    let cancelled = false;
    let timer = 0;
    const step = (idx: number) => {
      if (cancelled || idx >= missing.length) return;
      const tid = missing[idx]!;
      const next = () => { if (!cancelled) timer = window.setTimeout(() => step(idx + 1), 250); };
      if (rowsOf(tid)) { next(); return; }
      void openSession(tid).catch(() => undefined).finally(next);
    };
    timer = window.setTimeout(() => step(0), 1_000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [activeBrainKey, view]);
  // Search jumps for chats that open in Agents (no Code transcript): find the words on the page and flash them.
  useEffect(() => {
    const fallback = (event: Event) => {
      const { query } = (event as CustomEvent<{ threadId: string; query: string }>).detail;
      const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
      if (!words.length) return;
      let tries = 0;
      const look = () => {
        if (document.querySelector(".workspace .found")) return;
        const stage = document.querySelector(".stage");
        const walker = stage ? document.createTreeWalker(stage, NodeFilter.SHOW_TEXT) : null;
        let hit: HTMLElement | null = null;
        while (walker?.nextNode()) {
          const node = walker.currentNode;
          const el = node.parentElement;
          if (el && el.offsetParent !== null && words.every((w) => (node.textContent ?? "").toLowerCase().includes(w))) hit = el.closest("p, li, pre, td, blockquote, h1, h2, h3, h4, div") as HTMLElement | null;
        }
        if (!hit) { if (tries++ < 12) window.setTimeout(look, 250); return; }
        hit.scrollIntoView({ block: "center", behavior: "smooth" });
        hit.classList.remove("found"); void hit.offsetWidth; hit.classList.add("found");
      };
      window.setTimeout(look, 900);
    };
    window.addEventListener(FIND_EVENT, fallback);
    return () => window.removeEventListener(FIND_EVENT, fallback);
  }, []);
  useEffect(() => {
    const open = (e: Event) => setWorkOpen(((e as CustomEvent<string>).detail as "duel") ?? "queue");
    window.addEventListener(OPEN_WORK_EVENT, open);
    return () => window.removeEventListener(OPEN_WORK_EVENT, open);
  }, []);
  const [missionOpen, setMissionOpen] = useState(false);
  const [missionStart, setMissionStart] = useState<"all" | "needs">("all");
  const [recapOpen, setRecapOpen] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const toolsMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!toolsMenuOpen) return;
    const onDown = (e: MouseEvent) => { if (toolsMenuRef.current && !toolsMenuRef.current.contains(e.target as Node)) setToolsMenuOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setToolsMenuOpen(false); };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [toolsMenuOpen]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "m") { e.preventDefault(); setMissionOpen((v) => !v); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const replayEvents = useMemo<ReplayEventItem[]>(() => [
    ...decisions.map((d): ReplayEventItem => ({
      id: `dec:${d.threadId}`,
      at: d.since,
      kind: "decision",
      label: d.title,
      detail: `${d.kind === "needs-you" ? "Waiting on you" : "Failed"} · ${d.owner}`,
      threadId: d.threadId,
    })),
    ...chainEntries.map((c, idx): ReplayEventItem => ({
      id: `chain:${c.id || idx}:${c.at}`,
      at: c.at,
      kind: "handoff",
      label: `${profileById.get(c.from)?.name ?? c.from} -> ${profileById.get(c.to)?.name ?? c.to}`,
      detail: c.note,
      threadId: c.thread,
      fromBotId: c.from,
      toBotId: c.to,
    })),
    ...(linkedJob?.provenance ?? []).map((ev): ReplayEventItem => ({
      id: ev.id,
      at: ev.at,
      kind: ev.kind === "check" ? "check" : "handoff",
      label: ev.summary,
      detail: `${ev.actor} · r${ev.revision}`,
      threadId: linkedJob?.threadId,
    })),
  ], [decisions, chainEntries, linkedJob]);
  const replayState = useMemo(
    () => deriveBrainReplayState({
      at: replayAt,
      profiles,
      samples,
      events: replayEvents,
      liveNodes,
      liveSynapses: synapses,
    }),
    [replayAt, profiles, samples, replayEvents, liveNodes, synapses],
  );
  const nodes = replayState.nodes;
  // The very first run gets the welcome intro instead of the daily boot animation.
  const [welcome, setWelcome] = useState(welcomeDue);
  const [boot, setBoot] = useState(() => !welcomeDue() && bootDue());
  const endBoot = useCallback(() => setBoot(false), []);
  const current = sessions.find((s) => s.threadId === active) ?? null;
  const voiceThreads = useRef<Record<string, string>>({});
  const askVoice = async (text: string): Promise<string> => {
    const profileId = current?.profileId ?? chief ?? profiles[0]?.id;
    if (!profileId) throw new Error("Add an agent before using voice.");
    let threadId = voiceThreads.current[profileId];
    if (!threadId) {
      try { threadId = localStorage.getItem(`kerr.voiceThread.${profileId}`) ?? ""; } catch { threadId = ""; }
    }
    if (threadId) {
      const known = await refreshThread(threadId).then(() => true, () => false);
      if (!known) threadId = "";
    }
    if (!threadId) {
      threadId = await createSession(profileId, "Voice", lastCode().cwd ?? undefined);
      voiceThreads.current[profileId] = threadId;
      try { localStorage.setItem(`kerr.voiceThread.${profileId}`, threadId); } catch { /* this session only */ }
    }
    const startedAt = Date.now();
    await send(profileId, threadId, text);
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 700));
      await refreshThread(threadId).catch(() => undefined);
      const rows = rowsOf(threadId) ?? [];
      const answer = [...rows].reverse().find((row): row is Extract<typeof rows[number], { text: string }> => row.kind === "agent" && row.at >= startedAt - 1000);
      const turnDone = rows.some((row) => row.kind === "turn" && row.at >= startedAt - 1000);
      const settled = sessionsRef.current.find((session) => session.threadId === threadId)?.state;
      if (answer && (turnDone || settled === "idle" || settled === "failed")) return answer.text;
    }
    throw new Error("The voice request timed out. Open the session to check it.");
  };
  const voiceContext = current
    ? `${view === "code" ? "Code" : "Agents"} · ${current.title || "Current session"}`
    : view === "brain" ? "Brain"
      : view === "chats" ? "Chats"
        : view === "agents" ? "Agents"
          : "Code";
  const activity = Math.min(1, running / Math.max(2, profiles.length * 0.5));
  const topTabs = useElasticPill<HTMLElement>(`${view}:${attention.length}`);
  const brainSeg = useElasticPill<HTMLDivElement>(brainMode);
  const workQueueActive = ops.queue.items.filter((i) => i.status !== "done").length;
  // An agent or memory card opened from the Brain: in the side panel when it shows, over the Brain when it is hidden.
  const brainDrawers = (
    <>
      {inspectedProfile && (
        <BrainNodeDrawer
          profile={inspectedProfile}
          sessions={sessions}
          pinned={pinnedIds.includes(inspectedProfile.id)}
          onTogglePin={() => togglePin(inspectedProfile.id)}
          onOpenFull={() => { setInspectProfileId(null); pickProfile(inspectedProfile.id); }}
          onOpenThread={(tid) => { setInspectProfileId(null); openAnywhere(tid); }}
          onClose={() => setInspectProfileId(null)}
          neighborhood={<MemoryNeighborhood key={inspectedProfile.id}
            items={linkedWork} selected={linkedSelection} showGraph={graphLinks}
            onShowGraph={() => { setGraphLinks(value => !value); setLinkedSelection(null); }}
            onDraft={draftWithSource}
            onOpen={source => { if (source.destination) openBriefSource(source.destination); }} />}
        />
      )}
      {inspectMemory && (
        <BrainMemoryDrawer
          item={inspectMemory}
          onResumeHandoff={resumeMemoryHandoff}
          onAskAboutPage={askAboutMemoryPage}
          onClose={() => setInspectMemory(null)}
        />
      )}
    </>
  );

  return (
    <div className={`kerr view-${view}${running > 0 ? " is-running" : ""}${attention.length ? " has-alert" : ""}`} style={{ "--activity": activity.toFixed(2) } as CSSProperties}>
      {boot && <BootSequence onDone={endBoot} />}
      <header className={`top${chrome.caption ? " has-caption" : ""}`} {...chromeDrag}>
        <span className="top-aura" aria-hidden />
        <div className="top-left">
          <div className="brand"><span className="brand-mark" aria-hidden />Kerr</div>
          <nav ref={topTabs.containerRef} className="tabs-top elastic-host" role="tablist" aria-label="Kerr">
            <i ref={topTabs.pillRef} className="tabs-top-pill elastic-pill" aria-hidden />
            {TABS.map((tab, index) => (
              <button key={tab.id} role="tab" aria-selected={view === tab.id} className={view === tab.id ? "on" : ""} onClick={() => { setMissionOpen(false); if (view === tab.id && tab.id === "agents") window.dispatchEvent(new Event("kerr:agents-home")); setView(tab.id); }} onPointerEnter={() => preloadTab(tab.id)} onFocus={() => preloadTab(tab.id)} title={`Ctrl ${index + 1}`}>
                {tab.label}
                {tab.id === "brain" && attention.length ? <b>{attention.length}</b> : null}
              </button>
            ))}
          </nav>
          {linkedJob && (
            <div className="job-pill-wrap">
              <button
                type="button"
                className="job-id-pill"
                aria-expanded={jobMenuOpen}
                title={`${linkedJob.id} · ${linkedJob.title} (r${linkedJob.revision})`}
                onClick={() => setJobMenuOpen((v) => !v)}
              >
                <span className="mono">{linkedJob.id}</span>
                <span className="quiet">/ {linkedJob.host}</span>
              </button>
              {jobMenuOpen && (
                <div className="ag-popover job-pill-pop" role="menu" aria-label={`Switch view for ${linkedJob.id}`}>
                  <p className="quiet job-pill-head"><strong>{linkedJob.id}</strong> · r{linkedJob.revision} · {linkedJob.delivery}</p>
                  {linkedJob.threadId && (
                    <button type="button" role="menuitem" onClick={() => { setJobMenuOpen(false); openThread(linkedJob.threadId!); }}>Open in Code</button>
                  )}
                  {linkedJob.threadId && (
                    <button type="button" role="menuitem" onClick={() => { setJobMenuOpen(false); setAgentFocus({ threadId: linkedJob.threadId!, agentId: linkedJob.workerId ?? null, jobId: linkedJob.id, project: linkedJob.projectId ?? null, generation: nextNavigationGeneration(), at: Date.now() }); setView("agents"); }}>Open in Agents</button>
                  )}
                  <button type="button" role="menuitem" onClick={() => { setJobMenuOpen(false); setView("chats"); }}>Open in Chats</button>
                  <button type="button" role="menuitem" onClick={() => { setJobMenuOpen(false); setView("brain"); }}>Open in Brain</button>
                </div>
              )}
            </div>
          )}
        </div>
        <button className="search" onClick={() => setPaletteOpen(true)}>
          <span><Icon.Search size={13} aria-hidden />Search or jump…</span>
          <kbd>Ctrl K</kbd>
        </button>
        <div className="top-right">
          <div className="status-cluster" aria-label="Kerr status" title={connected ? "Connected to Kerr" : "Reconnecting to Kerr"}>
            <span className={connected ? "link-state on" : "link-state"} title={connected ? "Connected to Kerr harness" : "Reconnecting to Kerr harness"}>{connected ? "Connected" : "Reconnecting"}</span>
            <DynamicIsland sessions={sessions} finished={finished} onOpen={openAnywhere} onHud={window.ogb?.kerrWin ? () => void window.ogb?.kerrWin?.hud() : undefined} />
            {running > 1 && <HoldButton className="sc-item stop-all" onConfirm={stopAll}>Stop all</HoldButton>}
          </div>
          {/* Each title-bar button names itself: an icon and a word (the word folds away on a narrow window). */}
          <button type="button" className={`inbox-btn top-labeled voice-btn${voiceOpen ? " on" : ""}`} aria-pressed={voiceOpen} aria-label="Voice" title="Voice: talk to your agents (Ctrl Shift V)" onClick={() => setVoiceOpen((open) => !open)}>
            <Icon.Mic size={16} aria-hidden /><span className="top-btn-label">Voice</span>
          </button>
          <button type="button" data-tour="inbox" className={`inbox-btn top-labeled${inbox.length ? " has" : ""}`} onClick={() => setInboxOpen(true)} aria-label={`Inbox, ${inbox.length} items`} title="Inbox: finished work and messages (Ctrl I)">
            <Icon.Inbox size={16} aria-hidden /><span className="top-btn-label">Inbox</span>
            {inbox.length > 0 && <b>{inbox.length}</b>}
          </button>
          <button
            type="button"
            className={`inbox-btn top-labeled activity-btn${missionOpen ? " on" : ""}${running || ops.queue.running ? " live" : ""}`}
            aria-pressed={missionOpen}
            aria-label={`Activity: ${attention.length} need you, ${running} running, ${workQueueActive} queued`}
            title="Activity: what needs you, what's running and the work queue (Ctrl Shift M)"
            onClick={() => { setMissionStart("all"); setMissionOpen((v) => !v); }}
          >
            <Icon.Activity size={16} aria-hidden /><span className="top-btn-label">Activity</span>
            {attention.length + workQueueActive > 0 && <b>{attention.length + workQueueActive}</b>}
          </button>
          <div className="top-menu-host" ref={toolsMenuRef}>
            <button
              type="button"
              className={`mission-btn top-labeled${ops.benchRunning ? " live" : ""}${toolsMenuOpen ? " on" : ""}`}
              onClick={() => setToolsMenuOpen((v) => !v)}
              aria-expanded={toolsMenuOpen}
              aria-haspopup="menu"
              aria-label="Tools: Work queue, Artifacts, Kerr Bench, Skill packs, Day recap"
              title="Tools: Work queue, Artifacts, Kerr Bench, Skill packs and Day recap"
            >
              <Icon.LayoutGrid size={16} aria-hidden /><span className="top-btn-label">Tools</span>
            </button>
            {toolsMenuOpen && (
              <div className="ag-popover" role="menu" aria-label="Tools">
                <button type="button" role="menuitem" onClick={() => { setToolsMenuOpen(false); setWorkOpen("queue"); }}>
                  <Icon.Layers size={14} aria-hidden />
                  <span>Work hub{workQueueActive ? ` (${workQueueActive})` : ""}</span>
                </button>
                <button type="button" role="menuitem" onClick={() => { setToolsMenuOpen(false); setWorkOpen("capture"); }}>
                  <Icon.Image size={14} aria-hidden />
                  <span>Capture &amp; Share</span>
                </button>
                <button type="button" role="menuitem" onClick={() => { setToolsMenuOpen(false); setWorkOpen("charters"); }}>
                  <Icon.Shield size={14} aria-hidden />
                  <span>Department charters</span>
                </button>
                <button type="button" role="menuitem" onClick={() => { setToolsMenuOpen(false); setWorkOpen("ops"); }}>
                  <Icon.SlidersHorizontal size={14} aria-hidden />
                  <span>Operations queue</span>
                </button>
                <button type="button" role="menuitem" onClick={() => { setToolsMenuOpen(false); setWorkOpen("bundles"); }}>
                  <Icon.Paperclip size={14} aria-hidden />
                  <span>Tool bundles</span>
                </button>
                <button type="button" role="menuitem" onClick={() => { setToolsMenuOpen(false); setWorkOpen("regressions"); }}>
                  <Icon.Activity size={14} aria-hidden />
                  <span>Failure regressions</span>
                </button>
                <button type="button" role="menuitem" onClick={() => { setToolsMenuOpen(false); setWorkOpen("artifacts"); }}>
                  <Icon.Image size={14} aria-hidden />
                  <span>Artifacts</span>
                </button>
                <button type="button" role="menuitem" onClick={() => { setToolsMenuOpen(false); setWorkOpen("duel"); }}>
                  <Icon.Sparkles size={14} aria-hidden />
                  <span>Kerr Bench</span>
                </button>
                <button type="button" role="menuitem" onClick={() => { setToolsMenuOpen(false); setRecapOpen(true); }}>
                  <Icon.Clock size={14} aria-hidden />
                  <span>Day recap</span>
                </button>
                {window.ogb?.quit && (
                  <>
                    <hr className="ag-popover-sep" aria-hidden />
                    <button type="button" role="menuitem" className="ag-popover-quit" onClick={() => { setToolsMenuOpen(false); void window.ogb?.quit?.(); }}>
                      <Icon.Power size={14} aria-hidden />
                      <span>Quit Kerr</span>
                      <kbd>Ctrl Q</kbd>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
          <button className={view === "settings" ? "settings-gear on" : "settings-gear"} aria-pressed={view === "settings"} aria-label="Settings" title={view === "settings" ? "Close settings (Ctrl ,)" : "Settings (Ctrl ,)"} onPointerEnter={() => preloadTab("settings")} onFocus={() => preloadTab("settings")} onClick={() => { if (view === "settings") setView(lastViewRef.current); else openSettings("home"); }}>
            <Icon.Settings size={16} aria-hidden />
          </button>
          {/* Last in the bar: Blink resolves -webkit-app-region in DOM order, so the no-drag buttons follow the drag region. */}
          <WindowControls />
        </div>
      </header>

      <main className="stage">
        {!loaded && <p className="quiet pad">Connecting to the harness</p>}
        {error && <ErrorWithFix message={error} className="error pad" />}
        {view === "brain" && (
          <section className="brain-view">
            <div className="brain-head">
              <div className="brain-greet">
                <p className="eyebrow brain-eyebrow" aria-label={`${running} running, ${profiles.length} agents connected, ${attention.length} waiting on you`}>{new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}<span aria-hidden> · </span>{profiles.length} agents<span aria-hidden> · </span>{sessions.length} sessions</p>
                <h1>{greeting()} <em>{attention.length ? `${attention.length} ${attention.length === 1 ? "thing needs" : "things need"} you.` : running ? `${running} ${running === 1 ? "session" : "sessions"} active.` : "All quiet."}</em></h1>
                <div className="brain-view-controls" data-tour="brain-view">
                  <div ref={brainSeg.containerRef} className="segmented elastic-host" role="group" aria-label="Brain view">
                    <i ref={brainSeg.pillRef} className="elastic-pill" aria-hidden />
                    <button aria-pressed={brainMode === "3d"} className={brainMode === "3d" ? "on" : ""} onClick={() => setBrainMode("3d")}>3D</button>
                    <button aria-pressed={brainMode === "2d"} className={brainMode === "2d" ? "on" : ""} onClick={() => setBrainMode("2d")}>2D</button>
                  </div>
                  <button type="button" className="ghost small recap-btn" onClick={() => setRecapOpen(true)} title="Today in one card">Recap</button>
                  <button type="button" className="ghost small" onClick={() => setFounderDialog("brief")}>Operating brief</button>
                  <button type="button" className="ghost small" aria-pressed={timelineOpen || replayAt !== null}
                    onClick={() => { if (timelineOpen || replayAt !== null) setReplayAt(null); setTimelineOpen(!timelineOpen && replayAt === null); }}
                    title="Replay today's activity timeline">Timeline</button>
                </div>
                {(timelineOpen || replayAt !== null) && (
                  <DayScrubber
                    samples={samples}
                    at={replayAt}
                    onAt={setReplayAt}
                    onOpen={openAnywhere}
                    events={replayEvents}
                    cursorState={replayState}
                  />
                )}
                <AskBox
                  profiles={profiles}
                  chief={chief}
                  lastCode={lastCode()}
                  org={orgState}
                  planRates={planRates}
                  pinnedIds={pinnedIds}
                  onUnpin={(id) => setPinnedIds((prev) => prev.filter((x) => x !== id))}
                  onClearPins={() => setPinnedIds([])}
                  memoryOnline={Boolean(memoryStatus?.running)}
                  onSend={sendAsk}
                  onSendFailed={setFailedSend}
                  onSendPinned={sendPinned}
                  onLaunchMission={launchMission}
                  incomingDraft={brainDraft}
                  contextChoices={[
                    ...contextSources.filter(source => !source.destination || !("threadId" in source.destination)
                      || sessions.some(session => session.threadId === (source.destination as { threadId: string }).threadId)),
                    ...(lastCode().cwd ? [{ id: `project:${lastCode().cwd}`, kind: "project" as const, title: folderName(lastCode().cwd!),
                      detail: "The most recent project in Code.", health: "ready" as const }] : []),
                  ]}
                />
                <DecisionStrip decisions={decisions} onOpen={openAnywhere} codeSessions={codeSessions}
                  activeCode={active} onOpenCode={openThread} onOpenChats={() => setView("chats")}
                  failedSend={failedSend} onDismissFailedSend={() => setFailedSend(null)} hideWhenClear={!sideHidden} />
                <BrainRadar items={radarItems} onAction={handleRadarAction} />
                {/* One stack of cards under the ask box: the top card shows, the rest tuck behind it until hovered or focused. */}
                <div className="brain-cards">
                  {away && <AwayCard away={away} onOpen={(t) => { setAway(null); openAnywhere(t); }} onClose={() => setAway(null)} />}
                  {brief && <BriefingCard b={brief} onOpen={(t) => { closeBrief(); openAnywhere(t); }} onClose={closeBrief} onBrief={() => setFounderDialog("brief")} onPlan={() => { closeBrief(); const id = chief; if (!id) return; void createSession(id, "Plan the day").then(async (t) => { await send(id, t, chiefPlanPrompt(brief)); openAnywhere(t); }, (e: Error) => toast(e.message, { tone: "error" })); }} />}
                  <StarterCard agentCount={profiles.filter((p) => !p.chief).length} onCreated={(ids) => { toast(`Your team of ${ids.length} is ready`); setView("agents"); }} />
                  <SetupCard onSettings={(page) => openSettings(page)} onPractice={() => setFounderDialog("practice")} />
                </div>
              </div>
            </div>
            <div className="brain-stage">
              <ErrorBoundary label="Brain">
                <Brain
                  nodes={nodes}
                  mode={brainMode}
                  active={view === "brain" && founderDialog !== "practice"}
                  selectedId={inspectProfileId}
                  pinnedIds={pinnedIds}
                  synapses={replayState.links}
                  memoryNodes={brainMemoryNodes}
                  onPick={(id) => {
                    setInspectMemory(null);
                    setLinkedSelection(null);
                    setInspectProfileId((prev) => (prev === id ? null : id));
                  }}
                  onDoublePick={pickProfile}
                  onRendererUnavailable={() => { setBrainMode("2d"); toast("3D isn't available on this PC right now, so the Brain is showing 2D."); }}
                  onTogglePin={togglePin}
                  onPickMemory={(item) => {
                    if (item.kind === "source") { setLinkedSelection(previous => previous === item.id ? null : item.id); return; }
                    setLinkedSelection(null);
                    setInspectProfileId(null);
                    setInspectMemory((prev) => (prev?.id === item.id ? null : item));
                  }}
                />
              </ErrorBoundary>
              {sideHidden && brainDrawers}
            </div>
            <footer className="brain-dock" aria-label="Brain controls">
              <div className="brain-dock-left">
                <PlanGauges companies={planRates} />
              </div>
              <div className="brain-dock-right">
                {attention.length > 0 && <button className="ghost small brain-needs-narrow" onClick={() => { setMissionStart("needs"); setMissionOpen(true); }}>Needs you ({attention.length})</button>}
                {memoryStatus?.running && (
                  <button
                    type="button"
                    className={`ghost small brain-mem-toggle${memoryRingOn ? " on" : ""}`}
                    onClick={toggleMemoryRing}
                    title="Show recent ai-memory wiki pages and open handoffs orbiting the Brain"
                  >
                    Memory{memoryStatus.handoffs.length > 0 ? ` · ${memoryStatus.handoffs.length}` : ""}
                  </button>
                )}
              </div>
            </footer>
          </section>
        )}
        {(kept.has("agents") || view === "settings") && (
          <LazyStoreHost onOpenSettings={openSettings}>
            {kept.has("agents") && (
              <div className="keep" hidden={view !== "agents"}>
                <ErrorBoundary label="Agents">
                  <AgentsTab profiles={profiles} sessions={sessions} visible={view === "agents"} onOpen={openAnywhere} focus={agentFocus} onAsk={sendAsk} lastCode={lastCode()} workbenchRequest={workbenchRequest}
                    onPromote={(threadId, cwd) => { void markCodeThreads([threadId], cwd ?? undefined).then(() => openThread(threadId)); }} />
                </ErrorBoundary>
              </div>
            )}
            {view === "settings" && (
              <ErrorBoundary label="Settings">
                <AppSettings page={settingsAt.page} anchor={settingsAt.anchor ?? null} onPage={(page, anchor) => setSettingsAt({ page, anchor })} />
              </ErrorBoundary>
            )}
          </LazyStoreHost>
        )}
        {kept.has("code") && (
          <div className="keep" hidden={view !== "code"}>
            <ErrorBoundary label="Code">
              <LazyCodeShell
                sessions={codeSessions}
                profiles={profiles}
                profileById={profileById}
                active={active}
                activeJob={activeJob}
                crewJob={crewJob}
                current={current ?? undefined}
                codeSettings={codeSettings}
                visible={view === "code"}
                modelAsk={modelAsk}
                peekThreadId={peekThreadId}
                peekSignal={peekSignal}
                mine={mine}
                lastCwd={lastCode().cwd}
                onOpen={openThread}
                onOpenJob={(id) => { setView("code"); setActiveJob(id); }}
                onClearJob={() => setActiveJob(null)}
                onClosed={() => setActive(null)}
                onNew={(opts) => setNewOpen(opts)}
                onPeek={(t) => { setPeekThreadId(t); setPeekSignal((n) => n + 1); }}
                onSetPeek={setPeekThreadId}
                onSetCodeSettings={setCodeSettings}
                onRemoveStarter={(id) => setMine(removeStarter(id))}
              />
            </ErrorBoundary>
          </div>
        )}
        {kept.has("chats") && <div className="keep" hidden={view !== "chats"}><ErrorBoundary label="Chats"><ChatsTab experimentsRequest={experimentsRequest} /></ErrorBoundary></div>}
      </main>

      {view === "brain" && (
        <aside className="side">
          <button className="side-new" onClick={() => setNewOpen({})}>New session</button>
          {!sideHidden && brainDrawers}
          <h2>Needs you <span>{attention.length + (failedSend ? 1 : 0)}</span></h2>
          {failedSend && (
            <button type="button" className="needs" onClick={() => setFailedSend(null)} title="Click to dismiss this send failure">
              Send failed · {failedSend.target}
              <small>{failedSend.error}</small>
            </button>
          )}
          {attention.length === 0 && !failedSend ? <Empty title="All clear">Nothing is waiting on you. Questions, approvals and finished work show up here.</Empty> : attention.map((s) => (
            <button key={s.threadId} className="needs" onPointerEnter={() => void openSession(s.threadId).catch(() => undefined)} onClick={() => openAnywhere(s.threadId)}>{s.title}<small>{profileById.get(s.profileId)?.name}</small></button>
          ))}
          <h2>Every session <span>{sessions.length}</span><Hint>Code sessions and agent chats in one list. Click one and it opens where it lives: Code work in Code, a chat with an agent in Agents.</Hint></h2>
          <div className="list-filters" role="group" aria-label="Show">
            {(["all", "code", "agents", "running", "needs-you"] as const).map((f) => (
              <button key={f} className={listFilter === f ? "on" : ""} aria-pressed={listFilter === f} onClick={() => setListFilter(f)}>{{ all: "All", code: "Code", agents: "Agents", running: "Running", "needs-you": "Needs you" }[f]}</button>
            ))}
          </div>
          {(() => {
            const filtered = sessions.filter((s) => listFilter === "all" || (listFilter === "code" ? isCodeSession(s, codeState) : listFilter === "agents" ? !isCodeSession(s, codeState) : s.state === listFilter));
            return (
              <>
                {filtered.slice(0, 14).map((s) => (
                  <button key={s.threadId} className={`session-card ${s.state}`} onPointerEnter={() => void openSession(s.threadId).catch(() => undefined)} onClick={() => openAnywhere(s.threadId)}>
                    <strong>{s.title}</strong>
                    <span>{displayName(profileById.get(s.profileId)?.name ?? "")} · {isCodeSession(s, codeState) ? "Code" : "Agents"}</span>
                    <em>{STATE_LABEL[s.state]}</em>
                    <SessionLine session={s} />
                    <SessionHealth threadId={s.threadId} size={20} />
                  </button>
                ))}
                {filtered.length > 14 && (
                  <button className="list-more" onClick={() => setPaletteOpen(true)}>Showing 14 of {filtered.length} · Search all (Ctrl+K)</button>
                )}
              </>
            );
          })()}
        </aside>
      )}
      {missionOpen && (
        <ErrorBoundary label="Mission Control">
          <LazyMissionControl
            sessions={sessions}
            profiles={profiles}
            crewJobs={crewJobs}
            onOpen={openAnywhere}
            onOpenJob={(id) => { setMissionOpen(false); setCodeSettings(false); setActiveJob(id); setView("code"); }}
            onOpenQueue={() => { setMissionOpen(false); setWorkOpen("queue"); }}
            onOpenUsage={() => { setMissionOpen(false); setFounderDialog("usage"); }}
            initialFilter={missionStart}
            finished={finished}
            onRecap={() => { setMissionOpen(false); setRecapOpen(true); }}
            onClose={() => setMissionOpen(false)}
          />
        </ErrorBoundary>
      )}
      {recapOpen && <LazyDayRecap sessions={sessions} finished={finished} samples={samples} onClose={() => setRecapOpen(false)} />}
      <Toasts />
      {dropping && <div className="drop-veil" aria-hidden><span>Drop a project folder to start a Code session there</span></div>}
      {inboxOpen && (
        <ErrorBoundary label="Inbox">
          <InboxPanel items={inbox} sessions={sessions} onReview={() => { setInboxOpen(false); setWorkRecord(undefined); setWorkOpen("artifacts"); }} onClose={() => setInboxOpen(false)} onClear={(ids) => setCleared((c) => new Set([...c, ...ids]))}
            onOpen={(item: InboxItem) => { setInboxOpen(false); if (item.kind === "done") setCleared((c) => new Set([...c, item.id])); openAnywhere(item.threadId); }} />
        </ErrorBoundary>
      )}
      {shortcutsOpen && <ShortcutsSheet onClose={() => setShortcutsOpen(false)} />}
      {workOpen && (
        <ErrorBoundary label="Work">
          <LazyWorkPanel profiles={profiles} defaultCwd={lastCode().cwd} initialTab={workOpen} initialRecordId={workRecord} reviewItems={inbox} onClose={() => { setWorkRecord(undefined); setWorkOpen(false); }}
            onOpen={(t, message) => { setWorkRecord(undefined); setWorkOpen(false); if (message) requestArtifactSource(t, message); openAnywhere(t); }} onOpenSettings={openSettings}
            onUseArtifact={source => { setWorkRecord(undefined); draftWithSource({ ...source, id: `artifact:${source.id}`, kind: "artifact", health: "ready",
              destination: { drawer: "artifacts" } }); }} />
        </ErrorBoundary>
      )}

      {founderDialog === "brief" && <LazyOperatingBrief open live={{ loaded: loaded && connected, profiles, sessions, finished, failedSend }}
        selected={briefSelection} onSelect={setBriefSelection} onOpenSource={openBriefSource} onDraft={draftWithSource} onClose={() => setFounderDialog(null)} />}
      {founderDialog === "usage" && <LazyUsageEvidence sessions={sessions} profiles={profiles}
        onOpen={threadId => { setFounderDialog(null); openAnywhere(threadId); }} onClose={() => setFounderDialog(null)} />}
      {founderDialog === "practice" && <LazyPracticeWorkspace onClose={() => setFounderDialog(null)} />}
      {paletteOpen && <Palette sessions={sessions} profiles={profiles} onClose={() => setPaletteOpen(false)} go={(next) => { setView(next); setPaletteOpen(false); }} settings={(page) => { openSettings(page); setPaletteOpen(false); }} open={(threadId) => { openAnywhere(threadId); setPaletteOpen(false); }} newSession={() => { setPaletteOpen(false); setNewOpen({}); }}
        extra={[
          { key: "M", label: "Switch model (in Code)", aliases: "change provider engine model picker", run: () => { setPaletteOpen(false); setView("code"); setModelAsk((n) => n + 1); } },
          { key: "", label: "New Chats room", aliases: "council multi model room", run: () => { setPaletteOpen(false); setView("chats"); window.setTimeout(() => window.dispatchEvent(new Event("kerr:chats-new")), 40); } },
          { key: "", label: "Toggle Terminal (Ctrl+`)", aliases: "shell console bash powershell", run: () => { setPaletteOpen(false); setView("code"); window.setTimeout(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "`", ctrlKey: true })), 40); } },
          { key: "", label: "Toggle Side chat (Ctrl+;)", aliases: "ask on the side drawer", run: () => { setPaletteOpen(false); window.dispatchEvent(new KeyboardEvent("keydown", { key: ";", ctrlKey: true })); } },
          { key: "", label: currentTheme() === "alabaster" ? "Switch to Dark theme" : "Switch to Light theme (Alabaster)", aliases: "dark mode light mode day night", run: () => {
            const cur = currentTheme();
            if (cur === "alabaster") {
              let back: ThemeId = "slate";
              try { const saved = localStorage.getItem("kerr.lastDarkTheme"); if (saved && THEMES.some((t) => t.id === saved && saved !== "alabaster")) back = saved as ThemeId; } catch { /* ok */ }
              setTheme(back);
            } else {
              try { localStorage.setItem("kerr.lastDarkTheme", cur); } catch { /* ok */ }
              setTheme("alabaster");
            }
            setPaletteOpen(false);
          } },
          { key: "I", label: "Inbox", run: () => { setPaletteOpen(false); setInboxOpen(true); } },
          { key: "?", label: "Keyboard shortcuts", run: () => { setPaletteOpen(false); setShortcutsOpen(true); } },
          { key: "", label: "Text bigger", run: () => updateDisplay(stepScale(display, 1)) },
          { key: "", label: "Text smaller", run: () => updateDisplay(stepScale(display, -1)) },
          { key: "", label: "Text default size", run: () => updateDisplay(stepScale(display, 0)) },
          { key: "", label: display.compact ? "Comfortable spacing" : "Compact spacing", run: () => updateDisplay({ ...display, compact: !display.compact }) },
          { key: "", label: "Focus mode (in a Code session)", run: () => { setPaletteOpen(false); window.dispatchEvent(new KeyboardEvent("keydown", { key: "F", ctrlKey: true, shiftKey: true })); } },
          { key: "", label: "Connect AI tools", run: () => { setPaletteOpen(false); openSettings("ai"); } },
          { key: "", label: "Connect your phone (QR code)", run: () => { setPaletteOpen(false); openSettings("devices", "phones"); } },
          { key: "", label: "Take the tour", run: () => { setPaletteOpen(false); startTour(); } },
          { key: "", label: "Add an API key", run: () => { setPaletteOpen(false); setAddingKey({ opener: null }); } },
          { key: "", label: "Work queue: the overnight queue", run: () => { setPaletteOpen(false); setWorkOpen("queue"); } },
          { key: "", label: "Department charters", aliases: "budget owner gaps lasting responsibility", run: () => { setPaletteOpen(false); setWorkOpen("charters"); } },
          { key: "", label: "Recurring operations queue", aliases: "ops intake duplicates deadlines quote requests", run: () => { setPaletteOpen(false); setWorkOpen("ops"); } },
          { key: "", label: "Private business tool bundles", aliases: "package review app sanitize pii", run: () => { setPaletteOpen(false); setWorkOpen("bundles"); } },
          { key: "", label: "Failure regressions", aliases: "saved failures reopen goal undo checkpoint", run: () => { setPaletteOpen(false); setWorkOpen("regressions"); } },
          { key: "", label: "Capture & Share", aliases: "windows share send to window capture screenshot dictation drafts", run: () => { setPaletteOpen(false); setWorkOpen("capture"); } },
          { key: "", label: "Debug Comparator", aliases: "hypotheses fixture replay before after multi-repo project actions", run: () => { setPaletteOpen(false); setWorkOpen("debug"); } },
          { key: "", label: "Selective Review & Safe Undo", aliases: "comment fork multi-selection batch edit safe undo queue recall", run: () => { setPaletteOpen(false); setWorkOpen("selective"); } },
          { key: "", label: "Delegation Inbox", aliases: "read-only advisor qa builder follow-up discoveries handoff budget", run: () => { setPaletteOpen(false); setWorkOpen("delegation"); } },
          { key: "", label: "Quiet Routines & Workspace Layout", aliases: "quiet check partial coverage field guide rehearsal plain-language layout focus park sessions", run: () => { setPaletteOpen(false); setWorkOpen("quiet"); } },
          { key: "", label: "Operating brief", aliases: "attention needs a decision personal notes tasks capture", run: () => { setPaletteOpen(false); setFounderDialog("brief"); } },
          { key: "", label: "Review outputs", aliases: "artifact review queue changed since review revisions", run: () => { setPaletteOpen(false); setWorkRecord(undefined); setWorkOpen("artifacts"); } },
          { key: "", label: "Department workbench", aliases: "team assignments blockers handoffs agents", run: () => { setPaletteOpen(false); setView("agents"); setWorkbenchRequest(n => n + 1); } },
          { key: "", label: "Connection health", aliases: "status verify repair integrations providers", run: () => { setPaletteOpen(false); openSettings("engines", "connection-health"); } },
          { key: "", label: "Usage and evidence", aliases: "session receipt billing cost activity timeline", run: () => { setPaletteOpen(false); setFounderDialog("usage"); } },
          { key: "", label: "Practice workspace", aliases: "sample demo onboarding tour", run: () => { setPaletteOpen(false); setFounderDialog("practice"); } },
          { key: "", label: "Skills and packs", aliases: "templates catalog install", run: () => { setPaletteOpen(false); setWorkOpen("packs"); } },
          { key: "", label: "Signals", aliases: "radar research freshness scan", run: () => { setPaletteOpen(false); setWorkOpen("radar"); } },
          { key: "", label: "New scratch workspace (No project)", aliases: "no project scratch empty sandbox temporary folder", run: () => {
            setPaletteOpen(false);
            void createScratchProject().then((created) => {
              setView("code");
              setNewOpen({ cwd: created.path });
              toast(`Created ${created.name}`);
            }, (err: unknown) => toast(err instanceof Error ? err.message : String(err), { tone: "error" }));
          } },
          { key: "", label: "Project portfolio", aliases: "code projects pipeline stages", run: () => { setPaletteOpen(false); setView("code"); requestProjectPortfolio(); } },
          { key: "", label: "Decision experiments", aliases: "chats hypothesis compare evidence test ledger", run: () => { setPaletteOpen(false); setView("chats"); setExperimentsRequest(n => n + 1); } },
          { key: "", label: "Linked work and evidence", aliases: "memory neighborhood handoffs project sources", run: () => { setPaletteOpen(false); setView("brain"); setInspectMemory(null); setGraphLinks(true); setInspectProfileId(inspectProfileId ?? chief ?? profiles[0]?.id ?? null); } },
          { key: "", label: "Artifacts: generated images, files and links", run: () => { setPaletteOpen(false); setWorkOpen("artifacts"); } },
          { key: "", label: "Spec runner: approved requirements, design and tasks", run: () => { setPaletteOpen(false); setWorkOpen("spec"); } },
          { key: "", label: "Research campaigns: multi-cycle cited research", run: () => { setPaletteOpen(false); setWorkOpen("research"); } },
          { key: "", label: "Auto-improvement: measured keep or revert runs", run: () => { setPaletteOpen(false); setWorkOpen("improve"); } },
          { key: "", label: "API-key credential pools", run: () => { setPaletteOpen(false); setWorkOpen("pools"); } },
          { key: "", label: "Voice dock: talk to your agent", run: () => { setPaletteOpen(false); setVoiceOpen(true); } },
          { key: "", label: "Routines", aliases: "scheduled automations workflow map version history", run: () => { setPaletteOpen(false); setWorkOpen("routines"); } },
          { key: "", label: "Work: fix a GitHub issue", run: () => { setPaletteOpen(false); setWorkOpen("github"); } },
          { key: "", label: "Work: Kerr Bench", run: () => { setPaletteOpen(false); setWorkOpen("bench"); } },
          { key: "", label: "Work: your commands", run: () => { setPaletteOpen(false); setWorkOpen("commands"); } },
          { key: "", label: "Work: shared memory (ai-memory)", run: () => { setPaletteOpen(false); setWorkOpen("memory"); } },
          { key: "", label: "Work: budget and what Kerr does on its own", run: () => { setPaletteOpen(false); setWorkOpen("rules"); } },
          ...THEMES.map((t) => ({ key: "", label: `Theme: ${t.label} (${t.hint.toLowerCase()})`, run: () => { setTheme(t.id); setPaletteOpen(false); } })),
          { key: "", label: soundsOn() ? "Turn interface sounds off" : "Turn interface sounds on", run: () => { setSounds(!soundsOn()); setPaletteOpen(false); } },
          { key: "", label: "Look: theme and sound", run: () => { setPaletteOpen(false); setWorkOpen("look"); } },
          { key: "", label: "Activity: what needs you, what's running and the work queue", run: () => { setPaletteOpen(false); setMissionOpen(true); } },
          { key: "", label: "Day recap", run: () => { setPaletteOpen(false); setRecapOpen(true); } },
          { key: "", label: "Model duel: one prompt, two models", run: () => { setPaletteOpen(false); setWorkOpen("duel"); } },
          ...(window.ogb?.kerrWin ? [{ key: "", label: "Mini HUD: always-on-top agents and approvals", run: () => { setPaletteOpen(false); void window.ogb?.kerrWin?.hud(); } }] : []),
          ...(running > 0 ? [{ key: "", label: `Stop all (${running} running)`, run: () => { setPaletteOpen(false); stopAll(); } }] : []),
          ...[...STARTERS, ...mine].map((s) => ({ key: "", label: `Start: ${s.label}`, run: () => { setPaletteOpen(false); setNewOpen({ cwd: lastCode().cwd ?? undefined, starter: s }); } })),
        ]} />}
      {welcome && founderDialog !== "practice" && <LazyWelcome onDone={() => { setWelcome(false); setView("brain"); }}
        onPractice={() => setFounderDialog("practice")} />}
      {touring && !boot && !welcome && <Tour key={tourRun} onDone={() => setTouring(false)} />}
      {addingKey && <Suspense fallback={null}><AddApiKey opener={addingKey.opener} onClose={() => setAddingKey(null)} /></Suspense>}
      {newOpen && <NewSession profiles={profiles} sessions={codeSessions} initialCwd={newOpen.cwd} starter={newOpen.starter} onClose={() => setNewOpen(false)} onCreated={(threadId, profileId) => { setNewOpen(false); try { localStorage.setItem("kerr.lastCodeAgent", profileId); } catch { /* ok */ } void markCodeThreads([threadId]).catch(() => undefined); openThread(threadId); }} />}
      {voiceOpen && <LazyVoiceDock open onClose={() => setVoiceOpen(false)} context={voiceContext} onAsk={askVoice} task={running > 0 ? `${running} ${running === 1 ? "session" : "sessions"} running` : undefined} />}

    </div>
  );
}

/** The Brain's opening line, by the hour on this computer. */
const greeting = () => {
  const h = new Date().getHours();
  return h < 5 ? "Working late." : h < 12 ? "Good morning." : h < 18 ? "Good afternoon." : "Good evening.";
};

function Palette({ sessions, profiles, onClose, go, settings, open, newSession, extra = [] }: { sessions: Session[]; profiles: Profile[]; onClose: () => void; go: (view: View) => void; settings: (page: KerrSettingsPage) => void; open: (threadId: string) => void; newSession: () => void; extra?: { key: string; label: string; aliases?: string; run: () => void }[] }) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"all" | "actions" | "sessions">("all");
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const actions = useMemo<Array<{ key: string; label: string; aliases?: string; run: () => void }>>(() => [
    { key: "B", label: "Brain", run: () => go("brain") },
    { key: "A", label: "Agents", run: () => go("agents") },
    { key: "H", label: "Chats", run: () => go("chats") },
    { key: "C", label: "Code", run: () => go("code") },
    { key: "E", label: "Engines and billing", run: () => settings("engines") },
    { key: "N", label: "New session", run: newSession },
    { key: "S", label: "Settings", run: () => settings("ai") },
    { key: "P", label: "Connect apps", run: () => settings("apps") },
    ...extra,
  ], [go, settings, newSession, extra]);
  const profileNames = useMemo(() => new Map(profiles.map((p) => [p.id, p.name])), [profiles]);
  const q = query.trim().toLowerCase();
  type PaletteItem = { id: string; kind: "action" | "session" | "hit"; label: string; hint: string; aliases?: string; state?: Session["state"]; run: () => void; threadId?: string; snippet?: string };
  // Inside every conversation: full-text hits for three or more letters, after a short pause in typing.
  const [hits, setHits] = useState<{ threadId: string; snippet: string; task?: string; name?: string }[]>([]);
  useEffect(() => {
    if (q.length < 3) { setHits([]); return; }
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      fetch(`/api/search?${new URLSearchParams({ q, limit: "8" })}`, { signal: ctrl.signal }).then((r) => r.json())
        .then((b: { hits?: typeof hits }) => setHits(Array.isArray(b.hits) ? b.hits : []), () => undefined);
    }, 220);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [q]);
  const items = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [
      ...(scope !== "sessions" ? actions.map((a): PaletteItem => ({ id: a.label, kind: "action", label: a.label, hint: a.key, aliases: a.aliases, run: a.run })) : []),
      ...(scope !== "actions" ? sessions.map((s): PaletteItem => ({ id: s.threadId, kind: "session", label: s.title, hint: profileNames.get(s.profileId) ?? "", state: s.state, run: () => open(s.threadId), threadId: s.threadId })) : []),
    ].filter((item) => {
      const searchable = `${item.label} ${item.hint} ${item.aliases ?? ""}`.toLowerCase();
      return !q || q.split(/\s+/).every((word) => searchable.includes(word));
    });
    if (scope !== "actions" && hits.length) {
      const seenThreads = new Set(out.map((i) => i.id));
      for (const h of hits) {
        if (seenThreads.has(`hit-${h.threadId}`)) continue;
        seenThreads.add(`hit-${h.threadId}`);
        const title = sessions.find((s) => s.threadId === h.threadId)?.title ?? h.task ?? "Conversation";
        out.push({ id: `hit-${h.threadId}`, kind: "hit", label: `${title}: ${h.snippet.replace(/\s+/g, " ").slice(0, 90)}`, hint: "In chat", threadId: h.threadId, snippet: h.snippet,
          run: () => { open(h.threadId); window.setTimeout(() => window.dispatchEvent(new CustomEvent(FIND_EVENT, { detail: { threadId: h.threadId, query: q } })), 60); } });
      }
    }
    return out;
  }, [scope, actions, sessions, profileNames, q, hits, open]);

  const voice = useKerrDictation({ draftId: "kerr-palette", text: query, onText: (text) => { setQuery(text); setIndex(0); } });
  const stopVoice = voice.stop;
  useEffect(() => stopVoice, [stopVoice]);
  useDialog(onClose);
  const visibleItems = useMemo(() => items.slice(0, 60), [items]);
  const activeIndex = visibleItems.length ? Math.min(index, visibleItems.length - 1) : 0;
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`button[data-palette-idx="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);
  return (
    <div className="scrim palette-scrim" onMouseDown={onClose}>
      <div className={`palette glass${voice.recording ? " listening" : ""}`} role="dialog" aria-modal="true" aria-label="Command palette" onMouseDown={(event) => event.stopPropagation()}>
        <div className="palette-input">
        <Icon.Search size={17} className="palette-glyph" aria-hidden />
        <input
          autoFocus
          value={query}
          placeholder={voice.recording ? "Listening…" : "Search commands or sessions (Alt+letter to jump)"}
          onChange={(event) => { setQuery(event.target.value); setIndex(0); }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape") { event.preventDefault(); onClose(); }
            else if (event.key === "ArrowDown") { event.preventDefault(); if (visibleItems.length) setIndex((i) => Math.min(i + 1, visibleItems.length - 1)); }
            else if (event.key === "ArrowUp") { event.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); }
            else if (event.key === "Home") { event.preventDefault(); setIndex(0); }
            else if (event.key === "End") { event.preventDefault(); if (visibleItems.length) setIndex(visibleItems.length - 1); }
            else if (event.key === "Enter") visibleItems[activeIndex]?.run();
            else if (!query && event.altKey && event.key.length === 1) {
              const hit = actions.find((a) => a.key === event.key.toUpperCase());
              if (hit) { event.preventDefault(); hit.run(); }
            }
          }}
        />
        {voice.ready && (
          <button type="button" className={`palette-mic${voice.recording ? " on" : ""}`} onClick={voice.toggle} aria-pressed={voice.recording} aria-label={voice.recording ? "Stop listening" : "Speak a command"} title={voice.recording ? "Stop listening" : "Speak a command"}>
            <Icon.Mic size={16} aria-hidden />
          </button>
        )}
        <kbd className="palette-esc">Esc</kbd>
        </div>
        <div className="palette-scopes" role="tablist" aria-label="Filter palette">
          {(["all", "actions", "sessions"] as const).map((s) => (
            <button key={s} type="button" role="tab" aria-selected={scope === s} className={scope === s ? "on" : ""} onClick={() => { setScope(s); setIndex(0); }}>
              {s === "all" ? "All" : s === "actions" ? "Actions" : "Sessions"}
            </button>
          ))}
        </div>
        <Waveform live={voice.recording} />
        <div className="palette-split">
        <ul ref={listRef}>
          {visibleItems.length === 0 ? (
            <li className="palette-empty">No matching commands or sessions</li>
          ) : visibleItems.map((item, i) => {
            const prevKind = i > 0 ? visibleItems[i - 1]!.kind : null;
            const showGroup = scope === "all" && item.kind !== prevKind;
            const groupLabel = item.kind === "action" ? "Quick actions" : item.kind === "session" ? "Sessions" : "In chat";
            return (
              <li key={item.id}>
                {showGroup && <div className="palette-group">{groupLabel}</div>}
                <button data-palette-idx={i} className={i === activeIndex ? "on" : ""} onMouseEnter={() => setIndex(i)} onClick={item.run}>
                  <span className="palette-row-lead">
                    {item.kind === "session" && <i className={`state ${item.state ?? "idle"}`} aria-hidden />}
                    {item.kind === "action" && <i className="palette-kind-dot" aria-hidden />}
                    {item.kind === "hit" && <Icon.Search size={12} aria-hidden className="palette-hit-ico" />}
                    <span className="palette-row-label">{item.label}</span>
                  </span>
                  {item.hint && <kbd>{item.hint}</kbd>}
                </button>
              </li>
            );
          })}
        </ul>
        <PalettePreview item={visibleItems[activeIndex]} sessions={sessions} profiles={profiles} query={q} />
        </div>
        <div className="palette-foot">
          <span>↑↓ Navigate · ↵ Open · Esc Close</span>
          <span className="palette-foot-count" role="status" aria-live="polite">{items.length} {items.length === 1 ? "result" : "results"}</span>
        </div>
      </div>
    </div>
  );
}

/** The palette's right side: what the highlighted line will open, before you open it. */
function PalettePreview({ item, sessions, profiles, query }: { item?: { label: string; hint: string; threadId?: string; snippet?: string }; sessions: Session[]; profiles: Profile[]; query: string }) {
  const session = item?.threadId ? sessions.find((s) => s.threadId === item.threadId) : undefined;
  const rows = useKerr((s) => (item?.threadId ? s.rows[item.threadId] : undefined));
  const live = useKerr((s) => (item?.threadId ? Boolean(s.live[item.threadId]) : false));
  useEffect(() => { if (item?.threadId && !rowsOf(item.threadId)) { const t = window.setTimeout(() => void openSession(item.threadId!).catch(() => undefined), 180); return () => window.clearTimeout(t); } return undefined; }, [item?.threadId]);
  if (!item) return <aside className="palette-preview" />;
  if (!session) return <aside className="palette-preview"><p className="eyebrow">Action</p><h4>{item.label}</h4>{item.hint && <p className="quiet">Shortcut: <kbd>{item.hint}</kbd></p>}</aside>;
  const todos = rows ? latestTodos(rows) : null;
  const lastAgent = rows ? [...rows].reverse().find((r) => r.kind === "agent") : undefined;
  const words = query.split(/\s+/).filter((w) => w.length > 2);
  const mark = (text: string) => {
    if (!words.length) return text;
    const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
    return text.split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
  };
  return (
    <aside className="palette-preview">
      <p className="eyebrow">{STATE_LABEL[session.state]}</p>
      <h4>{session.title || "Session"}</h4>
      <p className="quiet">{profiles.find((p) => p.id === session.profileId)?.name ?? "Agent"}{session.cwd ? ` · ${folderName(session.cwd)}` : ""}</p>
      <SessionHealth threadId={session.threadId} size={30} />
      {item.snippet ? <blockquote className="pp-snippet">{mark(item.snippet.replace(/\s+/g, " ").slice(0, 260))}</blockquote>
        : <p className="pp-step">{plainStatus(session, rows, todos, live)}</p>}
      {todos && <p className="quiet small-text">{todos.filter((t) => t.status === "completed").length} of {todos.length} steps done</p>}
      {!item.snippet && lastAgent?.kind === "agent" && <p className="pp-last">{lastAgent.text.replace(/\s+/g, " ").slice(0, 220)}</p>}
      {!rows && <Skeleton label="Reading the session" lines={3} />}
    </aside>
  );
}

function NewSession({ profiles, sessions, initialCwd, starter: initialStarter, onClose, onCreated }: { profiles: Profile[]; sessions: Session[]; initialCwd?: string; starter?: Starter; onClose: () => void; onCreated: (threadId: string, profileId: string) => void }) {
  useDialog(onClose);
  // Remembers the agent you last started Code work with, and offers your recent project folders.
  const [profileId, setProfileId] = useState(() => { const last = lastCode().profileId; return last && profiles.some((p) => p.id === last) ? last : profiles.find((p) => p.chief)?.id ?? profiles[0]?.id ?? ""; });
  const [starter, setStarter] = useState<Starter | null>(initialStarter ?? null);
  const [title, setTitle] = useState(initialStarter?.title ?? "");
  const [cwd, setCwd] = useState(() => { if (initialCwd) return initialCwd; try { return localStorage.getItem("kerr.lastProject") ?? ""; } catch { return ""; } });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copy, setCopy] = useState(true);
  const instances = useInstances();
  // The desktop app's own folder picker; a browser or a remote window types the path instead.
  const pickFolder = window.ogb?.remoteClient?.active ? undefined : window.ogb?.pickFolder;
  const recent = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    const add = (path: string | null | undefined) => { const p = path?.replace(/[\\/]\.kerr-worktrees[\\/].*$|[\\/]worktrees[\\/][^\\/]+$/i, ""); if (p && !isAgentFolder(p) && !seen.has(p.toLowerCase())) { seen.add(p.toLowerCase()); out.push(p); } };
    try { add(localStorage.getItem("kerr.lastProject")); } catch { /* none */ }
    for (const s of [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)) add(s.cwd);
    return out.slice(0, 5);
  }, [sessions]);
  return (
    <div className="scrim" onMouseDown={onClose}>
      <form
        className="palette sheet new-session"
        role="dialog"
        aria-modal="true"
        aria-label="New session"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={async (event) => {
          event.preventDefault();
          if (!profileId || !title.trim()) return;
          setBusy(true);
          setError(null);
          try {
            let folder = cwd.trim() || undefined;
            if (folder && copy) {
              folder = await isolatedCodeFolder(folder, title.trim());
            }
            const threadId = await createSession(profileId, title.trim(), folder);
            try { if (cwd.trim()) localStorage.setItem("kerr.lastProject", cwd.trim()); } catch { /* storage unavailable */ }
            // The project's remembered model, if you switched one of its sessions before.
            const remembered = projectPrefs(cwd.trim() || null).model;
            if (remembered) await switchModel(profileId, threadId, remembered).catch(() => toast("Couldn't start on this project's usual model; using the agent's", { tone: "error" }));
            // Pick the model for me (Work, Budget & auto): by how big the job is and what is left on each plan.
            else if (opsState().settings.router) {
              const route = routeModel(`${title}\n${starter?.prompt ?? ""}`, await loadModels().catch(() => []));
              if (route) await switchModel(profileId, threadId, { instanceId: route.pick.instanceId, model: route.pick.model }).then(() => toast(`Model: ${route.pick.label}, ${route.why}`), () => undefined);
            }
            // A starter job's prompt waits in the composer, ready to send or edit.
            if (starter) setPendingDraft(threadId, starter.prompt);
            // Pre-load compact project wiki briefing from local ai-memory for turn 1 (non-blocking, fail-open).
            if (folder) void fetchMemoryBriefing(cwd.trim() || folder).then((note) => { if (note) setHandoff(threadId, note); });
            onCreated(threadId, profileId);
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure));
            setBusy(false);
          }
        }}
      >
        <h2>New session</h2>
        <div className="starter-chips" role="group" aria-label="Starter jobs">
          {[...STARTERS, ...myStarters()].map((s) => <button key={s.id} type="button" className={starter?.id === s.id ? "on" : ""} aria-pressed={starter?.id === s.id} onClick={() => { setStarter(starter?.id === s.id ? null : s); setTitle(starter?.id === s.id ? "" : s.title); }}>{s.label}</button>)}
        </div>
        <label>Task<input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} placeholder="What should this session do?" /></label>
        {starter && <small className="quiet">The composer opens with a ready prompt for this job. Edit it or press Enter.</small>}
        <label>Agent
          <MenuSelect label="Agent" value={profileId} onChange={setProfileId}
            options={profiles.map((p) => { const m = modelInfo(instances, null, p.model); return { value: p.id, label: displayName(p.name), hint: `${m.label}${m.access ? ` (${accessLabel(m.access)})` : ""}` }; })} />
        </label>
        <label>Project folder <small>optional: the repo the agent works in. You can also drop a folder onto Kerr.</small>
          <span className="folder-field">
            <input value={cwd} onChange={(event) => setCwd(event.target.value)} placeholder="C:\Users\you\repos\project" className="mono" />
            {pickFolder && <button type="button" onClick={async () => { const picked = await pickFolder(cwd.trim() || undefined).catch(() => null); if (picked) setCwd(picked); }}>Browse…</button>}
            <button type="button" title="Create an isolated zero-repo scratch folder" onClick={async () => {
              try {
                const created = await createScratchProject(title.trim() || undefined);
                setCwd(created.path);
                setCopy(false);
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            }}>No project</button>
          </span>
        </label>
        {recent.length > 0 && (
          <div className="recent-folders" role="group" aria-label="Recent projects">
            {recent.map((path) => <button key={path} type="button" className={cwd.trim().toLowerCase() === path.toLowerCase() ? "on" : ""} title={path} onClick={() => setCwd(path)}>{folderName(path)}</button>)}
          </div>
        )}
        {cwd.trim() && (
          <div className="segmented isolation" role="radiogroup" aria-label="Where the session works">
            <button type="button" role="radio" aria-checked={copy} className={copy ? "on" : ""} onClick={() => setCopy(true)}>Separate copy</button>
            <button type="button" role="radio" aria-checked={!copy} className={!copy ? "on" : ""} onClick={() => setCopy(false)}>This folder</button>
            <Hint>A separate copy is a git worktree on its own branch: the agent can change anything without touching your checkout or other sessions, and you merge what you keep.</Hint>
          </div>
        )}
        {cwd.trim() && <small className="quiet">{copy ? "Works on its own Git branch in a separate folder. Choose This folder to work directly in the original." : "Works directly in the folder, on whatever is checked out."}</small>}
        {error && <ErrorWithFix message={error} />}
        <div className="sheet-actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy || !title.trim()}>{busy ? "Starting" : "Start session"}</button>
        </div>
      </form>
    </div>
  );
}

/** A session card's second line: subscribes locally to this thread's rows & live state so root App never re-renders. */
function SessionLine({ session }: { session: Session }) {
  const rows = useKerr((s) => s.rows[session.threadId]);
  const streaming = useKerr((s) => Boolean(s.live[session.threadId]));
  if (!rows) return null;
  const line = plainStatus(session, rows, latestTodos(rows), streaming);
  return line === "Idle" ? null : <small className="session-line">{line}</small>;
}

/** Whether a media query matches now, kept current as the window changes. */
function useMediaQuery(query: string): boolean {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const list = matchMedia(query);
    const update = () => setOn(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return on;
}

function watchCodeDrafts(onChange: () => void) {
  window.addEventListener(SAVED_DRAFT_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => { window.removeEventListener(SAVED_DRAFT_EVENT, onChange); window.removeEventListener("storage", onChange); };
}

function DecisionStrip({ decisions, onOpen, codeSessions, activeCode, onOpenCode, onOpenChats, failedSend, onDismissFailedSend, hideWhenClear = false }: {
  decisions: readonly Decision[];
  onOpen: (threadId: string) => void;
  codeSessions: readonly Session[];
  activeCode: string | null;
  onOpenCode: (threadId: string) => void;
  onOpenChats: () => void;
  failedSend?: FailedSendNotice | null;
  onDismissFailedSend?: () => void;
  hideWhenClear?: boolean;
}) {
  const chatDraft = useLatestChatDraft();
  const codeDraft = useSyncExternalStore(watchCodeDrafts, () =>
    (activeCode && hasSavedDraft(activeCode) ? codeSessions.find((session) => session.threadId === activeCode) : undefined)
      ?? codeSessions.find((session) => hasSavedDraft(session.threadId)));
  if (!decisions.length && !chatDraft && !codeDraft && !failedSend) {
    if (hideWhenClear) return null;
    return <p className="decision-strip clear" role="status">All clear. Nothing is waiting on you.</p>;
  }
  return (
    <section className="decision-strip" aria-label="Next for you">
      <h2>Next for you</h2>
      <ol>
        {failedSend && (
          <li className="failed">
            <button type="button" onClick={onDismissFailedSend}>
              <strong>Send failed</strong> {failedSend.target}
              <span className="quiet"> · {failedSend.error} · Dismiss</span>
            </button>
          </li>
        )}
        {decisions.slice(0, 3).map((d) => (
          <li key={d.threadId} className={d.kind}>
            <button type="button" onClick={() => onOpen(d.threadId)}>
              <strong>{d.kind === "needs-you" ? "Decide" : "Failed"}</strong> {d.title}
              <span className="quiet"> · {d.owner} · since {new Date(d.since).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span>
            </button>
          </li>
        ))}
        {chatDraft && <li><button type="button" onClick={() => {
          requestResumeChatDraft(chatDraft.chatId);
          onOpenChats();
        }}><strong>Resume Chats draft</strong> <span className="quiet">· {chatDraft.title}</span></button></li>}
        {codeDraft && <li><button type="button" onClick={() => onOpenCode(codeDraft.threadId)}>
          <strong>Resume Code draft</strong> <span className="quiet">· {codeDraft.title || "Code session"}</span>
        </button></li>}
      </ol>
      {decisions.length > 3 && <p className="quiet">{decisions.length - 3} more in Activity</p>}
    </section>
  );
}
