// Mobile-first Kerr Phone web app (#phone): zero-account encrypted remote control for Kerr on your PC.
// Pairs via single-use QR code (#phone&code=XXX-XXX -> HttpOnly Secure cookie) and gives thumb-friendly
// access to Approvals & Sessions (Now), Smart Ask, Multi-Model Chats, Agents, and Routines.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Activity, ArrowLeft, Bell, BellOff, Bot, CalendarClock, Check, Code2, Download, LogOut, MessageSquare,
  Mic, Play, Plus, RefreshCw, Send, ShieldAlert, Sparkles, Square, Volume2, VolumeX, X,
} from "lucide-react";
import { PhoneCodeTab } from "./PhoneCodeTab";
import { loadProjects, markCodeThreads } from "./org-client";
import {
  connect, createSession, interrupt, latestTodos, openSession, respond, send, useKerr, useKerrLive,
  type Profile, type Row, type Session,
} from "./client";
import {
  ask as askChat, createChat, listChats, loadChat, MODE_LABEL, modeOf, stop as stopChat,
  waitForChat, type Chat, type ChatSummary, type Mode, type Question,
} from "./chats-client";
import {
  describeSchedule, formatNextRun, loadRoutines, runRoutineNow, toggleRoutine,
  type RoutineItem,
} from "./routines-client";
import { isRiskyAsk } from "./liveliness";
import { checkPhoneSession, detectPhoneLabel, pairWithCode, parsePhoneHash, signOutPhone } from "./phone-auth";
import { speakText, speechAvailable, stopSpeaking, useSpeakingId } from "./voice";
import {
  fetchAgentOutcomes,
  requestServerRoute,
  routeByComplexity,
  selectEffectiveAutoRoute,
  sendWithFailover,
  type AgentOutcomesByBot,
  type ComplexityRouteResult,
} from "./complexity-router";
import { useBilling } from "./use-billing";
import { approveJob, canApproveMobileCopy, evaluateJobApproval, listJobs, type JobRecord } from "./jobs-client";
import { useAgentSpeeds } from "./agent-speeds";
import { useKerrDictation } from "./dictation";
import "./founderos.css";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const SPEC_MODE_PREFIX = "[SPEC MODE: Plan only, do NOT edit files yet. Output: 1) Files to change, 2) Exact steps, 3) Verification command. Wait for approval before making edits.]\n\n";

function tapHaptic(ms = 10): void {
  try { navigator.vibrate?.(ms); } catch { /* ignore */ }
}

type PhoneTab = "now" | "code" | "ask" | "chats" | "agents";

const PHONE_MODES: Mode[] = ["compare", "research", "consensus", "boardroom", "premortem", "debate", "forecast"];
const ALERTS_KEY = "kerr.phone.alerts";

function readAlertsPref(): boolean {
  try { return localStorage.getItem(ALERTS_KEY) !== "off"; } catch { return true; }
}

function playAlertTone(urgent: boolean): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = urgent ? 740 : 540;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (urgent ? 0.22 : 0.14));
    osc.onended = () => { void ctx.close().catch(() => {}); };
  } catch { /* audio blocked before gesture */ }
}

function bestAnswerText(q: Question): string {
  const settled = q.posts.filter((p) => !p.failed && p.text.trim());
  if (q.outcome?.kind === "winner" || q.outcome?.kind === "single" || q.outcome?.kind === "grounded" || q.outcome?.kind === "synthesis") {
    const key = q.outcome.memberKey;
    const match = [...settled].reverse().find((p) => p.memberKey === key);
    if (match) return match.text;
  }
  if (q.outcome?.kind === "summary") {
    const { memberKey, step } = q.outcome;
    const match = [...settled].reverse().find((p) => p.memberKey === memberKey && p.step === step)
      ?? [...settled].reverse().find((p) => p.memberKey === memberKey);
    if (match) return match.text;
  }
  return settled[settled.length - 1]?.text ?? "";
}

export function PhoneApp() {
  const [authState, setAuthState] = useState<"checking" | "pairing" | "paired" | "unpaired">("checking");
  const [authError, setAuthError] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState("");
  const [deviceLabel, setDeviceLabel] = useState<string | null>(null);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState<boolean>(() =>
    typeof window !== "undefined" && (
      window.matchMedia?.("(display-mode: standalone)")?.matches ||
      Boolean((navigator as { standalone?: boolean }).standalone)
    ),
  );

  // Register lightweight PWA shell service worker and listen for native Install prompt.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if ("serviceWorker" in navigator && (window.isSecureContext || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
      navigator.serviceWorker.register("/kerr-sw.js", { scope: "/" }).catch(() => undefined);
    }
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstallPrompt(null);
      setIsStandalone(true);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const triggerInstall = async () => {
    if (!installPrompt) return;
    tapHaptic(14);
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice.catch(() => ({ outcome: "dismissed" as const }));
    if (choice.outcome === "accepted") setInstallPrompt(null);
  };

  useEffect(() => {
    let cancelled = false;
    const boot = async () => {
      const { code } = parsePhoneHash(window.location.hash);
      if (code) {
        // Immediately strip the one-time code from URL/history so screenshots & reloads never retain it.
        try { window.history.replaceState(null, "", "#phone"); } catch { /* ignore */ }
        setAuthState("pairing");
        const label = detectPhoneLabel(navigator.userAgent);
        const result = await pairWithCode(code, label);
        if (cancelled) return;
        if (result.ok) {
          setDeviceLabel(result.label);
          setAuthError(null);
          setAuthState("paired");
          return;
        }
        // Fallback: maybe this phone is already paired and refreshed with an old code.
        const existing = await checkPhoneSession();
        if (cancelled) return;
        if (existing.authenticated) {
          setDeviceLabel(existing.label);
          setAuthState("paired");
          return;
        }
        setAuthError(result.error);
        setAuthState("unpaired");
        return;
      }

      const existing = await checkPhoneSession();
      if (cancelled) return;
      if (existing.authenticated) {
        setDeviceLabel(existing.label);
        setAuthState("paired");
      } else {
        setAuthState("unpaired");
      }
    };
    void boot();
    return () => { cancelled = true; };
  }, []);

  const submitManualCode = async (e: FormEvent) => {
    e.preventDefault();
    setAuthState("pairing");
    setAuthError(null);
    const label = detectPhoneLabel(navigator.userAgent);
    const result = await pairWithCode(manualCode, label);
    if (result.ok) {
      setManualCode("");
      setDeviceLabel(result.label);
      setAuthState("paired");
    } else {
      setAuthError(result.error);
      setAuthState("unpaired");
    }
  };

  const handleSignOut = async () => {
    stopSpeaking();
    await signOutPhone();
    setDeviceLabel(null);
    setAuthState("unpaired");
  };

  if (authState === "checking" || authState === "pairing") {
    return (
      <main className="kphone-gate">
        <div className="kphone-gate-card">
          <span className="brand-mark" aria-hidden />
          <h1>Kerr</h1>
          <p className="quiet">{authState === "pairing" ? "Pairing your phone securely…" : "Connecting to Kerr on your computer…"}</p>
        </div>
      </main>
    );
  }

  if (authState === "unpaired") {
    return (
      <main className="kphone-gate">
        <form className="kphone-gate-card" onSubmit={(e) => void submitManualCode(e)}>
          <span className="brand-mark" aria-hidden />
          <h1>Pair with Kerr</h1>
          <p className="quiet">On your computer, open <strong>Kerr › Settings › Devices › Connect phone</strong> and scan the QR code or enter the one-time code below.</p>
          <input
            className="kphone-code-input"
            value={manualCode}
            onChange={(e) => setManualCode(e.target.value.toUpperCase())}
            placeholder="XXX-XXX"
            autoComplete="one-time-code"
            inputMode="text"
            aria-label="Pairing code"
          />
          {authError && <p className="error" role="alert">{authError}</p>}
          <button className="primary kphone-full-btn" type="submit" disabled={!manualCode.trim()}>
            Pair this phone
          </button>
        </form>
      </main>
    );
  }

  return (
    <PairedPhoneShell
      deviceLabel={deviceLabel}
      onSignOut={() => void handleSignOut()}
      canInstall={Boolean(installPrompt) && !isStandalone}
      onInstall={() => void triggerInstall()}
      isStandalone={isStandalone}
    />
  );
}

