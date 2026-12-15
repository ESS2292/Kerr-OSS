// Round seven, the Agents overhaul pieces: the crest (an agent's monogram in its colour, its model and a presence ring),
// the profile banner and its numbers, skills as a chip cloud, comparing two agents, the quick-switch dock and the
// conversation rail.
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { openSession, useKerr, type Profile, type Row, type Session } from "./client";
import { loadSamples } from "./activity-history";
import { orbColor, type AgentMood } from "./AgentOrb";
import { agentNumbers, averageTurn, displayName, dockOf, skillGroups } from "./agents-view";
import { Empty, Skeleton } from "./EmptyState";
import { agentHealth, DUEL_PREFILL_EVENT, OPEN_WORK_EVENT, prettyModel } from "./boot-widgets";
import { agentMood, latestStep } from "./liveliness";
import { signatureColor, signatureOf } from "./model-signature";
import { departmentOf } from "./org-view";
import { duration } from "./ux-more";
import { useDialog } from "./use-dialog";
import { orbVars } from "./dept-hue";
import { agentColor } from "./agent-groups";

const TURN_TTL_MS = 30_000;
export type TurnAverageCache = Map<string, { at: number; avg: number | null }>;

/** A cached average turn, or undefined when the entry is missing or older than the TTL. */
export function rememberedTurnAverage(cache: TurnAverageCache, key: string, now: number, ttl = TURN_TTL_MS): number | null | undefined {
  const hit = cache.get(key);
  if (!hit || now - hit.at >= ttl) return undefined;
  return hit.avg;
}

export function rememberTurnAverage(cache: TurnAverageCache, key: string, avg: number | null, now: number): void {
  cache.set(key, { at: now, avg });
}

export { DUEL_PREFILL_EVENT, OPEN_WORK_EVENT, prettyModel };

const EMPTY: ReadonlySet<string> = new Set();
export const moodFor = (id: string, sessions: readonly Session[], streaming: ReadonlySet<string> = EMPTY): AgentMood => agentMood(id, sessions as Session[], streaming);

// ---------- 2 and 13. the crest ----------

export function AgentCrest({ profile, size = 40, mood = "idle", model = true }: { profile: Pick<Profile, "name" | "look" | "model"> & { section?: string; engine?: string }; size?: number; mood?: AgentMood; model?: boolean }) {
  const family = signatureOf(profile.model)?.family ?? null;
  const jewel = agentColor(profile, 56);
  const style = {
    "--crest": orbColor(profile.look.color),
    "--agent": jewel,
    ...orbVars(profile.name, departmentOf(profile.section), profile.model),
    width: size,
    height: size,
  } as CSSProperties;
  return (
    <span className={`crest ${mood}`} style={style} role="img" aria-label={`${displayName(profile.name)}${mood === "needs-you" ? ", needs you" : mood !== "idle" ? ", working" : ""}`}>
      <span className="crest-orb" aria-hidden />
      <svg className="crest-ring" viewBox="0 0 40 40" aria-hidden>
        <circle className="crest-bezel" cx="20" cy="20" r="16.4" />
        {size >= 24 && <ellipse className="crest-gimbal" cx="20" cy="20" rx="18.6" ry="6.2" transform="rotate(-22 20 20)" />}
        <circle className="crest-track" cx="20" cy="20" r="18.8" />
        <circle className="crest-arc" cx="20" cy="20" r="18.8" pathLength="100" />
      </svg>
      {model && family && size >= 28 && <i className="crest-model" style={{ background: signatureColor(profile.model, 74) }} title={family} />}
    </span>
  );
}

// ---------- 4. live activity ----------

export function Sparkline({ bins, width = 96, height = 22 }: { bins: number[]; width?: number; height?: number }) {
  const peak = Math.max(1, ...bins);
  const step = width / Math.max(1, bins.length - 1);
  const pts = bins.map((v, i) => `${(i * step).toFixed(1)},${(height - 2 - (v / peak) * (height - 4)).toFixed(1)}`).join(" ");
  const quiet = bins.every((b) => b === 0);
  return (
    <svg className={`sparkline${quiet ? " quiet" : ""}`} width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden>
      <polyline points={`0,${height} ${pts} ${width},${height}`} className="spark-fill" />
      <polyline points={pts} className="spark-line" />
    </svg>
  );
}

