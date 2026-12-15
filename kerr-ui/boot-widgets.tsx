// Lightweight boot-time widgets & shared events split out from OpsPanels, FeatureViews, and AgentsDeck so the
// heavy WorkPanel (17 tabs), MissionControl, DayRecap, and AgentsDeck chunks stay completely out of initial boot.
import { useEffect, useMemo, useState } from "react";
import { rowsOf, useKerr, type Session } from "./client";
import { islandOf, sessionHealth, type Island } from "./features";
import { Gauge } from "./Gauge";
import { latestStep } from "./liveliness";
import { opsState, subscribeOps, type OpsState } from "./ops-driver";
import type { Briefing } from "./ops";
import type { PlanRateEntry } from "./brain-smart";
import { tokens } from "./switch-preview";
import { speakText, speechAvailable, useSpeakingId } from "./voice";
import { displayName } from "@/lib/display-name";

/** Opens Settings at Devices, where a phone is paired. */
export const PHONE_SETTINGS_EVENT = "kerr:phone-settings";
export const DUEL_PREFILL_EVENT = "kerr:duel-prefill";
export const OPEN_WORK_EVENT = "kerr:open-work";

/** A model id as people say it: claude-sonnet-5-5 reads Claude Sonnet 5.5. Labels that already have spaces pass. */
export function prettyModel(id: string): string {
  if (!id || /\s/.test(id)) return id;
  const bare = id.replace(/^[^/:]+(?:\/|::)(?=.)/, "").replace(/:(\d+(?:\.\d+)?)b$/i, "-$1B").replace(/:latest$/i, "").replace(/:/g, "-");
  return bare.replace(/(\d+)-(\d+)/g, "$1.$2").split(/[-_]/).filter(Boolean).map((w) => (/^\d+(?:\.\d+)?[bk]$/i.test(w) ? w.toUpperCase() : /^[a-z]/.test(w) ? w[0]!.toUpperCase() + w.slice(1) : w)).join(" ").replace(/\bGpt\b/g, "GPT").replace(/\bGlm\b/g, "GLM");
}

export function useOps(): OpsState {
  const [s, setS] = useState<OpsState>(opsState);
  useEffect(() => subscribeOps(setS), []);
  return s;
}

// ---------- Morning Briefing ----------

export function BriefingCard({ b, onOpen, onPlan, onBrief, onClose }: { b: Briefing; onOpen: (threadId: string) => void; onPlan: () => void; onBrief?: () => void; onClose: () => void }) {
  const speaking = useSpeakingId();
  if (!b.done.length && !b.stuck.length && !b.next.length) return null;
  const speechId = "kerr-morning-briefing";
  const isSpeaking = speaking === speechId;
  const spokenSummary = [
    b.done.length ? `Finished: ${b.done.slice(0, 5).map((d) => d.title).join(", ")}.` : "",
    b.stuck.length ? `Needs attention: ${b.stuck.slice(0, 5).map((d) => `${d.title}, ${d.why}`).join(", ")}.` : "",
    b.next.length ? `Up next: ${b.next.join(". ")}.` : "",
  ].filter(Boolean).join(" ");
  return (
    <section className="briefing-card" aria-label="Your briefing">
      <header>
        <strong>Briefing</strong><span className="quiet">from your Chief of Staff</span>
        {speechAvailable() && (
          <button type="button" className="ghost small" onClick={() => speakText(speechId, spokenSummary)}>{isSpeaking ? "Stop" : "Read aloud"}</button>
        )}
        <button className="toast-x" aria-label="Dismiss" onClick={onClose}>×</button>
      </header>
      {b.done.length > 0 && <p><b>Done</b> {b.done.slice(0, 5).map((d, i) => <button key={d.threadId} className="link" onClick={() => onOpen(d.threadId)}>{i ? ", " : ""}{d.title}</button>)}{b.done.length > 5 ? ` and ${b.done.length - 5} more` : ""}</p>}
      {b.stuck.length > 0 && <p><b>Stuck</b> {b.stuck.slice(0, 5).map((d, i) => <button key={d.threadId} className="link" onClick={() => onOpen(d.threadId)}>{i ? ", " : ""}{d.title} ({d.why})</button>)}</p>}
      {b.next.length > 0 && <p><b>Next</b> {b.next.join(" · ")}</p>}
      <button className="ghost small" onClick={onPlan}>Ask the Chief of Staff to plan the day</button>
      {onBrief && <button type="button" className="link" onClick={onBrief}>Open operating brief</button>}
    </section>
  );
}

