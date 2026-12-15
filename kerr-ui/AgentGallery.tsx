// The Agents tab's home: the Chief of Staff's banner with the ask box, then every agent as a card with a live 3D orb in
// its model family's colour, what it is doing now, its model and its health. Grouped by department, or by the kind of
// model when the whole team sits in one department.
import type { CSSProperties, ReactNode } from "react";
import type { Profile, Session } from "./client";
import type { AgentMood } from "./AgentOrb";
import { agentColor, groupAgents, type GroupBy } from "./agent-groups";
import { displayName } from "./agents-view";
import { prettyModel } from "./AgentsDeck";
import { agentHealth } from "./FeatureViews";
import { departmentOf } from "./org-view";

const STATUS: Record<AgentMood, { label: string; tone: string }> = {
  idle: { label: "Ready", tone: "idle" },
  running: { label: "Working", tone: "live" },
  thinking: { label: "Thinking", tone: "live" },
  writing: { label: "Writing", tone: "live" },
  "needs-you": { label: "Needs you", tone: "warn" },
};

function nowLine(agent: Profile, sessions: readonly Session[], mood: AgentMood): string {
  const mine = sessions.filter((s) => s.profileId === agent.id).sort((a, b) => b.updatedAt - a.updatedAt);
  const live = mine.find((s) => s.state === "needs-you") ?? mine.find((s) => s.state === "running");
  if (live && mood !== "idle") return live.title;
  const preview = agent.preview?.replace(/\s+/g, " ").trim();
  return preview || agent.description?.trim() || "Ready for work";
}

export function AgentCard({ agent, sessions, mood, selected, onPick }: {
  agent: Profile; sessions: readonly Session[]; mood: AgentMood; selected?: boolean; onPick: (id: string) => void;
}) {
  const color = agentColor(agent);
  const status = STATUS[mood];
  const health = agentHealth(agent.id, sessions);
  return (
    <button type="button" className={`holo-card${selected ? " selected" : ""}${mood !== "idle" ? " active" : ""}`}
      style={{ "--agent": color } as CSSProperties} onClick={() => onPick(agent.id)} title={`Open ${displayName(agent.name)}`}>
      <span className="holo-orb" data-orb={color} data-orb-mood={mood} aria-hidden />
      <span className="holo-meta">
        <span className="holo-title">
          <strong>{displayName(agent.name)}</strong>
          <span className={`holo-status ${status.tone}`}><i aria-hidden />{status.label}</span>
        </span>
        <span className="holo-now">{nowLine(agent, sessions, mood)}</span>
        <span className="holo-foot">
          <span>{agent.model ? prettyModel(agent.model) : "No default model"}</span>
          {health !== undefined && <span title="How cleanly its latest session ran">Health {health}</span>}
        </span>
        <span className="holo-bar" aria-hidden><i style={{ width: `${health ?? 0}%` }} /></span>
      </span>
    </button>
  );
}

export function ChiefBanner({ chief, sessions, mood, working, waiting, onPick, children }: {
  chief: Profile; sessions: readonly Session[]; mood: AgentMood; working: number; waiting: number; onPick: (id: string) => void; children?: ReactNode;
}) {
  const color = agentColor(chief);
  const line = [working ? `${working} working` : "Everyone is ready", waiting ? `${waiting} need${waiting === 1 ? "s" : ""} you` : null].filter(Boolean).join(" · ");
  return (
    <section className="chief-banner" style={{ "--agent": color } as CSSProperties} aria-label="Chief of Staff">
      <button type="button" className="chief-orb" data-orb={color} data-orb-mood={mood} onClick={() => onPick(chief.id)} aria-label={`Open ${displayName(chief.name)}`} />
      <div className="chief-copy">
        <span className="eyebrow">Chief of Staff</span>
        <button type="button" className="chief-name" onClick={() => onPick(chief.id)}>{displayName(chief.name)}</button>
        <p>{line}{chief.model ? ` · ${prettyModel(chief.model)}` : ""}</p>
        <p className="chief-now">{nowLine(chief, sessions, mood)}</p>
      </div>
      <div className="chief-ask">{children}</div>
    </section>
  );
}

export function AgentGallery({ profiles, sessions, chief, groupBy, moodOf, selected, onPick, onDepartment }: {
  profiles: readonly Profile[]; sessions: readonly Session[]; chief: string | null; groupBy: GroupBy;
  moodOf: (id: string) => AgentMood; selected?: string | null; onPick: (id: string) => void; onDepartment?: (name: string) => void;
}) {
  const team = profiles.filter((p) => p.id !== chief);
  const groups = groupAgents(team, groupBy, departmentOf);
  return (
    <div className="holo-gallery">
      {groups.map((group) => (
        <section key={group.name} className="holo-group" aria-label={group.name}>
          <header className="holo-group-head">
            <h3>{group.name}</h3>
            <span>{group.members.length} {group.members.length === 1 ? "agent" : "agents"}</span>
            {groupBy === "department" && onDepartment && <button type="button" className="ghost small" onClick={() => onDepartment(group.name)}>Open workbench</button>}
          </header>
          <div className="holo-grid">
            {group.members.map((agent) => (
              <AgentCard key={agent.id} agent={agent} sessions={sessions} mood={moodOf(agent.id)} selected={agent.id === selected} onPick={onPick} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