let samplesCache = { at: 0, list: loadSamples() };
export function useSamples() {
  const [list, setList] = useState(samplesCache.list);
  useEffect(() => {
    const read = () => { if (Date.now() - samplesCache.at > 30_000) samplesCache = { at: Date.now(), list: loadSamples() }; setList(samplesCache.list); };
    read();
    const t = window.setInterval(() => { if (!document.hidden) read(); }, 60_000);
    return () => window.clearInterval(t);
  }, []);
  return list;
}

export function NowDoing({ profileId, sessions }: { profileId: string; sessions: readonly Session[] }) {
  const working = sessions.filter((s) => s.profileId === profileId && (s.state === "running" || s.state === "needs-you")).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  const rows = useKerr((s) => (working ? s.rows[working.threadId] : undefined));
  const live = useKerr((s) => (working ? Boolean(s.live[working.threadId]) : false));
  useEffect(() => { if (working && !rows) void openSession(working.threadId).catch(() => undefined); }, [working?.threadId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!working) return null;
  return <span className={`now-doing ${working.state}`}>{working.state === "needs-you" ? "Waiting for you" : latestStep(working, rows, live) || "Working"}</span>;
}

// ---------- 5 and 6. profile banner and numbers ----------

export function AgentBanner({ agent, mood, subtitle, chain, modelLabel, chatModel, onChat }: {
  agent: Profile; mood: AgentMood; subtitle: string; chain: { id: string; name: string }[]; modelLabel: string; chatModel: string | null;
  onChat: () => void;
}) {
  const color = agentColor(agent);
  return (
    <div className="agent-banner agent-hero" style={{ "--crest": orbColor(agent.look.color), "--agent": color } as CSSProperties}>
      <span className="hero-orb" data-orb={color} data-orb-mood={mood} aria-hidden />
      <span className="ident-copy">
        <span className="eyebrow">{subtitle}</span>
        <strong>{displayName(agent.name)}</strong>
        <span className="hero-chips">
          <span className={`hero-status ${mood === "idle" ? "idle" : mood === "needs-you" ? "warn" : "live"}`}><i aria-hidden />{mood === "idle" ? "Ready" : mood === "needs-you" ? "Needs you" : "Working"}</span>
          <span className="hero-model">{prettyModel(modelLabel)}</span>
        </span>
      </span>
      <button type="button" className="hero-chat" onClick={onChat}>Main chat</button>
      {chain.length > 0 && (
        <p className="chain-path" aria-label="Chain of command">
          <span>You</span>{chain.map((c) => <span key={c.id}><i aria-hidden> › </i>{c.name}</span>)}<span><i aria-hidden> › </i>{displayName(agent.name)}</span>
        </p>
      )}
      {chatModel && <p className="quiet pnote">This conversation runs on {prettyModel(chatModel)}. New sessions start on the default.</p>}
    </div>
  );
}

const planCache: { at: number; rows: { id: string; ok: boolean; weekly?: { available: boolean; usedPercent: number | null } }[] } = { at: 0, rows: [] };
const turnCache: TurnAverageCache = new Map();

export function AgentStats({ agent, sessions }: { agent: Profile; sessions: Session[] }) {
  const n = agentNumbers(agent.id, sessions);
  const health = agentHealth(agent.id, sessions);
  const [avg, setAvg] = useState<number | null>(null);
  const [weekly, setWeekly] = useState<number | null>(null);
  const recent = useMemo(() => sessions.filter((s) => s.profileId === agent.id).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6).map((s) => s.threadId), [sessions, agent.id]);
  const recentKey = recent.join("\n");
  useEffect(() => {
    const remembered = rememberedTurnAverage(turnCache, recentKey, Date.now());
    if (remembered !== undefined) { setAvg(remembered); return; }
    let live = true;
    void Promise.all(recent.map((t) => fetch(`/api/kerr/usage/thread?threadId=${encodeURIComponent(t)}`).then((r) => r.json()).then((b: { usage?: { turns?: { seconds: number }[] } }) => b.usage?.turns ?? [], () => [])))
      .then((lists) => {
        const avg = averageTurn(lists.flat());
        rememberTurnAverage(turnCache, recentKey, avg, Date.now());
        if (live) setAvg(avg);
      });
    return () => { live = false; };
  }, [recentKey]); // eslint-disable-line react-hooks/exhaustive-deps -- recentKey is the thread list
  useEffect(() => {
    let live = true;
    const use = () => { const row = planCache.rows.find((r) => r.ok && r.id === agent.engine); if (live) setWeekly(row?.weekly?.available ? row.weekly.usedPercent : null); };
    if (Date.now() - planCache.at < 5 * 60_000) use();
    else fetch("/api/plan-usage").then((r) => r.json()).then((b: { providers?: typeof planCache.rows }) => { planCache.at = Date.now(); planCache.rows = b.providers ?? []; use(); }, () => undefined);
    return () => { live = false; };
  }, [agent.engine]);
  // Each tile: the number, a plain label, and what it counts.
  const dash = "\u2013";
  const tiles: [string, string, string][] = [
    [String(n.sessions), n.working ? `${n.working} working` : n.sessions === 1 ? "session" : "sessions", "Sessions this agent has, all time"],
    [n.successRate === null ? dash : `${Math.round(n.successRate * 100)}%`, "finished OK", "Share of its finished sessions that ended without failing"],
    [avg === null ? dash : avg < 60 ? `${Math.round(avg)}s` : `${(avg / 60).toFixed(1)}m`, "per turn", "Average time a turn took in its recent sessions"],
    [weekly === null ? dash : `${Math.round(weekly)}%`, "of plan used", "Share of this week's plan limit used on its engine"],
  ];
  const gauges: { label: string; value: number | null; text: string; color: string; why: string }[] = [
    { label: "Health", value: health ?? null, text: health === undefined ? dash : String(health), color: "#3ee08f", why: "How cleanly its latest session ran, out of 100" },
    { label: "Finished OK", value: n.successRate === null ? null : n.successRate * 100, text: tiles[1]![0], color: "var(--agent, #ff8a4c)", why: tiles[1]![2] },
    { label: "Plan used", value: weekly, text: tiles[3]![0], color: "#4d8dff", why: tiles[3]![2] },
  ];
  return (
    <div className="agent-stats">
      <div className="as-gauges">
        {gauges.map((g) => <Gauge key={g.label} {...g} />)}
      </div>
      <p className="quiet as-last">{tiles[0]![0]} {tiles[0]![1]} · {tiles[2]![0]} {tiles[2]![1]}{n.lastActive ? ` · last active ${duration(Date.now() - n.lastActive)} ago` : ""}</p>
    </div>
  );
}