// ---------- Health Ring ----------

export function HealthRing({ score, size = 22 }: { score: number; size?: number }) {
  const r = 9;
  const c = 2 * Math.PI * r;
  const tone = score >= 70 ? "good" : score >= 50 ? "fair" : "poor";
  return (
    <svg className={`health-ring ${tone}`} width={size} height={size} viewBox="0 0 24 24" role="img" aria-label={`Health ${score} of 100`}>
      <circle cx="12" cy="12" r={r} className="hr-track" />
      <circle cx="12" cy="12" r={r} className="hr-fill" strokeDasharray={`${(score / 100) * c} ${c}`} transform="rotate(-90 12 12)" />
      <text x="12" y="15.5" textAnchor="middle">{score}</text>
    </svg>
  );
}

export function useSessionHealth(threadId: string): ReturnType<typeof sessionHealth> | null {
  const rows = useKerr((s) => s.rows[threadId]);
  const ops = useOps();
  return useMemo(() => (rows && rows.length ? sessionHealth(rows, ops.verified[threadId] && !ops.verified[threadId]!.running ? ops.verified[threadId] : null) : null), [rows, ops.verified, threadId]);
}

export function SessionHealth({ threadId, size }: { threadId: string; size?: number }) {
  const h = useSessionHealth(threadId);
  if (!h) return null;
  return <span className="session-health" title={`Health ${h.score}: ${h.why.join(", ") || "no problems seen"}`}><HealthRing score={h.score} size={size} /></span>;
}

const AGENT_HEALTH_CACHE_KEY = "kerr.agentHealth.v1";
let agentHealthCache: Record<string, number> | null = null;
function readAgentHealthCache(): Record<string, number> {
  if (agentHealthCache) return agentHealthCache;
  try {
    const raw = JSON.parse(localStorage.getItem(AGENT_HEALTH_CACHE_KEY) ?? "{}") as unknown;
    agentHealthCache = raw && typeof raw === "object" ? (raw as Record<string, number>) : {};
  } catch {
    agentHealthCache = {};
  }
  return agentHealthCache;
}
function writeAgentHealthCache(profileId: string, score: number): void {
  const cache = readAgentHealthCache();
  if (cache[profileId] === score) return;
  cache[profileId] = score;
  try { localStorage.setItem(AGENT_HEALTH_CACHE_KEY, JSON.stringify(cache)); } catch { /* storage unavailable */ }
}

/** Health of each agent's latest session: computes live when rows are loaded and caches the score so Brain nodes keep
 * showing their health badge on boot without fetching 12 cold transcripts into RAM. */
export function agentHealth(profileId: string, sessions: readonly Session[]): number | undefined {
  const latest = sessions.filter((s) => s.profileId === profileId && rowsOf(s.threadId)?.length).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (!latest) {
    const cached = readAgentHealthCache()[profileId];
    return typeof cached === "number" ? cached : undefined;
  }
  const v = opsState().verified[latest.threadId];
  const score = sessionHealth(rowsOf(latest.threadId)!, v && !v.running ? v : null).score;
  writeAgentHealthCache(profileId, score);
  return score;
}

// ---------- Dynamic Island ----------