const EMPTY_PHONE_ROWS: readonly Row[] = [];

function PairedPhoneShell({
  deviceLabel,
  onSignOut,
  canInstall,
  onInstall,
  isStandalone,
}: {
  deviceLabel: string | null;
  onSignOut: () => void;
  canInstall: boolean;
  onInstall: () => void;
  isStandalone: boolean;
}) {
  useEffect(() => connect(), []);
  const connected = useKerr((s) => s.connected);
  const loaded = useKerr((s) => s.loaded);
  const error = useKerr((s) => s.error);
  const sessions = useKerr((s) => s.sessions);
  const profiles = useKerr((s) => s.profiles);

  const [tab, setTab] = useState<PhoneTab>("now");
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [activeCodeThreadId, setActiveCodeThreadId] = useState<string | null>(null);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [alertsOn, setAlertsOn] = useState<boolean>(readAlertsPref);
  const [liveAlert, setLiveAlert] = useState<{ threadId: string; title: string; detail: string; urgent: boolean } | null>(null);
  const prevStatesRef = useRef<Map<string, Session["state"]> | null>(null);

  const waiting = useMemo(() => sessions.filter((s) => s.state === "needs-you"), [sessions]);
  const running = useMemo(() => sessions.filter((s) => s.state === "running"), [sessions]);
  // Subscribe only to the compact string of waiting thread IDs whose transcripts aren't loaded yet,
  // avoiding root-level s.rows / s.live subscriptions that re-render the entire phone shell at 60Hz.
  const missingWaiting = useKerr((s) => waiting.filter((w) => !s.rows[w.threadId]).map((w) => w.threadId).join(","));

  useEffect(() => {
    if (!missingWaiting) return;
    for (const id of missingWaiting.split(",")) {
      if (id) void openSession(id);
    }
  }, [missingWaiting]);

  // Fire live mobile alert when a running session finishes, fails, or needs approval.
  useEffect(() => {
    const prev = prevStatesRef.current;
    const nextMap = new Map(sessions.map((s) => [s.threadId, s.state]));
    if (!prev) {
      if (loaded) prevStatesRef.current = nextMap;
      return;
    }
    prevStatesRef.current = nextMap;
    if (!alertsOn) return;
    for (const s of sessions) {
      const before = prev.get(s.threadId);
      if (before === s.state) continue;
      if (s.state === "needs-you" || (before === "running" && (s.state === "idle" || s.state === "failed"))) {
        const urgent = s.state === "needs-you" || s.state === "failed";
        const detail = s.state === "needs-you" ? "Needs your approval" : s.state === "failed" ? "Session failed" : "Finished";
        setLiveAlert({ threadId: s.threadId, title: s.title, detail, urgent });
        playAlertTone(urgent);
        try { navigator.vibrate?.(urgent ? [120, 60, 120] : 80); } catch { /* ignore */ }
        if (typeof Notification !== "undefined" && Notification.permission === "granted" && document.visibilityState !== "visible") {
          try { new Notification(`Kerr · ${detail}`, { body: s.title }); } catch { /* ignore */ }
        }
        break;
      }
    }
  }, [sessions, loaded, alertsOn]);

  const toggleAlerts = () => {
    const next = !alertsOn;
    setAlertsOn(next);
    try { localStorage.setItem(ALERTS_KEY, next ? "on" : "off"); } catch { /* ignore */ }
    if (next && typeof Notification !== "undefined" && Notification.permission === "default") {
      void Notification.requestPermission().catch(() => {});
    }
  };

  const openThread = useCallback((threadId: string) => {
    const match = sessions.find((s) => s.threadId === threadId);
    void openSession(threadId);
    if (match?.cwd) {
      setActiveThreadId(null);
      setActiveCodeThreadId(threadId);
      setTab("code");
      return;
    }
    setActiveThreadId(threadId);
  }, [sessions]);

  const openChatView = useCallback((chatId: string) => {
    setActiveChatId(chatId);
    setTab("chats");
  }, []);

  const activeSession = activeThreadId ? sessions.find((s) => s.threadId === activeThreadId) ?? null : null;

  return (
    <div className="kphone-shell">
      <header className="kphone-top">
        <div className="kphone-brand">
          <span className="brand-mark" aria-hidden />
          <strong>Kerr</strong>
          <span className={`kphone-dot${connected ? " live" : ""}`} aria-hidden />
          <span className="quiet kphone-status">
            {connected
              ? `${running.length} running${waiting.length ? ` · ${waiting.length} waiting` : ""}`
              : loaded ? "Reconnecting…" : "Connecting…"}
          </span>
        </div>
        <div className="kphone-inline-actions">
          {canInstall && (
            <button type="button" className="kphone-install-pill" onClick={onInstall} aria-label="Install Kerr app">
              <Download size={13} aria-hidden />
              <span>Install</span>
            </button>
          )}
          <button className="kphone-icon-btn" onClick={() => { tapHaptic(10); toggleAlerts(); }} title={alertsOn ? "Alerts on (tap to mute)" : "Alerts muted (tap to enable)"} aria-label={alertsOn ? "Mute alerts" : "Enable alerts"}>
            {alertsOn ? <Bell size={16} aria-hidden /> : <BellOff size={16} aria-hidden />}
          </button>
          <button className="kphone-icon-btn" onClick={onSignOut} title={`Sign out${deviceLabel ? ` (${deviceLabel})` : ""}`} aria-label="Sign out">
            <LogOut size={16} aria-hidden />
          </button>
        </div>
      </header>

      {!connected && loaded && (
        <div className="kphone-reconnect-bar" role="status">
          <span>Connection paused. Waiting for Kerr on your computer…</span>
          <button type="button" className="kphone-chip" onClick={() => { tapHaptic(10); window.location.reload(); }}>
            <RefreshCw size={12} aria-hidden /> Retry
          </button>
        </div>
      )}

      {liveAlert && (
        <div className={`kphone-alert-banner${liveAlert.urgent ? " urgent" : ""}`} role="status">
          <button
            type="button"
            className="kphone-alert-open"
            onClick={() => { openThread(liveAlert.threadId); setLiveAlert(null); }}
          >
            <strong>{liveAlert.detail}</strong>
            <span>{liveAlert.title}</span>
          </button>
          <button type="button" className="kphone-icon-btn" onClick={() => setLiveAlert(null)} aria-label="Dismiss alert">
            <X size={14} />
          </button>
        </div>
      )}

      {error && <p className="kphone-banner-err" role="alert">{error}</p>}

      <main className="kphone-body">
        {activeSession ? (
          <PhoneThreadView
            session={activeSession}
            profile={profiles.find((p) => p.id === activeSession.profileId)}
            onBack={() => setActiveThreadId(null)}
          />
        ) : tab === "now" ? (
          <PhoneNowTab
            waiting={waiting}
            sessions={sessions}
            profiles={profiles}
            onOpen={openThread}
            showIosInstallHint={!isStandalone && !canInstall && /iphone|ipad/i.test(navigator.userAgent)}
          />
        ) : tab === "code" ? (
          <PhoneCodeTab
            sessions={sessions}
            profiles={profiles}
            selectedThreadId={activeCodeThreadId}
            onSelectThread={setActiveCodeThreadId}
          />
        ) : tab === "ask" ? (
          <PhoneAskTab
            profiles={profiles}
            onOpenThread={openThread}
            onOpenChat={openChatView}
          />
        ) : tab === "chats" ? (
          <PhoneChatsTab
            selectedId={activeChatId}
            onSelect={setActiveChatId}
            profiles={profiles}
            onOpenCodeThread={(threadId) => {
              setActiveThreadId(null);
              setActiveCodeThreadId(threadId);
              setTab("code");
            }}
          />
        ) : (
          <PhoneAgentsTab
            profiles={profiles}
            onOpenThread={openThread}
          />
        )}
      </main>

      <nav className="kphone-nav" aria-label="Kerr mobile sections">
        <button className={tab === "now" && !activeSession ? "on" : ""} onClick={() => { tapHaptic(8); setActiveThreadId(null); setTab("now"); }}>
          <Activity size={18} aria-hidden />
          <span>Now</span>
          {waiting.length > 0 && <b className="kphone-badge">{waiting.length}</b>}
        </button>
        <button className={tab === "code" && !activeSession ? "on" : ""} onClick={() => { tapHaptic(8); setActiveThreadId(null); setTab("code"); }}>
          <Code2 size={18} aria-hidden />
          <span>Code</span>
        </button>
        <button className={tab === "ask" && !activeSession ? "on" : ""} onClick={() => { tapHaptic(8); setActiveThreadId(null); setTab("ask"); }}>
          <Sparkles size={18} aria-hidden />
          <span>Ask</span>
        </button>
        <button className={tab === "chats" && !activeSession ? "on" : ""} onClick={() => { tapHaptic(8); setActiveThreadId(null); setTab("chats"); }}>
          <MessageSquare size={18} aria-hidden />
          <span>Chats</span>
        </button>
        <button className={tab === "agents" && !activeSession ? "on" : ""} onClick={() => { tapHaptic(8); setActiveThreadId(null); setTab("agents"); }}>
          <Bot size={18} aria-hidden />
          <span>Agents</span>
        </button>
      </nav>
    </div>
  );
}