const CHRONO_TICKS = Array.from({ length: 36 }, (_, i) => {
  const a = (i / 36) * Math.PI * 2;
  const major = i % 3 === 0;
  const r0 = major ? 17.4 : 18.2;
  const r1 = 19.6;
  return {
    i,
    major,
    x1: (28 + Math.cos(a) * r0).toFixed(2),
    y1: (28 + Math.sin(a) * r0).toFixed(2),
    x2: (28 + Math.cos(a) * r1).toFixed(2),
    y2: (28 + Math.sin(a) * r1).toFixed(2),
  };
});

function Gauge({ label, value, text, color, why }: { label: string; value: number | null; text: string; color: string; why: string }) {
  const circumference = 2 * Math.PI * 23;
  const filled = value === null ? 0 : Math.max(0, Math.min(100, value)) / 100 * circumference;
  return (
    <div className="as-gauge" title={why}>
      <svg viewBox="0 0 56 56" aria-hidden>
        <g className="as-gauge-ticks">
          {CHRONO_TICKS.map((t) => (
            <line key={t.i} x1={t.x1} y1={t.y1} x2={t.x2} y2={t.y2} className={t.major ? "major" : undefined} />
          ))}
        </g>
        <circle cx="28" cy="28" r="23" className="as-gauge-track" />
        <circle cx="28" cy="28" r="23" className="as-gauge-fill" style={{ stroke: color, strokeDasharray: `${filled} ${circumference}` }} />
      </svg>
      <b>{text}</b>
      <span>{label}</span>
    </div>
  );
}

// ---------- 7. skills ----------

type Skill = { name: string; description?: string; enabled?: boolean };

