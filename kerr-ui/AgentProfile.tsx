// An agent's full-page profile: a large live orb in its model's colour ringed by its skills, who it is and where it sits,
// its health, success rate and plan use, what it did today, and who it works with. Everything shown is read from its
// sessions, skills and the chain of handoffs; nothing is filled in.
import { useEffect, useState, type CSSProperties } from "react";
import type { Profile, Session } from "./client";
import type { AgentMood } from "./AgentOrb";
import { agentColor } from "./agent-groups";
import { displayName, roleLine } from "./agents-view";
import { AgentStats, prettyModel } from "./AgentsDeck";
import { loadChain, type ChainEntry } from "./chain";

type Skill = { name: string };

function since(ms: number): string {
  const minutes = Math.max(1, Math.round((Date.now() - ms) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h` : `${Math.round(hours / 24)} d`;
}
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const STATE: Record<string, { label: string; tone: string }> = {
  running: { label: "Working", tone: "live" }, "needs-you": { label: "Needs you", tone: "warn" },
  failed: { label: "Failed", tone: "bad" }, idle: { label: "Finished", tone: "idle" },
};

export function AgentProfile({ agent, profiles, sessions, mood, subtitle, chain, onChat, onTask, onSettings, onPick, onArchive, onDelete }: {
  agent: Profile; profiles: readonly Profile[]; sessions: readonly Session[]; mood: AgentMood; subtitle: string; chain: string[];
  onChat: (threadId?: string) => void; onTask: () => void; onSettings: () => void; onPick: (id: string) => void;
  onArchive?: () => void; onDelete?: () => void;
}) {
  const color = agentColor(agent);
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [entries, setEntries] = useState<ChainEntry[]>([]);
  useEffect(() => {
    let live = true;
    setSkills(null);
    fetch(`/api/bots/${encodeURIComponent(agent.id)}/skills`).then((r) => r.json()).then(
      (b: { skills?: Skill[] }) => { if (live) setSkills(b.skills ?? []); }, () => { if (live) setSkills([]); });
    loadChain().then((list) => { if (live) setEntries(list); }, () => undefined);
    return () => { live = false; };
  }, [agent.id]);

  const mine = sessions.filter((s) => s.profileId === agent.id).sort((a, b) => b.updatedAt - a.updatedAt);
  const live = mine.find((s) => s.state === "needs-you") ?? mine.find((s) => s.state === "running");
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const todays = mine.filter((s) => s.updatedAt >= today.getTime()).slice(0, 6);
  const timeline = todays.length ? todays : mine.slice(0, 4);
  const name = (id: string) => displayName(profiles.find((p) => p.id === id)?.name ?? id);
  const partners = new Map<string, { sent: number; received: number }>();
  for (const e of entries) {
    if (e.from === agent.id && e.to !== agent.id) { const p = partners.get(e.to) ?? { sent: 0, received: 0 }; p.sent++; partners.set(e.to, p); }
    if (e.to === agent.id && e.from !== agent.id) { const p = partners.get(e.from) ?? { sent: 0, received: 0 }; p.received++; partners.set(e.from, p); }
  }
  const works = [...partners].filter(([id]) => profiles.some((p) => p.id === id)).sort((a, b) => (b[1].sent + b[1].received) - (a[1].sent + a[1].received)).slice(0, 4);
  const shownSkills = (skills ?? []).slice(0, 8);
  const status = mood === "idle" ? { label: "Ready", tone: "idle" } : mood === "needs-you" ? { label: "Needs you", tone: "warn" } : { label: live ? `Working · ${since(live.updatedAt)}` : "Working", tone: "live" };
  const role = roleLine(agent);

  return (
    <div className="agent-profile" style={{ "--agent": color } as CSSProperties}>
      <section className="ap-hero">
        <div className="ap-stage">
          <span className="ap-orb" data-orb={color} data-orb-mood={mood} data-orb-variant="hero" aria-hidden />
          <div className="ap-skills" aria-label="Skills">
            {shownSkills.map((s, i) => {
              const angle = (i / Math.max(shownSkills.length, 1)) * Math.PI * 2 - Math.PI / 2;
              const x = Math.max(17, Math.min(83, 50 + Math.cos(angle) * 33));
              const y = Math.max(10, Math.min(90, 50 + Math.sin(angle) * 39));
              return (
                <span
                  key={s.name}
                  className="ap-skill"
                  title={s.name}
                  style={{ left: `${x.toFixed(1)}%`, top: `${y.toFixed(1)}%`, animationDelay: `${i * -1.3}s` } as CSSProperties}
                >
                  {s.name}
                </span>
              );
            })}
          </div>
        </div>
        <div className="ap-copy">
          <span className="eyebrow">{[subtitle, chain.length ? `reports to ${chain.map(name).join(" › ")}` : null].filter(Boolean).join(" · ")}</span>
          <h1>{displayName(agent.name)}</h1>
          {role && <p className="ap-role">{role}</p>}
          <div className="ap-chips">
            <span className={`hero-status ${status.tone}`}><i aria-hidden />{status.label}</span>
            <span className="ap-chip">{agent.model ? prettyModel(agent.model) : "No default model"}</span>
            {skills && <span className="ap-chip">{skills.length} skills</span>}
            <span className="ap-chip">{mine.length} sessions</span>
          </div>
          <div className="ap-actions">
            <button type="button" className="ap-primary" onClick={() => onChat(live?.threadId ?? agent.mainThread ?? undefined)}>{live ? "Open live chat" : "Open chat"}</button>
            <button type="button" className="ap-secondary" onClick={onTask}>Give it a task</button>
            <button type="button" className="ap-secondary" onClick={onSettings}>Settings</button>
            {onArchive && <button type="button" className="ap-secondary" onClick={onArchive}>Archive</button>}
            {onDelete && <button type="button" className="ap-danger" onClick={onDelete}>Delete</button>}
          </div>
          <div className="ap-gauges"><AgentStats agent={agent} sessions={sessions as Session[]} /></div>
        </div>
      </section>
      <section className="ap-lower">
        <div className="ap-box">
          <span className="eyebrow">{todays.length ? "Today" : "Recent"}</span>
          {timeline.length ? (
            <ol className="ap-timeline">
              {timeline.map((s) => (
                <li key={s.threadId} className={STATE[s.state]?.tone ?? "idle"}>
                  <button type="button" onClick={() => onChat(s.threadId)}>
                    <b>{s.title || "Untitled session"}</b>
                    <small>{STATE[s.state]?.label ?? "Finished"} · {clock(s.updatedAt)}</small>
                  </button>
                </li>
              ))}
            </ol>
          ) : <p className="quiet">No sessions yet. Give it a task to start one.</p>}
        </div>
        <div className="ap-box">
          <span className="eyebrow">Works with</span>
          {works.length ? (
            <ul className="ap-partners">
              {works.map(([id, n]) => {
                const partner = profiles.find((p) => p.id === id)!;
                const c = agentColor(partner);
                return (
                  <li key={id}>
                    <button type="button" onClick={() => onPick(id)}>
                      <i style={{ background: c, boxShadow: `0 0 10px ${c}` }} aria-hidden />
                      <span>{displayName(partner.name)}</span>
                      <em>{[n.sent ? `sent ${n.sent}` : null, n.received ? `got ${n.received}` : null].filter(Boolean).join(" · ")}</em>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : <p className="quiet">No handoffs with other agents yet.</p>}
          {agent.description && agent.description !== role && <><span className="eyebrow ap-gap">About</span><p className="ap-about">{agent.description}</p></>}
        </div>
      </section>
    </div>
  );
}
