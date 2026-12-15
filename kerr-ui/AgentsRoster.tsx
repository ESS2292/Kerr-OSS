// The Agents roster: search, departments, drag/drop and the agent context menu. It owns its own query and menu state so
// typing in search never re-renders the stage, chat or inspector beside it.
import { memo, useCallback, useMemo, useRef, useState, useLayoutEffect, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { AgentCrest, prettyModel, QuickDock } from "./AgentsDeck";
import { agentMood, type LiveMood } from "./liveliness";
import { countThreads, displayName, matchesAgent, roleLine } from "./agents-view";
import { signatureOf } from "./model-signature";
import { departmentOf, type OrgState } from "./org-view";
import type { OrgPatch } from "./org-client";
import { archiveAgent, updateAgent } from "./agents-api";
import { InboxLoader, RoomsSection, type Room } from "./AgentRooms";
import * as Icon from "./Icons";
import type { Profile, Session } from "./client";

const DRAG = "application/x-kerr-agent";
const COLLAPSED_KEY = "kerr.agents.collapsed";
const readCollapsed = (): string[] => { try { return JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]") as string[]; } catch { return []; } };
const laneColor = (name: string): string => {
  if (name === "General") return "var(--t3)";
  let h = 7;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 70% 58%)`;
};

const MemoQuickDock = memo(QuickDock);
const MemoRoomsSection = memo(RoomsSection);
const MemoInboxLoader = memo(InboxLoader);

export type RosterSheet =
  | { kind: "new"; department?: string }
  | { kind: "templates" }
  | { kind: "department" }
  | { kind: "rename-dept"; name: string }
  | { kind: "delete-dept"; name: string; count: number }
  | { kind: "compare"; agent?: string }
  | { kind: "delete"; agent: Profile }
  | { kind: "delete-room"; room: Room };

type Menu = { agent: Profile; x: number; y: number } | null;

export function AgentsRoster({
  profiles, sessions, org, chief, chiefProfile, waiting, error, streaming, picked, inbox, room, rooms, looks,
  onPick, onHome, home, onInbox, onRoom, onNewRoom, onSheet, onNewSession, onMove, onSave, onAct,
}: {
  profiles: Profile[]; sessions: Session[]; org: OrgState; chief: string | null; chiefProfile: Profile | null;
  waiting: number; error: string | null; streaming: ReadonlySet<string>; picked: string | null; inbox: boolean; room: string | null;
  rooms: Room[]; looks: Record<string, { color: Profile["look"]["color"]; name: string }>;
  onPick: (id: string | null) => void; onHome: () => void; home: boolean; onInbox: () => void; onRoom: (id: string) => void; onNewRoom: () => void;
  onSheet: (sheet: RosterSheet) => void; onNewSession: (agent: Profile) => void;
  onMove: (agentId: string, dept: string) => void;
  onSave: (patch: OrgPatch) => Promise<void>; onAct: (work: () => Promise<unknown>) => void;
}) {
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<string[]>(readCollapsed);
  const [menu, setMenu] = useState<Menu>(null);
  const [plus, setPlus] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);

  const pick = useCallback((id: string | null) => onPick(id), [onPick]);
  const newRoom = useCallback(() => onNewRoom(), [onNewRoom]);
  const requestDeleteRoom = useCallback((r: Room) => onSheet({ kind: "delete-room", room: r }), [onSheet]);
  const threadCounts = useMemo(() => countThreads(profiles, sessions), [profiles, sessions]);
  const allDepartments = useMemo(() => [...new Set(profiles.map((p) => departmentOf(p.section)))].sort(), [profiles]);
  const needle = query.trim().toLowerCase();
  const shown = useMemo(() => profiles.filter((p) => p.id !== chief && matchesAgent(p, needle)), [profiles, chief, needle]);
  const departments = useMemo(() => {
    const map = new Map<string, Profile[]>();
    for (const p of shown) map.set(departmentOf(p.section), [...(map.get(departmentOf(p.section)) ?? []), p]);
    const names = [...map.keys()].sort((a, b) => (a === "General" ? 1 : b === "General" ? -1 : a.localeCompare(b)));
    return names.map((name) => {
      const head = org.heads[name];
      const members = map.get(name)!.sort((a, b) => (a.id === head ? -1 : b.id === head ? 1 : a.name.localeCompare(b.name)));
      return { name, head, members };
    });
  }, [shown, org.heads]);
  const matchCount = shown.length + (chiefProfile && matchesAgent(chiefProfile, needle) ? 1 : 0);
  const rowMeta = useMemo(() => new Map(profiles.map((p) => {
    const count = threadCounts.get(p.id) ?? 0;
    const mood = agentMood(p.id, sessions, streaming);
    const role = roleLine(p, org.roles[p.id]?.does, signatureOf(p.model)?.family);
    const fallback = org.roles[p.id]?.does || p.title || p.preview || `${count} ${count === 1 ? "session" : "sessions"}`;
    // One pattern on every row: model · department. What the agent does stays in the row's tooltip.
    const line = `${p.model ? prettyModel(p.model) : "No model"} · ${departmentOf(p.section)}`;
    return [p.id, { mood, line, about: role || fallback }];
  })), [profiles, sessions, threadCounts, org.roles, streaming]);

  const toggle = (name: string) => setCollapsed((list) => {
    const next = list.includes(name) ? list.filter((n) => n !== name) : [...list, name];
    try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next)); } catch { /* this view only */ }
    return next;
  });
  const drop = (department: string) => (event: DragEvent) => {
    event.preventDefault();
    setDropOn(null);
    const id = event.dataTransfer.getData(DRAG);
    const agent = profiles.find((p) => p.id === id);
    if (agent && departmentOf(agent.section) !== department) onMove(id, department);
  };
  const row = (agent: Profile, role: string | null) => {
    const meta = rowMeta.get(agent.id);
    const mood: LiveMood = meta?.mood ?? "idle";
    return (
      <div key={agent.id} className={`agent-row${picked === agent.id ? " on" : ""}`} draggable
        onDragStart={(e) => { e.dataTransfer.setData(DRAG, agent.id); e.dataTransfer.effectAllowed = "move"; }}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setPlus(false); setMenu({ agent, x: e.clientX, y: e.clientY }); }}>
        <button className="agent-main" title={meta?.about} onClick={() => onPick(agent.id)} onDoubleClick={() => setRenaming(agent.id)}>
          <AgentCrest profile={agent} size={36} mood={mood} />
          <span className="agent-text">
            {renaming === agent.id ? (
              <input autoFocus className="agent-rename" defaultValue={agent.name} onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => { if (e.key === "Escape") setRenaming(null); if (e.key === "Enter") e.currentTarget.blur(); }}
                onBlur={(e) => { const name = e.currentTarget.value.trim(); setRenaming(null); if (name && name !== agent.name) onAct(() => updateAgent(agent.id, { name })); }} />
            ) : (
              <strong>{displayName(agent.name)}{role && <em className="agent-tag">{role}</em>}</strong>
            )}
            <small>{mood === "needs-you" ? "Needs you" : mood !== "idle" ? "Working" : meta?.line ?? agent.title}</small>
          </span>
          {mood !== "idle" && <i className={`agent-state ${mood}`} aria-label={mood === "needs-you" ? "Needs you" : "Working"} />}
        </button>
        <span className="agent-hover">
          <button title={`New session with ${agent.name}`} aria-label={`New session with ${agent.name}`} onClick={() => onNewSession(agent)}>+</button>
          <button title="More" aria-label={`More for ${agent.name}`} onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setPlus(false); setMenu({ agent, x: r.right - 8, y: r.bottom + 4 }); }}><Icon.MoreHorizontal size={14} aria-hidden /></button>
        </span>
      </div>
    );
  };

  return (
    <>
      <aside className="roster" onClick={() => setMenu(null)}>
        <div className="roster-top">
          <input className="roster-search" placeholder="Search agents" aria-label="Search agents" value={query} onChange={(e) => setQuery(e.target.value)} />
          <span className="sr-only" role="status" aria-live="polite">{needle ? `${matchCount} ${matchCount === 1 ? "agent" : "agents"} found` : ""}</span>
          <button className="roster-plus" aria-label="New" title="New agent, department or template" onClick={(e) => { e.stopPropagation(); setMenu(null); setPlus((v) => !v); }}>+</button>
          {plus && (
            <div className="menu plus-menu" onClick={(e) => e.stopPropagation()}>
              <button onClick={() => { setPlus(false); onSheet({ kind: "new" }); }}>New agent</button>
              <button onClick={() => { setPlus(false); onSheet({ kind: "templates" }); }}>Templates</button>
              <button onClick={() => { setPlus(false); onSheet({ kind: "department" }); }}>Add department</button>
            </div>
          )}
        </div>
        <MemoQuickDock profiles={profiles} sessions={sessions} current={picked} streaming={streaming} onPick={pick} visual={false} />
        <MemoInboxLoader />
        <button className={`inbox-row team-row${home ? " on" : ""}`} onClick={onHome} title="Your team (Esc)">
          <span className="inbox-icon" aria-hidden><Icon.Users size={15} aria-hidden /></span><span>Your team</span>
        </button>
        <button className={`inbox-row${inbox ? " on" : ""}`} onClick={onInbox}>
          <span className="inbox-icon" aria-hidden><Icon.Inbox size={15} aria-hidden /></span><span>Inbox</span>
          {waiting > 0 && <span className="inbox-count" aria-label={`${waiting} need you`}>{waiting}</span>}
        </button>
        {chiefProfile && matchesAgent(chiefProfile, needle) && (
          <button className={`chief-hero${picked === chiefProfile.id ? " on" : ""}`} onClick={() => onPick(chiefProfile.id)}
            onContextMenu={(e) => { e.preventDefault(); setMenu({ agent: chiefProfile, x: e.clientX, y: e.clientY }); }}>
            <AgentCrest profile={chiefProfile} size={36} mood={agentMood(chiefProfile.id, sessions, streaming)} />
            <span className="chief-meta">
              <strong>{displayName(chiefProfile.name)}</strong>
              <small>{chiefProfile.model ? `${prettyModel(chiefProfile.model)} · ` : ""}Chief of Staff</small>
            </span>
          </button>
        )}
        {error && <p className="error roster-error">{error}</p>}
        {departments.map((dept) => (
          <div key={dept.name} className={`dept lane${dropOn === dept.name ? " drop" : ""}`} style={{ "--lane": laneColor(dept.name) } as CSSProperties}
            onDragOver={(e) => { if (e.dataTransfer.types.includes(DRAG)) { e.preventDefault(); setDropOn(dept.name); } }}
            onDragLeave={() => setDropOn((d) => (d === dept.name ? null : d))} onDrop={drop(dept.name)}>
            <div className="dept-head">
              <button className="dept-name" aria-expanded={!collapsed.includes(dept.name)} onClick={() => toggle(dept.name)} style={{ "--lane": laneColor(dept.name) } as CSSProperties}>
                <span className={`dept-caret${collapsed.includes(dept.name) ? " shut" : ""}`} aria-hidden />
                {(() => { const head = profiles.find((p) => p.id === dept.head); return head ? <AgentCrest profile={head} size={20} model={false} /> : null; })()}
                {dept.name}
                <span className="dept-count">{dept.members.length}</span>
              </button>
              <span className="dept-actions">
                <button title={`New agent in ${dept.name}`} aria-label={`New agent in ${dept.name}`} onClick={() => onSheet({ kind: "new", department: dept.name })}>+</button>
                {dept.name !== "General" && (
                  <>
                    <button title={`Rename ${dept.name}`} aria-label={`Rename ${dept.name}`} onClick={() => onSheet({ kind: "rename-dept", name: dept.name })}><Icon.Pencil size={12} aria-hidden /></button>
                    <button className="danger" title={`Delete department ${dept.name}`} aria-label={`Delete department ${dept.name}`} onClick={() => onSheet({ kind: "delete-dept", name: dept.name, count: dept.members.length })}><Icon.Trash2 size={12} aria-hidden /></button>
                  </>
                )}
              </span>
            </div>
            {!collapsed.includes(dept.name) && dept.members.map((agent) => row(agent, agent.id === dept.head ? "Head" : null))}
          </div>
        ))}
        {!departments.length && needle && <p className="quiet roster-empty">No agent matches “{query}”.</p>}
        {!needle && <MemoRoomsSection rooms={rooms} looks={looks} current={room} onPick={onRoom} onNew={newRoom} onDelete={requestDeleteRoom} />}
      </aside>

      {menu && (
        <FloatingMenu x={menu.x} y={menu.y}>
          <button onClick={() => { setMenu(null); onNewSession(menu.agent); }}>New session</button>
          <button onClick={() => { setMenu(null); onPick(menu.agent.id); }}>Open agent</button>
          <button onClick={() => { setMenu(null); setRenaming(menu.agent.id); }}>Rename</button>
          <button onClick={() => { const a = menu.agent; setMenu(null); onSheet({ kind: "compare", agent: a.id }); }}>Compare with…</button>
          <hr />
          <SubMenu label="Move to department">
            {allDepartments.filter((d) => d !== departmentOf(menu.agent.section)).map((d) => (
              <button key={d} onClick={() => { const a = menu.agent; setMenu(null); onMove(a.id, d); }}>{d}</button>
            ))}
            <button onClick={() => { setMenu(null); onSheet({ kind: "department" }); }}>New department…</button>
          </SubMenu>
          {menu.agent.id !== chief && (() => {
            const dept = departmentOf(menu.agent.section);
            const isHead = org.heads[dept] === menu.agent.id;
            return <button onClick={() => { setMenu(null); void onSave({ heads: { [dept]: isHead ? null : menu.agent.id } }); }}>{isHead ? `Stop heading ${dept}` : `Make head of ${dept}`}</button>;
          })()}
          {menu.agent.id !== chief && <button onClick={() => { setMenu(null); void onSave({ chief: menu.agent.id }); }}>Make Chief of Staff</button>}
          <hr />
          <button onClick={() => { const a = menu.agent; setMenu(null); if (picked === a.id) onPick(null); onAct(() => archiveAgent(a.id)); }}>Archive</button>
          <button className="danger" onClick={() => { const a = menu.agent; setMenu(null); onSheet({ kind: "delete", agent: a }); }}>Delete…</button>
        </FloatingMenu>
      )}
    </>
  );
}

function FloatingMenu({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setAt({ left: Math.max(8, Math.min(x, window.innerWidth - width - 8)), top: Math.max(8, y + height > window.innerHeight - 8 ? y - height : y) });
  }, [x, y]);
  return <div ref={ref} className="menu agent-menu" role="menu" style={at} onClick={(e) => e.stopPropagation()}>{children}</div>;
}

function SubMenu({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} className="submenu" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{label} <span aria-hidden>›</span></button>
      {open && <div className="menu submenu-list" role="menu">{children}</div>}
    </div>
  );
}