export function DynamicIsland({ sessions, finished, onOpen, onHud }: { sessions: Session[]; finished: { threadId: string; ok: boolean; at: number }[]; onOpen: (threadId: string) => void; onHud?: () => void }) {
  // Subscribe ONLY to a compact primitive signature of running sessions' step labels so 60Hz token streaming
  // does not re-render the header DynamicIsland when the displayed step text hasn't changed.
  const stepSig = useKerr((s) => {
    let out = "";
    for (const sess of sessions) {
      if (sess.state !== "running") continue;
      out += `${sess.threadId}\u001f${latestStep(sess, s.rows[sess.threadId], Boolean(s.live[sess.threadId]))}\u001e`;
    }
    return out;
  });
  const steps = useMemo(() => {
    const out: Record<string, string> = {};
    if (!stepSig) return out;
    for (const part of stepSig.split("\u001e")) {
      if (!part) continue;
      const sep = part.indexOf("\u001f");
      if (sep !== -1) out[part.slice(0, sep)] = part.slice(sep + 1);
    }
    return out;
  }, [stepSig]);
  const island: Island = islandOf(sessions, steps, finished);
  const others = sessions.filter((s) => (s.state === "running" || s.state === "needs-you") && s.threadId !== island.threadId).slice(0, 5);
  return (
    <div className={`island ${island.tone}`}>
      <button className="island-pill" onClick={() => island.threadId && onOpen(island.threadId)} aria-label={island.text}>
        <i className="island-dot" aria-hidden />
        <span className="island-text">{island.text}</span>
        {island.extra > 0 && <b>+{island.extra}</b>}
      </button>
      <div className="island-more" role="menu">
        {others.map((s) => (
          <button key={s.threadId} role="menuitem" onClick={() => onOpen(s.threadId)}>
            <i className={`state ${s.state}`} aria-hidden /><span>{s.title || "Session"}</span><small>{s.state === "needs-you" ? "needs you" : steps[s.threadId] || "working"}</small>
          </button>
        ))}
        {!others.length && <p className="quiet">Nothing else in flight.</p>}
        {onHud && <button role="menuitem" className="island-hud" onClick={onHud}><span>Open the mini HUD</span><small>always on top</small></button>}
      </div>
    </div>
  );
}

// ---------- Plan-Window Gauges ----------

const until = (iso: string | null) => {
  if (!iso) return "";
  const ms = Date.parse(iso) - Date.now();
  if (!(ms > 0)) return "resets soon";
  const h = Math.floor(ms / 3_600_000);
  return h >= 24 ? `resets in ${Math.round(h / 24)}d` : h ? `resets in ${h}h` : `resets in ${Math.max(1, Math.round(ms / 60_000))}m`;
};

export function PlanGauges({ companies: external }: { companies?: readonly PlanRateEntry[] | null } = {}) {
  const [fetched, setFetched] = useState<PlanRateEntry[] | null>(null);
  useEffect(() => {
    if (external !== undefined) return;
    let live = true;
    const pull = () => {
      if (document.hidden) return;
      fetch("/api/kerr/usage/plans")
        .then((r) => (r.ok ? r.json() : null))
        .then((b: { companies?: PlanRateEntry[] } | null) => {
          if (live && b?.companies) setFetched(b.companies);
        }, () => undefined);
    };
    pull();
    const t = window.setInterval(pull, 5 * 60_000);
    return () => { live = false; window.clearInterval(t); };
  }, [external]);
  const companies = external !== undefined ? external : fetched;
  if (!companies?.length) return null;
  return (
    <section className="plan-gauges" aria-label="Plan windows">
      {companies.map((p) => (
        <div key={p.id} className="plan-gauge-pair">
          <p>{displayName(p.name)}</p>
          {p.gauges.length > 0 ? (
            <div>
              {p.gauges.map((g) => (
                <Gauge
                  key={`${p.id}-${g.label}`}
                  label={g.label}
                  value={g.usedPercent / 100}
                  reading={`${Math.round(g.usedPercent)}%`}
                  sub={until(g.resetsAt)}
                  warnAbove={0.8}
                />
              ))}
            </div>
          ) : p.summary ? (
            <div className="plan-ledger-card">
              <b>{p.summary.turns} {p.summary.turns === 1 ? "turn" : "turns"}{p.summary.tokens > 0 ? ` · ${tokens(p.summary.tokens)}` : ""}</b>
              <span>{p.summary.period}</span>
              {p.link && (
                <a
                  href={p.link.href}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => {
                    if (window.ogb?.openExternal) {
                      e.preventDefault();
                      void window.ogb.openExternal(p.link!.href);
                    }
                  }}
                >
                  {p.link.label} ↗
                </a>
              )}
            </div>
          ) : null}
        </div>
      ))}
    </section>
  );
}