export function SkillCloud({ agentId }: { agentId: string }) {
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  useEffect(() => {
    let live = true;
    setSkills(null);
    fetch(`/api/bots/${encodeURIComponent(agentId)}/skills`).then((r) => r.json()).then((b: { skills?: Skill[] }) => { if (live) setSkills(b.skills ?? []); }, () => { if (live) setSkills([]); });
    return () => { live = false; };
  }, [agentId]);
  if (!skills) return <Skeleton label="Reading skills" lines={4} />;
  if (!skills.length) return <Empty title="No skills yet">Skills teach an agent a way of working. Add them in the agent's Settings.</Empty>;
  const needle = q.trim().toLowerCase();
  const shown = needle ? skills.filter((s) => `${s.name} ${s.description ?? ""}`.toLowerCase().includes(needle)) : skills;
  const groups = skillGroups(shown);
  const byName = new Map(skills.map((s) => [s.name, s]));
  let budget = all || needle ? Infinity : 90;
  return (
    <div className="skill-cloud">
      <input className="skill-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${skills.length} skills`} aria-label="Search skills" />
      {groups.map((g) => {
        if (budget <= 0) return null;
        const names = g.names.slice(0, budget);
        budget -= names.length;
        return (
          <section key={g.group}>
            <h4>{g.group}<span>{g.names.length}</span></h4>
            <div className="chips">{names.map((n) => <span key={n} className={`skill-chip${byName.get(n)?.enabled === false ? " off" : ""}`} title={byName.get(n)?.description ?? n}>{n.replace(`${g.group}-`, "").replace(`${g.group}:`, "")}</span>)}</div>
          </section>
        );
      })}
      {!all && !needle && skills.length > 90 && <button className="link" onClick={() => setAll(true)}>Show all {skills.length}</button>}
    </div>
  );
}

// ---------- 11. compare two agents ----------

