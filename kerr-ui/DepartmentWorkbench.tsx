import { useEffect, useRef, useState } from "react";
import { displayName, roleLine, type FloorDept } from "./agents-view";
import { agentStatus, officeRooms } from "./agent-office";
import type { ChainEntry } from "./chain";
import type { Profile, Session } from "./client";
import "./department-workbench.css";

const STATUS: Record<Session["state"], string> = { running: "Working", "needs-you": "Needs you", failed: "Failed", idle: "Idle" };
const PRIORITY: Record<Session["state"], number> = { "needs-you": 0, failed: 1, running: 2, idle: 3 };

interface WorkbenchProps {
  department: FloorDept;
  profiles: readonly Profile[];
  sessions: readonly Session[];
  entries: readonly ChainEntry[] | null;
  onOpen: (threadId: string) => void;
  onOpenAgent: (agentId: string) => void;
  onAdd?: (department: string) => void;
  onBack: () => void;
}

export function DepartmentWorkbench({ department, profiles, sessions, entries, onOpen, onOpenAgent, onAdd, onBack }: WorkbenchProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [selection, setSelection] = useState<string | null>(null);
  const roster = department.head ? [department.head, ...department.members] : department.members;
  const selected = roster.find((p) => p.id === selection) ?? roster[0];
  const members = new Set(roster.map((p) => p.id));
  const visibleNames = new Map(profiles.map((p) => [p.id, displayName(p.name)]));
  const visibleSessions = sessions.filter((session) => visibleNames.has(session.profileId));
  const byThread = new Map(visibleSessions.map((session) => [session.threadId, session]));
  const work = visibleSessions.filter((s) => members.has(s.profileId) && s.state !== "idle")
    .sort((a, b) => PRIORITY[a.state] - PRIORITY[b.state] || b.updatedAt - a.updatedAt);
  const latest = work.find((s) => s.profileId === selected?.id);
  const recent = visibleSessions.filter((s) => s.profileId === selected?.id).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  const handoff = entries?.filter((e) => e.kind === "handoff" && (e.from === selected?.id || e.to === selected?.id)
    && visibleNames.has(e.from) && visibleNames.has(e.to) && byThread.has(e.thread))
    .sort((a, b) => b.at - a.at)[0];
  const desks = new Map(officeRooms(roster, visibleSessions).flatMap((room) => room.desks).map((desk) => [desk.profile.id, desk]));
  useEffect(() => { heading.current?.focus(); }, [department.name]);
  return (
    <section className="department-workbench" aria-label="Department workbench">
      <header className="department-workbench-heading">
        <button type="button" className="ghost small" onClick={onBack}>Back to team</button>
        <h2 ref={heading} tabIndex={-1}>{department.name}</h2>
        {onAdd && <button type="button" className={!roster.length ? "primary small" : "ghost small"} onClick={() => onAdd(department.name)}>Add agent</button>}
      </header>
      {!selected ? <p className="quiet">No agents in this department.</p> : (
        <div className="department-workbench-columns">
          <section aria-label="Department roster">
            <h3>Roster</h3>
            <ul>
              {roster.map((p) => {
                const current = work.find((s) => s.profileId === p.id) ?? desks.get(p.id)?.session;
                return <li key={p.id}>
                  <button className="org-card" type="button" aria-pressed={selected.id === p.id} onClick={() => setSelection(p.id)}>
                    <span className="org-card-text"><strong>{displayName(p.name)}</strong>
                      <small>{p.id === department.head?.id ? "Department head" : STATUS[agentStatus(current)]}</small></span>
                  </button>
                </li>;
              })}
            </ul>
          </section>
          <section aria-label="Department work">
            <h3>Current work</h3>
            {work.length ? <ul>{work.map((s) => <li key={s.threadId}>
              <button type="button" className="org-card" onClick={() => onOpen(s.threadId)}>
                <span className="org-card-text"><strong>{s.title || "Untitled session"}</strong><small>{visibleNames.get(s.profileId)} · {STATUS[s.state]}</small></span>
              </button>
            </li>)}</ul> : <p className="quiet">No work in progress.</p>}
          </section>
          <section aria-label="Agent inspector" className="department-workbench-inspector">
            <h3>{displayName(selected.name)}</h3>
            <p className="quiet">{roleLine(selected, null, selected.model)}</p>
            {latest ? <div>
              <h4>{latest.state === "needs-you" ? "Needs attention" : latest.state === "failed" ? "Check failed work" : "Active assignment"}</h4>
              <p>{latest.title || "Untitled session"}</p>
              <button type="button" className="ghost small" onClick={() => onOpen(latest.threadId)}>Open assignment</button>
            </div> : <p className="quiet">No active assignment.</p>}
            {handoff && <div>
              <h4>Latest handoff</h4>
              <p>{visibleNames.get(handoff.from)} → {visibleNames.get(handoff.to)}</p>
              {handoff.note.trim() && <p className="quiet">{handoff.note}</p>}
              <button type="button" className="ghost small" onClick={() => onOpen(handoff.thread)}>Open handoff</button>
            </div>}
            <button type="button" className="ghost small" onClick={() => recent ? onOpen(recent.threadId) : onOpenAgent(selected.id)}>Open agent chat</button>
          </section>
        </div>
      )}
    </section>
  );
}