function PhoneWaitingCard({ session: s, agent, onOpen }: { session: Session; agent: string; onOpen: (threadId: string) => void }) {
  const sRows = useKerr((st) => st.rows[s.threadId]) ?? EMPTY_PHONE_ROWS;
  const asks = sRows.filter((r): r is Extract<Row, { kind: "ask" }> => r.kind === "ask" && !r.resolved);
  const todos = latestTodos(sRows as Row[]);
  return (
    <div className="kphone-card kphone-card-warn">
      <div className="kphone-card-head">
        <div>
          <strong>{s.title}</strong>
          <span className="quiet">{agent}{todos ? ` · ${todos.filter((t) => t.status === "completed").length}/${todos.length} steps` : ""}</span>
        </div>
        <button className="kphone-chip" onClick={() => onOpen(s.threadId)}>Open</button>
      </div>
      {asks.length === 0 && <p className="quiet">Loading request…</p>}
      {asks.map((a) => {
        const risky = !a.question && isRiskyAsk(a.tool, a.summary);
        return (
          <div key={a.id} className="kphone-ask">
            <div className="kphone-ask-title">
              {risky && <ShieldAlert size={14} aria-hidden />}
              <strong>{a.question ? "Question" : `Allow ${a.tool}?`}</strong>
            </div>
            {a.summary && <pre className="kphone-pre">{a.summary}</pre>}
            <div className="kphone-actions">
              {a.question && a.choices.length > 0 ? (
                a.choices.map((c) => (
                  <button key={c} onClick={() => void respond(s.profileId, s.threadId, a.requestId, "answer", { message: c })}>{c}</button>
                ))
              ) : (
                <>
                  {risky
                    ? <span className="quiet">Risky action: approve on PC</span>
                    : <button className="primary" onClick={() => void respond(s.profileId, s.threadId, a.requestId, "allow")}>Allow</button>}
                  <button onClick={() => void respond(s.profileId, s.threadId, a.requestId, "deny")}>Deny</button>
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export type MobileOpsReviewAction = "review-duplicate" | "request-details" | "review-revision" | "review-draft";

export const MOBILE_OPS_ACTION_LABEL: Record<MobileOpsReviewAction, string> = {
  "review-duplicate": "Review duplicate",
  "request-details": "Request details",
  "review-revision": "Review revision",
  "review-draft": "Review draft",
};

export interface MobileOpsEscalation {
  requestId: string;
  source?: string;
  jobId?: string;
  subject: string;
  customer?: string;
  target?: string;
  draftReply?: string;
  revision?: number;
  contentHash?: string;
  delivery?: "unsent" | "sent";
  reviewAction?: MobileOpsReviewAction;
  kind: string;
  reason: string;
}

export function resolveMobileOpsAction(esc: Pick<MobileOpsEscalation, "reviewAction" | "kind">): MobileOpsReviewAction {
  if (esc.reviewAction && esc.reviewAction in MOBILE_OPS_ACTION_LABEL) return esc.reviewAction;
  if (esc.kind === "duplicate") return "review-duplicate";
  if (esc.kind === "revision") return "review-revision";
  if (esc.kind === "missing-details") return "request-details";
  return "review-draft";
}

/** Builds a safe local-approval PATCH payload for mobile ops review, never sending or approving offline/without hash. */
export function buildMobileOpsApprovalPatch(
  esc: MobileOpsEscalation,
  online = true,
): {
  ok: true;
  label: string;
  action: MobileOpsReviewAction;
  payload: {
    locallyApproved: true;
    expectedRevision: number;
    expectedContentHash: string;
    confirmRevision?: boolean;
  };
} | { ok: false; reason: string } {
  if (!online) {
    return { ok: false, reason: "Offline: stale copy cannot be approved without live server verification." };
  }
  if (typeof esc.revision !== "number" || esc.revision < 1 || !esc.contentHash?.trim()) {
    return { ok: false, reason: "Missing reviewed revision or content hash. Reload the draft before approving locally." };
  }
  const action = resolveMobileOpsAction(esc);
  return {
    ok: true,
    action,
    label: MOBILE_OPS_ACTION_LABEL[action],
    payload: {
      locallyApproved: true,
      expectedRevision: esc.revision,
      expectedContentHash: esc.contentHash.trim(),
      ...(action === "review-revision" ? { confirmRevision: true } : {}),
    },
  };
}

interface MobileCharterGap {
  department: string;
  kind: string;
  detail: string;
}

function PhoneNowTab({
  waiting,
  sessions,
  profiles,
  onOpen,
  showIosInstallHint = false,
}: {
  waiting: Session[];
  sessions: Session[];
  profiles: Profile[];
  onOpen: (threadId: string) => void;
  showIosInstallHint?: boolean;
}) {
  const recent = useMemo(
    () => [...sessions].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 14),
    [sessions],
  );
  const profileNames = useMemo(() => new Map(profiles.map((p) => [p.id, p.name])), [profiles]);
  const [opsEscalations, setOpsEscalations] = useState<MobileOpsEscalation[]>([]);
  const [charterGaps, setCharterGaps] = useState<MobileCharterGap[]>([]);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [approvalNotice, setApprovalNotice] = useState<string | null>(null);
  const [hintDismissed, setHintDismissed] = useState<boolean>(() => {
    try { return localStorage.getItem("kerr.phone.iosHintDismissed") === "1"; } catch { return false; }
  });

  const loadBriefAlerts = useCallback(async () => {
    try {
      const [opsRes, charterRes, jobList] = await Promise.all([
        fetch("/api/kerr/ops-intake").then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch("/api/kerr/departments/charters").then((r) => (r.ok ? r.json() : null)).catch(() => null),
        listJobs().catch(() => [] as JobRecord[]),
      ]);
      if (Array.isArray(opsRes?.escalations)) setOpsEscalations(opsRes.escalations);
      if (Array.isArray(charterRes?.gaps)) setCharterGaps(charterRes.gaps);
      setJobs(jobList.slice(0, 8));
    } catch { /* fail-open */ }
  }, []);

  useEffect(() => { void loadBriefAlerts(); }, [loadBriefAlerts]);

  const approveOps = async (esc: MobileOpsEscalation) => {
    const online = typeof navigator === "undefined" ? true : navigator.onLine !== false;
    const built = buildMobileOpsApprovalPatch(esc, online);
    if (!built.ok) {
      setApprovalNotice(built.reason);
      return;
    }
    setApprovingId(esc.requestId);
    setApprovalNotice(null);
    tapHaptic(14);
    try {
      const res = await fetch(`/api/kerr/ops-intake/${encodeURIComponent(esc.requestId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(built.payload),
      });
      if (res.status === 409) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        setApprovalNotice(body.error ?? "Draft changed since you loaded it. Review the updated draft before approving.");
        await loadBriefAlerts();
        return;
      }
      if (res.ok) await loadBriefAlerts();
    } catch {
      setApprovalNotice("Offline or unreachable: stale copy cannot be approved without live server verification.");
    } finally {
      setApprovingId(null);
    }
  };

  const approveMobileJob = async (job: JobRecord) => {
    const online = typeof navigator === "undefined" ? true : navigator.onLine !== false;
    const guard = canApproveMobileCopy({
      online,
      job,
      expectedRevision: job.revision,
      expectedContentHash: job.contentHash,
    });
    if (!guard.ok) {
      setApprovalNotice(guard.reason);
      return;
    }
    setApprovingId(job.id);
    setApprovalNotice(null);
    tapHaptic(14);
    try {
      const result = await approveJob(job.id, {
        expectedRevision: job.revision,
        expectedContentHash: job.contentHash,
        destination: job.destination,
      });
      if (!result.ok) {
        setApprovalNotice(result.error);
      }
      await loadBriefAlerts();
    } catch {
      setApprovalNotice("Offline or unreachable: stale copy cannot be approved without live server verification.");
    } finally {
      setApprovingId(null);
    }
  };

  const totalAlerts = waiting.length + opsEscalations.length + charterGaps.length;

  return (
    <div className="kphone-stack roadmap-reveal" data-testid="phone-now-tab">
      {showIosInstallHint && !hintDismissed && (
        <div className="kphone-install-hint">
          <span>Install Kerr: tap <strong>Share</strong> then <strong>Add to Home Screen</strong>.</span>
          <button
            type="button"
            className="kphone-icon-btn"
            aria-label="Dismiss install hint"
            onClick={() => {
              setHintDismissed(true);
              try { localStorage.setItem("kerr.phone.iosHintDismissed", "1"); } catch {}
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {approvalNotice && (
        <p className="kphone-banner-err" role="alert">{approvalNotice}</p>
      )}

      <section className="kphone-section">
        <h2 className="kphone-sec-title">Needs you {totalAlerts > 0 ? `(${totalAlerts})` : ""}</h2>
        {totalAlerts === 0 ? (
          <div className="kphone-card kphone-empty">
            <Check size={16} aria-hidden />
            <span>All clear. Nothing is blocked on you.</span>
          </div>
        ) : (
          <>
            {waiting.map((s) => (
              <PhoneWaitingCard key={s.threadId} session={s} agent={profileNames.get(s.profileId) ?? "Agent"} onOpen={onOpen} />
            ))}
            {opsEscalations.map((esc) => {
              const action = resolveMobileOpsAction(esc);
              const actionLabel = MOBILE_OPS_ACTION_LABEL[action];
              return (
                <div key={esc.requestId} className="kphone-card kphone-card-warn" data-testid={`ops-escalation-${esc.requestId}`}>
                  <div className="kphone-card-head">
                    <div>
                      <strong>{esc.subject}</strong>
                      <span className="quiet">
                        {esc.jobId ? `${esc.jobId} · ` : ""}
                        {esc.customer ?? "Operations"} · {esc.kind.replace("-", " ")} · r{esc.revision ?? 1} · {esc.delivery === "sent" ? "Sent" : "Unsent"}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="kphone-chip on"
                      disabled={approvingId === esc.requestId}
                      onClick={() => void approveOps(esc)}
                    >
                      {approvingId === esc.requestId ? "Saving…" : actionLabel}
                    </button>
                  </div>
                  <div className="kphone-review-meta">
                    {esc.source && <span><strong>Source:</strong> {esc.source}</span>}
                    <span><strong>Recipient:</strong> {esc.target ?? esc.customer ?? "Local draft (no outbound channel)"}</span>
                    <span><strong>Delivery:</strong> {esc.delivery === "sent" ? "Sent" : "Unsent (owner sends separately)"}</span>
                    {esc.contentHash && <span className="mono quiet">rev r{esc.revision ?? 1} ({esc.contentHash.slice(0, 8)})</span>}
                  </div>
                  {esc.draftReply && (
                    <pre className="kphone-draft-preview" aria-label={`Draft reply for ${esc.subject}`}>{esc.draftReply}</pre>
                  )}
                  <p className="quiet kphone-card-note">{esc.reason}</p>
                </div>
              );
            })}
            {charterGaps.map((gap, i) => (
              <div key={`${gap.department}-${gap.kind}-${i}`} className="kphone-card">
                <div className="kphone-card-head">
                  <div>
                    <strong>{gap.department} charter gap</strong>
                    <span className="quiet">{gap.kind.replace("-", " ")}</span>
                  </div>
                </div>
                <p className="quiet kphone-card-note">{gap.detail}</p>
              </div>
            ))}
          </>
        )}
      </section>

      {jobs.length > 0 && (
        <section className="kphone-section" aria-label="Shared jobs">
          <h2 className="kphone-sec-title">Jobs ({jobs.length})</h2>
          <div className="kphone-list">
            {jobs.map((job) => {
              const validity = evaluateJobApproval(job);
              const unsentPins = job.pins.filter((p) => !p.sentAt);
              return (
                <div key={job.id} className={`kphone-card${validity.stale ? " kphone-card-warn" : ""}`}>
                  <div className="kphone-card-head">
                    <div>
                      <strong><span className="mono">{job.id}</span> · {job.title}</strong>
                      <span className="quiet">r{job.revision} · {job.host} · {job.delivery} · {validity.stale ? "Approval paused" : validity.ok ? "Approved" : "Unapproved"}</span>
                    </div>
                    {!validity.ok && (
                      <button
                        type="button"
                        className="kphone-chip on"
                        disabled={approvingId === job.id}
                        onClick={() => void approveMobileJob(job)}
                      >
                        {approvingId === job.id ? "Saving…" : `Approve r${job.revision}`}
                      </button>
                    )}
                  </div>
                  <div className="kphone-review-meta">
                    <span><strong>Target:</strong> {job.destination}</span>
                    <span className="mono quiet">{job.contentHash.slice(0, 8)}</span>
                  </div>
                  {validity.stale && validity.reason && (
                    <p className="quiet kphone-card-note">{validity.reason}</p>
                  )}
                  {job.draftText.trim() && (
                    <pre className="kphone-draft-preview">{job.draftText.slice(0, 420)}</pre>
                  )}
                  {job.pins.length > 0 && (
                    <p className="quiet kphone-card-note">
                      {job.pins.length} review {job.pins.length === 1 ? "note" : "notes"}{unsentPins.length ? ` (${unsentPins.length} unsent)` : " (sent)"}: {job.pins.slice(-2).map((p) => `${p.target}: ${p.note}`).join(" · ")}
                    </p>
                  )}
                  {job.threadId && (
                    <div className="kphone-job-actions">
                      <button type="button" className="kphone-chip" onClick={() => { tapHaptic(8); onOpen(job.threadId!); }}>
                        Open thread
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      <section className="kphone-section">
        <h2 className="kphone-sec-title">Recent sessions</h2>
        {recent.length === 0 ? (
          <p className="quiet">No active sessions yet. Tap Ask to start one.</p>
        ) : (
          <div className="kphone-list">
            {recent.map((s) => {
              const agent = profileNames.get(s.profileId) ?? "Agent";
              return (
                <button key={s.threadId} className="kphone-row-btn" onClick={() => { tapHaptic(8); onOpen(s.threadId); }}>
                  <span className={`kphone-state-dot ${s.state}`} aria-hidden />
                  <div className="kphone-row-main">
                    <strong>{s.title}</strong>
                    <span className="quiet">{agent} · {s.state}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

function PhoneThreadView({
  session,
  profile,
  onBack,
}: {
  session: Session;
  profile?: Profile;
  onBack: () => void;
}) {
  const rows = useKerr((s) => s.rows[session.threadId]) ?? EMPTY_PHONE_ROWS;
  const liveText = useKerrLive(session.threadId);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [rows.length, liveText]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setErr(null);
    try {
      await send(session.profileId, session.threadId, text);
      setDraft("");
    } catch (failure) {
      setErr(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="kphone-thread">
      <div className="kphone-subhead">
        <button className="kphone-icon-btn" onClick={onBack} aria-label="Back"><ArrowLeft size={18} /></button>
        <div className="kphone-subhead-title">
          <strong>{session.title}</strong>
          <span className="quiet">{profile?.name ?? "Agent"} · {session.state}</span>
        </div>
        {session.state === "running" && (
          <button className="kphone-chip" onClick={() => void interrupt(session.profileId, session.threadId)}>
            <Square size={12} aria-hidden /> Stop
          </button>
        )}
      </div>

      <div className="kphone-messages">
        {rows.map((r) => {
          if (r.kind === "user" || r.kind === "agent") {
            return (
              <div key={r.id} className={`kphone-msg ${r.kind}`}>
                <div className="kphone-msg-text">{r.text}</div>
              </div>
            );
          }
          if (r.kind === "tool") {
            return (
              <div key={r.id} className="kphone-tool-line">
                <span>{r.tool.title}</span>
                {r.tool.summary && <small className="quiet">{r.tool.summary}</small>}
              </div>
            );
          }
          if (r.kind === "ask" && !r.resolved) {
            const risky = !r.question && isRiskyAsk(r.tool, r.summary);
            return (
              <div key={r.id} className="kphone-card kphone-card-warn">
                <strong>{r.question ? "Question" : `Allow ${r.tool}?`}</strong>
                {r.summary && <pre className="kphone-pre">{r.summary}</pre>}
                <div className="kphone-actions">
                  {r.question && r.choices.length > 0
                    ? r.choices.map((c) => <button key={c} onClick={() => void respond(session.profileId, session.threadId, r.requestId, "answer", { message: c })}>{c}</button>)
                    : <>
                        {risky ? <span className="quiet">Approve on PC</span> : <button className="primary" onClick={() => void respond(session.profileId, session.threadId, r.requestId, "allow")}>Allow</button>}
                        <button onClick={() => void respond(session.profileId, session.threadId, r.requestId, "deny")}>Deny</button>
                      </>}
                </div>
              </div>
            );
          }
          return null;
        })}
        {liveText && (
          <div className="kphone-msg agent live">
            <div className="kphone-msg-text">{liveText}</div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {err && <p className="error">{err}</p>}
      <form className="kphone-composer" onSubmit={(e) => void submit(e)}>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={`Message ${profile?.name ?? "agent"}…`}
          disabled={sending}
        />
        <button className="primary" type="submit" disabled={sending || !draft.trim()} aria-label="Send">
          <Send size={16} />
        </button>
      </form>
    </div>
  );
}

function PhoneAskTab({
  profiles,
  onOpenThread,
  onOpenChat,
}: {
  profiles: Profile[];
  onOpenThread: (threadId: string) => void;
  onOpenChat: (chatId: string) => void;
}) {
  const chief = profiles.find((p) => p.chief) ?? profiles[0] ?? null;
  const [target, setTarget] = useState<"agent" | "chats">("agent");
  const [profileId, setProfileId] = useState<string>(chief?.id ?? "");
  const [mode, setMode] = useState<Mode>("compare");
  const [prompt, setPrompt] = useState("");
  const [autoRoute, setAutoRoute] = useState<boolean>(() => {
    try { return localStorage.getItem("kerr.autoRoute") === "on"; } catch { return false; }
  });
  const [specMode, setSpecMode] = useState<boolean>(() => {
    try { return localStorage.getItem("kerr.specMode") === "on"; } catch { return false; }
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const speeds = useAgentSpeeds();
  const { billing } = useBilling();
  const [outcomes, setOutcomes] = useState<AgentOutcomesByBot>({});
  const [serverRoute, setServerRoute] = useState<ComplexityRouteResult | null>(null);
  const dictation = useKerrDictation({ draftId: "kerr-phone-ask", text: prompt, onText: setPrompt });

  useEffect(() => {
    let alive = true;
    void fetchAgentOutcomes().then((data) => { if (alive) setOutcomes(data); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const q = prompt.trim();
    if (target !== "agent" || q.length < 3 || profiles.length === 0) {
      setServerRoute(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void requestServerRoute({
        text: q,
        profiles,
        speeds,
        signal: controller.signal,
      }).then((res) => {
        if (controller.signal.aborted || !res) return;
        setOutcomes(res.outcomes);
        setServerRoute(res.route);
      });
    }, 240);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [target, prompt, profiles, speeds]);

  const suggestedRoute = useMemo(() => {
    if (target !== "agent" || !prompt.trim() || profiles.length === 0) return null;
    return serverRoute ?? routeByComplexity({ text: prompt, profiles, speeds, outcomes, billing });
  }, [target, prompt, profiles, speeds, outcomes, billing, serverRoute]);

  const complexityRoute = useMemo(() => selectEffectiveAutoRoute(autoRoute, suggestedRoute), [autoRoute, suggestedRoute]);

  useEffect(() => {
    if (!profileId && chief) setProfileId(chief.id);
  }, [chief, profileId]);

  const toggleAutoRoute = () => {
    tapHaptic(8);
    setAutoRoute((prev) => {
      const next = !prev;
      try { localStorage.setItem("kerr.autoRoute", next ? "on" : "off"); } catch {}
      return next;
    });
  };

  const toggleSpecMode = () => {
    tapHaptic(8);
    setSpecMode((prev) => {
      const next = !prev;
      try { localStorage.setItem("kerr.specMode", next ? "on" : "off"); } catch {}
      return next;
    });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = prompt.trim();
    if (!text || busy) return;
    tapHaptic(12);
    setBusy(true);
    setErr(null);
    try {
      if (target === "chats") {
        const chat = await createChat();
        await askChat(chat.id, text, { mode });
        setPrompt("");
        onOpenChat(chat.id);
      } else {
        const payload = specMode ? `${SPEC_MODE_PREFIX}${text}` : text;
        const sendOpts = specMode ? { specMode: true } : undefined;
        if (autoRoute && complexityRoute) {
          let openedThreadId: string | null = null;
          await sendWithFailover({
            primary: complexityRoute.chosen,
            failover: complexityRoute.failover,
            attempt: async (profile) => {
              const tid = await createSession(profile.id, text.slice(0, 56));
              await send(profile.id, tid, payload, sendOpts);
              openedThreadId = tid;
            },
          });
          setPrompt("");
          if (openedThreadId) onOpenThread(openedThreadId);
        } else {
          const chosen = profileId || chief?.id;
          if (!chosen) throw new Error("No agent available on this computer.");
          const threadId = await createSession(chosen, text.slice(0, 56));
          await send(chosen, threadId, payload, sendOpts);
          setPrompt("");
          onOpenThread(threadId);
        }
      }
    } catch (failure) {
      setErr(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="kphone-stack roadmap-reveal" onSubmit={(e) => void submit(e)} data-testid="phone-ask-tab">
      <div className="kphone-seg">
        <button type="button" className={target === "agent" ? "on" : ""} onClick={() => { tapHaptic(8); setTarget("agent"); }}>Send to Agent</button>
        <button type="button" className={target === "chats" ? "on" : ""} onClick={() => { tapHaptic(8); setTarget("chats"); }}>Ask Chats Council</button>
      </div>

      {target === "agent" && (
        <div className="kphone-mode-toggles">
          <button
            type="button"
            className={`kphone-chip${autoRoute ? " on" : ""}`}
            aria-pressed={autoRoute}
            data-testid="phone-auto-route-toggle"
            onClick={toggleAutoRoute}
          >
            {autoRoute ? "Auto Route: ON" : "Auto Route"}
          </button>
          <button
            type="button"
            className={`kphone-chip${specMode ? " on" : ""}`}
            aria-pressed={specMode}
            data-testid="phone-spec-mode-toggle"
            onClick={toggleSpecMode}
          >
            {specMode ? "Spec: ON" : "Spec"}
          </button>
          {dictation.ready && (
            <button
              type="button"
              className={`kphone-chip${dictation.recording ? " on" : ""}`}
              aria-pressed={dictation.recording}
              onClick={() => { tapHaptic(10); dictation.toggle(); }}
            >
              <Mic size={13} aria-hidden /> {dictation.recording ? "Listening…" : "Voice"}
            </button>
          )}
        </div>
      )}

      {target === "agent" ? (
        autoRoute && complexityRoute ? (
          <p className="quiet kphone-route-note">{complexityRoute.reason}</p>
        ) : (
          <>
            <div className="kphone-chips">
              {profiles.map((p) => (
                <button key={p.id} type="button" className={`kphone-chip${profileId === p.id ? " on" : ""}`} onClick={() => { tapHaptic(8); setProfileId(p.id); }}>
                  {p.name}
                </button>
              ))}
            </div>
            {suggestedRoute && (
              <div className="kphone-route-suggest" data-testid="phone-suggested-route">
                <span className="quiet">{suggestedRoute.suggestedLabel}</span>
                {profileId !== suggestedRoute.chosen.id && (
                  <button
                    type="button"
                    className="kphone-chip"
                    onClick={() => { tapHaptic(8); setProfileId(suggestedRoute.chosen.id); }}
                  >
                    Use {suggestedRoute.chosen.name}
                  </button>
                )}
              </div>
            )}
          </>
        )
      ) : (
        <div className="kphone-chips">
          {PHONE_MODES.map((m) => (
            <button key={m} type="button" className={`kphone-chip${mode === m ? " on" : ""}`} onClick={() => { tapHaptic(8); setMode(m); }}>
              {MODE_LABEL[m]}
            </button>
          ))}
        </div>
      )}

      <textarea
        className="kphone-textarea"
        rows={5}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        placeholder={target === "chats" ? "Ask your multi-model council from anywhere…" : specMode ? "Describe the task (Spec Mode: agent plans first and waits for approval)…" : "Tell Kerr what to work on…"}
      />

      {err && <p className="error" role="alert">{err}</p>}
      <button className="primary kphone-full-btn" type="submit" disabled={busy || !prompt.trim()}>
        {busy ? "Sending…" : target === "chats" ? `Run ${MODE_LABEL[mode]}` : autoRoute && complexityRoute ? `Send to ${complexityRoute.chosen.name}` : "Send to Kerr"}
      </button>
    </form>
  );
}

function PhoneChatsTab({
  selectedId,
  onSelect,
  profiles,
  onOpenCodeThread,
}: {
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  profiles: Profile[];
  onOpenCodeThread: (threadId: string) => void;
}) {
  const [summaries, setSummaries] = useState<ChatSummary[]>([]);
  const [chat, setChat] = useState<Chat | null>(null);
  const [mode, setMode] = useState<Mode>("compare");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [sendingCodeId, setSendingCodeId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const speakingId = useSpeakingId();
  const canSpeak = speechAvailable();

  const buildInCode = async (q: Question, answer: string) => {
    const chief = profiles.find((p) => p.chief) ?? profiles[0];
    if (!chief || sendingCodeId) return;
    setSendingCodeId(q.id);
    setErr(null);
    try {
      const projs = await loadProjects([]).catch(() => []);
      const cwd = projs[0]?.path;
      const title = q.text.slice(0, 60);
      const threadId = await createSession(chief.id, title, cwd);
      await markCodeThreads([threadId], cwd).catch(() => undefined);
      await send(chief.id, threadId, `Build this decision from Kerr Chats:\n\nQuestion: ${q.text}\n\nPlan / Decision:\n${answer}`);
      void openSession(threadId);
      onOpenCodeThread(threadId);
    } catch (failure) {
      setErr(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSendingCodeId(null);
    }
  };

  const refreshList = useCallback(async () => {
    try {
      const list = await listChats();
      setSummaries(list);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => { void refreshList(); }, [refreshList]);

  useEffect(() => {
    if (!selectedId) { setChat(null); return; }
    let cancelled = false;
    const ctrl = new AbortController();
    const run = async () => {
      try {
        let current = await loadChat(selectedId);
        if (cancelled) return;
        setChat(current);
        while (!cancelled) {
          const updated = await waitForChat(selectedId, current.updatedAt, ctrl.signal);
          if (cancelled) break;
          current = updated;
          setChat(updated);
        }
      } catch { /* aborted or ended */ }
    };
    void run();
    return () => { cancelled = true; ctrl.abort(); };
  }, [selectedId]);

  const startNew = async () => {
    setBusy(true);
    setErr(null);
    try {
      const created = await createChat();
      await refreshList();
      onSelect(created.id);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const sendQuestion = async (e: FormEvent) => {
    e.preventDefault();
    if (!chat || !draft.trim() || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await askChat(chat.id, draft.trim(), { mode });
      if (res.chat) setChat(res.chat);
      setDraft("");
    } catch (failure) {
      setErr(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  if (selectedId && chat) {
    const running = chat.questions.some((q) => q.state === "running");
    return (
      <div className="kphone-thread">
        <div className="kphone-subhead">
          <button className="kphone-icon-btn" onClick={() => onSelect(null)} aria-label="Back to chats"><ArrowLeft size={18} /></button>
          <div className="kphone-subhead-title">
            <strong>{chat.title || "Council Chat"}</strong>
            <span className="quiet">{chat.members.length} models</span>
          </div>
          {running && (
            <button className="kphone-chip" onClick={() => void stopChat(chat.id)}><Square size={12} /> Stop</button>
          )}
        </div>

        <div className="kphone-messages">
          {chat.questions.length === 0 && <p className="quiet">Ask a question below to start the council.</p>}
          {chat.questions.map((q) => {
            const answer = bestAnswerText(q);
            const liveEntries = Object.entries(q.liveDrafts ?? {}).filter(([, d]) => d.text.trim());
            const speakKey = `phone-q-${q.id}`;
            const isSpeaking = speakingId === speakKey;
            return (
              <div key={q.id} className="kphone-card">
                <div className="kphone-card-head">
                  <strong>{q.text}</strong>
                  <div className="kphone-inline-actions">
                    {q.memoryCount ? <span className="kphone-pill">mem · {q.memoryCount}</span> : null}
                    <span className="kphone-pill">{MODE_LABEL[modeOf(q)]}</span>
                  </div>
                </div>
                {q.state === "running" && q.stepProgress && (
                  <p className="quiet">
                    {q.stepProgress.step} · {q.stepProgress.done}/{q.stepProgress.total} ready
                  </p>
                )}
                {q.state === "running" && liveEntries.length > 0 && (
                  <div className="kphone-live-box">
                    <span className="quiet">Streaming live…</span>
                    <div className="kphone-msg-text">{liveEntries[0][1].text.slice(0, 900)}</div>
                  </div>
                )}
                {answer && (
                  <div className="kphone-chat-ans">
                    <div className="kphone-msg-text">{answer}</div>
                    <div className="kphone-actions">
                      <button className="primary kphone-chip" disabled={sendingCodeId === q.id} onClick={() => void buildInCode(q, answer)}>
                        <Code2 size={13} aria-hidden /> {sendingCodeId === q.id ? "Starting…" : "Build in Code"}
                      </button>
                      {canSpeak && (
                        <button className="kphone-chip" onClick={() => speakText(speakKey, answer)}>
                          {isSpeaking ? <><VolumeX size={13} /> Stop reading</> : <><Volume2 size={13} /> Read aloud</>}
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {q.sources && q.sources.length > 0 && (
                  <div className="web-sources">
                    {q.sources.map((src) => (
                      <a key={src.id} className="web-source-chip" href={src.url} target="_blank" rel="noreferrer">
                        <b>{src.id}</b> {src.domain}
                      </a>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="kphone-chips">
          {PHONE_MODES.map((m) => (
            <button key={m} type="button" className={`kphone-chip${mode === m ? " on" : ""}`} onClick={() => setMode(m)}>
              {MODE_LABEL[m]}
            </button>
          ))}
        </div>
        {err && <p className="error">{err}</p>}
        <form className="kphone-composer" onSubmit={(e) => void sendQuestion(e)}>
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={`Ask (${MODE_LABEL[mode]})…`} aria-label={`Ask in ${MODE_LABEL[mode]}`} disabled={busy} />
          <button className="primary" type="submit" disabled={busy || !draft.trim()} aria-label="Send"><Send size={16} /></button>
        </form>
      </div>
    );
  }

  return (
    <div className="kphone-stack">
      <div className="kphone-card-head">
        <h2 className="kphone-sec-title">Chats</h2>
        <button className="primary kphone-chip" disabled={busy} onClick={() => void startNew()}>
          <Plus size={14} aria-hidden /> New chat
        </button>
      </div>
      {err && <p className="error">{err}</p>}
      {summaries.length === 0 ? (
        <p className="quiet">No chats yet. Tap New chat to ask your models.</p>
      ) : (
        <div className="kphone-list">
          {summaries.map((c) => (
            <button key={c.id} className="kphone-row-btn" onClick={() => onSelect(c.id)}>
              <span className={`kphone-state-dot ${c.running ? "running" : "idle"}`} aria-hidden />
              <div className="kphone-row-main">
                <strong>{c.title || "Untitled chat"}</strong>
                <span className="quiet">{c.running ? "Running…" : new Date(c.updatedAt).toLocaleDateString()}</span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function PhoneAgentsTab({
  profiles,
  onOpenThread,
}: {
  profiles: Profile[];
  onOpenThread: (threadId: string) => void;
}) {
  const [routines, setRoutines] = useState<RoutineItem[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reloadRoutines = useCallback(async () => {
    try {
      const data = await loadRoutines();
      setRoutines(data.routines);
    } catch { /* non-fatal */ }
  }, []);

  useEffect(() => { void reloadRoutines(); }, [reloadRoutines]);

  const triggerRoutine = async (r: RoutineItem) => {
    setBusyId(r.id);
    setNotice(null);
    try {
      await runRoutineNow(r.id);
      setNotice(`Started "${r.name}"`);
      void reloadRoutines();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const flipRoutine = async (r: RoutineItem) => {
    setBusyId(r.id);
    try {
      await toggleRoutine(r.id, !r.enabled);
      await reloadRoutines();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="kphone-stack">
      <section className="kphone-section">
        <h2 className="kphone-sec-title">Agents ({profiles.length})</h2>
        <div className="kphone-list">
          {profiles.map((p) => (
            <button key={p.id} className="kphone-row-btn" onClick={() => onOpenThread(p.mainThread)}>
              <Bot size={16} aria-hidden className="kphone-row-ico" />
              <div className="kphone-row-main">
                <strong>{p.name}{p.chief ? " · Chief" : ""}</strong>
                <span className="quiet">{p.preview || p.title || p.model}</span>
              </div>
            </button>
          ))}
        </div>
      </section>

      <section className="kphone-section">
        <h2 className="kphone-sec-title"><CalendarClock size={14} aria-hidden className="kerr-inline-ico" /> Routines ({routines.length})</h2>
        {notice && <p className="quiet">{notice}</p>}
        {routines.length === 0 ? (
          <p className="quiet">No scheduled routines yet.</p>
        ) : (
          routines.map((r) => (
            <div key={r.id} className="kphone-card">
              <div className="kphone-card-head">
                <div>
                  <strong>{r.name}</strong>
                  <span className="quiet">{describeSchedule(r.schedule)} · {formatNextRun(r.nextRunAt)}</span>
                </div>
              </div>
              <div className="kphone-actions">
                <button className="primary" disabled={busyId === r.id} onClick={() => void triggerRoutine(r)}>
                  <Play size={12} aria-hidden /> {busyId === r.id ? "Running…" : "Run now"}
                </button>
                <button disabled={busyId === r.id} onClick={() => void flipRoutine(r)}>
                  {r.enabled ? "Pause" : "Resume"}
                </button>
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  );
}