export function CompareSheet({ profiles, sessions, initial, onClose }: { profiles: Profile[]; sessions: Session[]; initial?: string | null; onClose: () => void }) {
  const [a, setA] = useState(initial ?? profiles[0]?.id ?? "");
  const [b, setB] = useState(profiles.find((p) => p.id !== (initial ?? profiles[0]?.id))?.id ?? "");
  const [skills, setSkills] = useState<Record<string, number | null>>({});
  useEffect(() => {
    for (const id of [a, b]) if (id && !(id in skills)) fetch(`/api/bots/${encodeURIComponent(id)}/skills`).then((r) => r.json()).then((x: { skills?: unknown[] }) => setSkills((m) => ({ ...m, [id]: x.skills?.length ?? null })), () => undefined);
  }, [a, b]); // eslint-disable-line react-hooks/exhaustive-deps
  const pa = profiles.find((p) => p.id === a);
  const pb = profiles.find((p) => p.id === b);
  const col = (p: Profile | undefined) => {
    if (!p) return null;
    const n = agentNumbers(p.id, sessions);
    const h = agentHealth(p.id, sessions);
    return [
      ["Model", p.model ? prettyModel(p.model) : "–"], ["Family", signatureOf(p.model)?.family ?? "Other"], ["Department", departmentOf(p.section)],
      ["Skills", skills[p.id] === undefined ? "…" : String(skills[p.id] ?? "–")], ["Sessions", String(n.sessions)],
      ["Finished cleanly", n.successRate === null ? "–" : `${Math.round(n.successRate * 100)}%`], ["Health", h === undefined ? "–" : String(h)],
    ] as [string, string][];
  };
  const ca = col(pa); const cb = col(pb);
  const duel = () => {
    if (!pa || !pb) return;
    window.dispatchEvent(new CustomEvent(DUEL_PREFILL_EVENT, { detail: { a: `${pa.engine}::${pa.model}`, b: `${pb.engine}::${pb.model}` } }));
    window.dispatchEvent(new CustomEvent(OPEN_WORK_EVENT, { detail: "duel" }));
    onClose();
  };
  useDialog(onClose);
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="sheet compare" role="dialog" aria-modal="true" aria-label="Compare agents" onMouseDown={(e) => e.stopPropagation()}>
        <p className="eyebrow">Compare agents</p>
        <div className="compare-grid">
          <span />
          {[[a, setA, pa], [b, setB, pb]].map(([id, set, p], i) => (
            <div key={i} className="compare-head">
              {p && <AgentCrest profile={p as Profile} size={56} />}
              <select value={id as string} onChange={(e) => (set as (v: string) => void)(e.target.value)} aria-label={`Agent ${i ? "B" : "A"}`}>
                {profiles.map((x) => <option key={x.id} value={x.id}>{displayName(x.name)}</option>)}
              </select>
            </div>
          ))}
          {(ca ?? []).map(([label, va], i) => {
            const vb = cb?.[i]?.[1] ?? "–";
            return [
              <span key={`l${i}`} className="cmp-label">{label}</span>,
              <span key={`a${i}`} className={`cmp-val${va !== vb ? " diff" : ""}`}>{va}</span>,
              <span key={`b${i}`} className={`cmp-val${va !== vb ? " diff" : ""}`}>{vb}</span>,
            ];
          })}
        </div>
        <div className="row-actions">
          <button className="primary" disabled={!pa || !pb || a === b || !pa.model || !pb.model} onClick={duel}>Duel their models</button>
          <button className="ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

// ---------- 15. quick-switch dock ----------

export function QuickDock({ profiles, sessions, current, streaming, onPick, visual = false }: { profiles: Profile[]; sessions: Session[]; current: string | null; streaming: ReadonlySet<string>; onPick: (id: string) => void; visual?: boolean }) {
  const dock = useMemo(() => dockOf(profiles, sessions), [profiles, sessions]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || !/^[1-9]$/.test(e.key)) return;
      if (!document.querySelector(".agents2")?.closest("[hidden]") && document.querySelector(".agents2")) {
        const p = dock[Number(e.key) - 1];
        if (p) { e.preventDefault(); onPick(p.id); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dock, onPick]);
  if (!visual || dock.length < 2) return null;
  return (
    <div className="quick-dock" role="toolbar" aria-label="Quick switch (Alt+1 to 9)">
      {dock.map((p, i) => (
        <button key={p.id} className={current === p.id ? "on" : ""} onClick={() => onPick(p.id)} title={`${displayName(p.name)} (Alt+${i + 1})`} aria-label={`${displayName(p.name)}, Alt+${i + 1}`}>
          <AgentCrest profile={p} size={30} mood={moodFor(p.id, sessions, streaming)} model={false} />
          <kbd>{i + 1}</kbd>
        </button>
      ))}
    </div>
  );
}

// ---------- 14. conversation rail ----------

export function ChatRail({ threadId }: { threadId: string | null }) {
  const rows = useKerr((s) => (threadId ? s.rows[threadId] : undefined));
  useEffect(() => { if (threadId && !rows) void openSession(threadId).catch(() => undefined); }, [threadId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!threadId || !rows || rows.length < 3) return null;
  const kind = (r: Row) => (r.kind === "user" ? "you" : r.kind === "ask" ? "ask" : r.kind === "tool" ? (r.tool.done && r.tool.ok === false ? "fail" : "tool") : r.kind === "turn" ? (r.ok ? null : "fail") : null);
  const marks = rows.map((r, i) => ({ i, k: kind(r) })).filter((m) => m.k);
  const jump = (fraction: number) => {
    const root = document.querySelector(".agent-stage .agent-chat") ?? document.querySelector(".agent-stage");
    const scroller = root ? [...root.querySelectorAll<HTMLElement>("*")].find((el) => el.scrollHeight > el.clientHeight + 40 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) : null;
    if (scroller) scroller.scrollTo({ top: fraction * (scroller.scrollHeight - scroller.clientHeight), behavior: "smooth" });
  };
  return (
    <nav className="chat-rail" aria-label="Conversation timeline">
      {marks.map((m) => <button key={m.i} className={`cr-mark ${m.k}`} style={{ top: `${(m.i / Math.max(1, rows.length - 1)) * 100}%` }} onClick={() => jump(m.i / Math.max(1, rows.length - 1))} title={m.k === "you" ? "You" : m.k === "ask" ? "Approval" : m.k === "fail" ? "Error" : "Tool call"} aria-label={m.k ?? ""} />)}
    </nav>
  );
}

/** A switch that looks like one, for the details panel. */
export function Switch({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch${on ? " on" : ""}`} onClick={() => onChange(!on)}><i /></button>;
}
