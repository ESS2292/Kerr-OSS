// The Agents tab, built on what works in MausBot's own agent screens: a roster grouped by department with each agent's
// mascot, its latest line and its state; hover actions and a right-click menu; a "+" menu for new agents, departments
// and ready-made templates; and an agent panel with a hero, quick settings rows and its sessions. Kerr adds the chain of
// command on top: Chief of Staff, heads, role cards, delegated approvals and the hops feed.
import { HandoffPanel } from "./HandoffPanel";
import { MemoryRulesPanel } from "./MemoryRulesPanel";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { createSession, send, useKerr, type Profile, type Session } from "./client";
import { loadChain, type ChainEntry } from "./chain";
import { loadOrg, loadSettings, patchOrg, type Billing, type OrgPatch } from "./org-client";
import { chiefId, departmentOf, emptyOrg, isManager, type ApprovalLevel, type OrgAgent, type OrgState } from "./org-view";
import { managersOf } from "./approvals";
import type { AgentMood } from "./AgentOrb";
import { agentMood, streamingKey } from "./liveliness";
import { Hint } from "./UxPanels";
import { archiveAgent, createAgent, deleteAgent, deleteDepartment, deleteRoom, moveToDepartment, renameDepartment, setDefaultModel, skillCount, updateAgent } from "./agents-api";
import { ModelSelect } from "./ModelSelect";
import type { SettingsSection } from "./AgentSettings";
const ModelPicker = lazy(() => import("@/components/ModelPicker").then((m) => ({ default: m.ModelPicker })));
const TemplatesSheet = lazy(() => import("./Templates").then((m) => ({ default: m.TemplatesSheet })));
const AgentSettings = lazy(() => import("./AgentSettings").then((m) => ({ default: m.AgentSettings })));
import { AgentChat } from "./AgentChat";
import { nextNavigationGeneration, type ThreadSelectionTarget } from "@/lib/composer-binding";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { InboxStage, NewRoomSheet, RoomStage, useRooms, useStoreOpened } from "./AgentRooms";
import { Empty } from "./EmptyState";
import { prettyModel } from "./AgentsDeck";
import { AgentBanner, AgentCrest, AgentStats, ChatRail, CompareSheet, SkillCloud, Switch } from "./AgentsDeck";
import { countThreads, displayName, floorOf, roleLine } from "./agents-view";
import { signatureOf } from "./model-signature";
import { AskBox } from "./AskBox";
import type { Route } from "./ux";
import { useDialog } from "./use-dialog";
import { AgentsRoster, type RosterSheet } from "./AgentsRoster";
import { MenuSelect } from "./MenuSelect";
import { DepartmentWorkbench } from "./DepartmentWorkbench";
import { AgentGallery, ChiefBanner } from "./AgentGallery";
import { AgentProfile } from "./AgentProfile";
import { agentColor, defaultGroupBy, groupAgents, type GroupBy } from "./agent-groups";
import type { OrgMode } from "./OrgScene";
const OrbCanvas = lazy(() => import("./OrbCanvas"));
const OrgScene = lazy(() => import("./OrgScene"));

const LEVELS: { id: ApprovalLevel; label: string; hint: string }[] = [
  { id: "off", label: "Off", hint: "Every approval comes to you" },
  { id: "routine", label: "Routine", hint: "Reading and editing files, tests, builds, git status and commits" },
  { id: "most", label: "Most", hint: "Also installs, new branches, pushing feature branches, PRs, downloads" },
  { id: "everything", label: "Everything", hint: "Also pushing to main, publishing, deleting, deploying, and anything Kerr cannot classify. Never spending." },
];

/** The threads streaming a reply now, refreshed by AgentsTab whenever that set changes (not on every token). */
let streamingNow: ReadonlySet<string> = new Set();
function moodOf(id: string, sessions: Session[]): AgentMood {
  return agentMood(id, sessions, streamingNow);
}

type Sheet = null | RosterSheet;

export function AgentsTab({ profiles, sessions, visible = true, onOpen, focus = null, onPromote, onAsk, lastCode, workbenchRequest = 0 }: {
  profiles: Profile[]; sessions: Session[]; visible?: boolean; onOpen: (threadId: string) => void;
  /** "Ask the team": the same routing as the Brain's ask box. */
  onAsk?: (text: string, route: Route) => Promise<void>;
  lastCode?: { cwd: string | null; profileId: string | null };
  workbenchRequest?: number;
  /** A session to show here: agent chats open in Agents, never in Code (Emilio, 2026-12-01). */
  focus?: { threadId: string; at?: number; generation?: number; agentId?: string | null; project?: string | null; jobId?: string | null } | null;
  /** Promote a chat into Code: it becomes a Code session, and its folder a project. */
  onPromote?: (threadId: string, cwd: string | null) => void;
}) {
  const tabRef = useRef<HTMLElement>(null);
  const [org, setOrg] = useState<OrgState>(emptyOrg());
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [department, setDepartment] = useState<string | null>(null);
  const [billing, setBilling] = useState<Billing>("subscriptions-only");
  const [sheet, setSheet] = useState<Sheet>(null);
  const [chatThread, setChatThread] = useState<string | null>(null);
  const [chatTarget, setChatTarget] = useState<ThreadSelectionTarget | null>(null);
  const [chatThreadSeq, setChatThreadSeq] = useState(0);
  const lastHandledFocus = useRef<number | null>(null);
  // Orbs ripple while a reply streams: re-read the set of streaming threads only when it changes.
  const streaming = useKerr((s) => streamingKey(s.live));
  streamingNow = useMemo(() => new Set(streaming ? streaming.split("\n") : []), [streaming]);
  const focusKey = focus ? (focus.generation ?? focus.at ?? null) : null;
  const pendingFocus = focus && focusKey !== null && lastHandledFocus.current !== focusKey ? focus : null;
  const pendingSession = pendingFocus ? sessions.find((x) => x.threadId === pendingFocus.threadId) ?? null : null;
  const pendingAgentId = pendingSession?.profileId ?? pendingFocus?.agentId ?? null;
  useEffect(() => {
    if (!focus || focusKey === null || lastHandledFocus.current === focusKey) return;
    const target = sessions.find((x) => x.threadId === focus.threadId);
    const resolvedAgent = target?.profileId ?? focus.agentId ?? null;
    if (!resolvedAgent) return;
    lastHandledFocus.current = focusKey;
    const gen = focus.generation ?? nextNavigationGeneration();
    setPicked(resolvedAgent);
    setChatThread(focus.threadId);
    setChatTarget({
      generation: gen,
      agentId: resolvedAgent,
      threadId: focus.threadId,
      project: target?.cwd ?? focus.project ?? null,
      jobId: focus.jobId ?? null,
      at: focus.at,
    });
    setChatThreadSeq((n) => n + 1);
    setDepartment(null);
    setAgentView("chat");
    setInbox(false);
    setRoom(null);
    setSettings(false);
  }, [focus, focusKey, sessions]);
  const [details, setDetails] = useState(true);
  const [inbox, setInbox] = useState(false);
  const [room, setRoom] = useState<string | null>(null);
  const [newRoom, setNewRoom] = useState(false);
  const [settings, setSettings] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("overview");
  // MausBot's chat opens agent settings through the store (header menu, cards); show them as Kerr's settings pages.
  const storeSettings = useStoreSelector((st) => (st.settingsOpen ? st.botSettingsSection ?? "overview" : null));
  const storeDispatch = useStoreDispatch();
  useEffect(() => {
    if (!storeSettings) return;
    storeDispatch({ type: "toggleSettings", open: false });
    if (picked) { setSettingsSection(storeSettings as SettingsSection); setSettings(true); }
  }, [storeSettings]); // eslint-disable-line react-hooks/exhaustive-deps -- react to the store opening settings
  const [agentView, setAgentView] = useState<"chat" | "profile">("chat");
  const pick = (id: string | null, view: "chat" | "profile" = "chat") => { setPicked(id); setChatThread(null); setChatTarget(null); setInbox(false); setRoom(null); setSettings(false); setAgentView(view); };
  const showProfile = (id: string) => { pick(id, "profile"); setDetails(false); };
  const goHome = () => { pick(null); setDepartment(null); };
  const atHome = !picked && !inbox && !room && !department;
  const openRoom = (id: string) => { setPicked(null); setInbox(false); setRoom(id); };
  const rooms = useRooms();
  // A click inside MausBot's screens (an inbox line, a room just made) opens a chat in the store; follow it here.
  const opened = useStoreOpened();
  const lastOpened = useRef(opened.key);
  /** Set while New room is open and until the room it makes is shown (its dialog closes before the store opens it). */
  const awaitingRoom = useRef(false);
  useEffect(() => {
    if (opened.key === lastOpened.current) return;
    lastOpened.current = opened.key;
    if (!inbox && !awaitingRoom.current) return;
    if (rooms.some((r) => r.id === opened.id)) { awaitingRoom.current = false; openRoom(opened.id); }
    else if (profiles.some((p) => p.id === opened.id)) pick(opened.id);
  }, [opened.key]); // eslint-disable-line react-hooks/exhaustive-deps -- only when the store opens something else
  const waiting = sessions.filter((s) => s.state === "needs-you").length;
  const looks = useMemo(() => Object.fromEntries(profiles.map((p) => [p.id, { color: p.look.color, name: p.name }])), [profiles]);
  useEffect(() => { loadSettings().then((s) => setBilling(s.billing), () => undefined); }, []);
  useEffect(() => { loadOrg().then(setOrg, (e: Error) => setError(e.message)); }, []);
  useDialog(() => setSheet(null), sheet?.kind === "delete" || sheet?.kind === "delete-room" || sheet?.kind === "delete-dept");

  const threadCounts = useMemo(() => countThreads(profiles, sessions), [profiles, sessions]);
  const agents: OrgAgent[] = useMemo(() => profiles.map((p) => ({
    id: p.id, name: p.name, section: p.section, chiefOfStaff: p.chief, threads: threadCounts.get(p.id) ?? 0,
  })), [profiles, threadCounts]);
  const chief = chiefId(agents, org);
  const order = useMemo(() => {
    const team = profiles.filter((p) => p.id !== chief);
    const head = profiles.find((p) => p.id === chief);
    return [...(head ? [head] : []), ...groupAgents(team, "department", departmentOf).flatMap((g) => g.members)].map((p) => p.id);
  }, [profiles, chief]);
  const stepAgent = (delta: number) => {
    if (!order.length) return;
    const at = picked ? order.indexOf(picked) : -1;
    pick(order[(at + delta + order.length) % order.length]!, agentViewRef.current);
  };
  const agentViewRef = useRef(agentView);
  agentViewRef.current = agentView;
  const keys = useRef({ goHome, stepAgent, atHome });
  keys.current = { goHome, stepAgent, atHome };
  useEffect(() => {
    if (!visible) return;
    const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('[role="dialog"], [aria-modal="true"]')) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); keys.current.stepAgent(e.key === "ArrowDown" ? 1 : -1); return; }
      const field = e.target as HTMLInputElement | HTMLTextAreaElement | HTMLElement;
      const emptyField = typing(field) && !("value" in field && field.value) && !(field as HTMLElement).textContent?.trim();
      if (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.metaKey && !keys.current.atHome && (!typing(field) || emptyField)) { e.preventDefault(); keys.current.goHome(); }
    };
    const onHome = () => keys.current.goHome();
    window.addEventListener("keydown", onKey);
    window.addEventListener("kerr:agents-home", onHome);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("kerr:agents-home", onHome); };
  }, [visible]);
  const save = async (patch: OrgPatch) => {
    setError(null);
    try { setOrg(await patchOrg(patch)); window.dispatchEvent(new Event("kerr:org-changed")); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const act = (work: () => Promise<unknown>) => { setError(null); void work().catch((e: Error) => setError(e.message)); };

  const allDepartments = useMemo(() => [...new Set(profiles.map((p) => departmentOf(p.section)))].sort(), [profiles]);
  const lastWorkbench = useRef(0);
  useEffect(() => {
    if (!visible || workbenchRequest === 0 || workbenchRequest === lastWorkbench.current) return;
    lastWorkbench.current = workbenchRequest;
    const departments = floorOf(profiles, org.heads, chief, departmentOf).departments;
    setDepartment(previous => previous ?? departments[0]?.name ?? "General");
    setPicked(null);
    setChatThread(null);
    setInbox(false);
    setRoom(null);
    setSettings(false);
  }, [visible, workbenchRequest, profiles, org.heads, chief]);
  const chiefProfile = profiles.find((p) => p.id === chief) ?? null;
  const effectivePicked = pendingAgentId ?? picked;
  const effectiveChatThread = pendingFocus ? pendingFocus.threadId : chatThread;
  const effectiveTarget: ThreadSelectionTarget | null = pendingFocus && pendingAgentId
    ? {
        generation: pendingFocus.generation ?? chatThreadSeq + 1,
        agentId: pendingAgentId,
        threadId: pendingFocus.threadId,
        project: pendingSession?.cwd ?? pendingFocus.project ?? null,
        jobId: pendingFocus.jobId ?? null,
        at: pendingFocus.at,
      }
    : chatTarget;
  const current = profiles.find((p) => p.id === effectivePicked) ?? null;
  const missingFocusTarget = Boolean(pendingFocus && !pendingAgentId);
  const selectAgentThread = (agentId: string, thread: string | null) => {
    setChatThread(thread);
    setChatThreadSeq((n) => n + 1);
    if (thread) {
      const sess = sessions.find((x) => x.threadId === thread);
      setChatTarget({ generation: nextNavigationGeneration(), agentId, threadId: thread, project: sess?.cwd ?? null, jobId: null, at: Date.now() });
    } else {
      setChatTarget(null);
    }
  };
  // A new session opens right here in the agent's conversation pane.
  const newSession = (agent: Profile) => act(async () => { const thread = await createSession(agent.id, "New session"); setPicked(agent.id); selectAgentThread(agent.id, thread); });

  return (
    <section className="agents2" ref={tabRef}>
      <Suspense fallback={null}><OrbCanvas root={tabRef} active={visible} /></Suspense>
      <AgentsRoster
        profiles={profiles} sessions={sessions} org={org} chief={chief} chiefProfile={chiefProfile}
        waiting={waiting} error={error} streaming={streamingNow} picked={picked} inbox={inbox} room={room}
        rooms={rooms} looks={looks}
        onPick={(id) => pick(id)} onHome={goHome} home={atHome} onInbox={() => { setPicked(null); setRoom(null); setInbox(true); }}
        onRoom={openRoom} onNewRoom={() => { awaitingRoom.current = true; setNewRoom(true); }}
        onSheet={(next) => setSheet(next)} onNewSession={newSession}
        onMove={(id, dept) => act(() => moveToDepartment([id], dept === "General" ? "" : dept))}
        onSave={save} onAct={act}
      />

      <div className={`agent-stage${current || inbox || room || missingFocusTarget ? " with-chat" : ""}`}>
        {missingFocusTarget ? (
          <div className="agent-chat loading" role="alert" data-missing-thread={pendingFocus?.threadId}>
            <p>The requested conversation could not be found.</p>
            <button type="button" className="ghost small" onClick={() => { if (focusKey !== null) lastHandledFocus.current = focusKey; goHome(); }}>Back to team</button>
          </div>
        ) : inbox ? <InboxStage /> : room ? <RoomStage roomId={room} onBack={goHome} onDelete={(r) => setSheet({ kind: "delete-room", room: r })} /> : current ? (
          <div className="agent-work">
            <AgentWorkBar key={current.id} agent={current} sessions={sessions} org={org} agents={agents} details={details} settings={settings} onHome={goHome}
              view={agentView} onView={(v) => { setSettings(false); setAgentView(v); if (v === "profile") setDetails(false); }}
              onRename={(name) => act(() => updateAgent(current.id, { name }))} onNewSession={() => newSession(current)}
              onOpenCode={onPromote ? () => { const thread = chatThread ?? current.mainThread; if (thread) onPromote(thread, sessions.find((x) => x.threadId === thread)?.cwd ?? null); } : undefined}
              // Settings and the Inspector show the same facts; one at a time keeps the page from splitting into three.
              onSettings={() => { if (settings) { setSettings(false); setSettingsSection("overview"); } else { setSettings(true); setDetails(false); } }}
              onToggleDetails={() => { if (!details) { setSettings(false); setSettingsSection("overview"); } setDetails((open) => !open); }} />
            <div className="agent-work-body">
              {settings ? (
                <Suspense fallback={<div className="tab-loading" aria-busy="true" />}>
                  <AgentSettings
                    key={settingsSection}
                    agentId={current.id}
                    initial={settingsSection}
                    onClose={() => { setSettings(false); setSettingsSection("overview"); }}
                    onArchive={() => { const a = current; setSettings(false); pick(null); act(() => archiveAgent(a.id)); }}
                    onDelete={() => setSheet({ kind: "delete", agent: current })}
                  />
                </Suspense>
              ) : agentView === "profile" ? (
                <AgentProfile
                  agent={current}
                  profiles={profiles}
                  sessions={sessions}
                  mood={moodOf(current.id, sessions)}
                  subtitle={chief === current.id ? "Chief of Staff" : org.heads[departmentOf(current.section)] === current.id ? `Head of ${departmentOf(current.section)}` : departmentOf(current.section)}
                  chain={[...managersOf(current.id, org, agents)].reverse()}
                  onChat={(thread) => { selectAgentThread(current.id, thread ?? null); setAgentView("chat"); }}
                  onTask={() => { setAgentView("chat"); newSession(current); }}
                  onSettings={() => { setSettings(true); setDetails(false); }}
                  onPick={showProfile}
                  onArchive={() => { const a = current; pick(null); act(() => archiveAgent(a.id)); }}
                  onDelete={() => setSheet({ kind: "delete", agent: current })}
                />
              ) : <div className="chat-with-rail"><AgentChat agentId={current.id} threadId={effectiveChatThread} target={effectiveTarget} threadRequestKey={effectiveTarget?.generation ?? chatThreadSeq} /><ChatRail threadId={effectiveChatThread ?? current.mainThread ?? null} /></div>}
              {details && (
                <AgentPanel key={current.id} billing={billing} agent={current} profiles={profiles} sessions={sessions} org={org} agents={agents} visible={visible} save={save} onOpen={onOpen}
                  onChat={(thread) => { setSettings(false); selectAgentThread(current.id, thread); }} onNewSession={() => newSession(current)}
                  onClose={() => setDetails(false)} onPick={pick}
                  onMove={(dept) => act(() => moveToDepartment([current.id], dept === "General" ? "" : dept))} departments={allDepartments} act={act} chatThread={effectiveChatThread} />
              )}
            </div>
          </div>
        ) : (
          <TeamHome profiles={profiles} sessions={sessions} org={org} chief={chief} visible={visible} onOpen={onOpen} onPick={showProfile} onTemplates={() => setSheet({ kind: "templates" })}
            onCompare={() => setSheet({ kind: "compare" })} onNew={(department) => setSheet({ kind: "new", department })} onAsk={onAsk} lastCode={lastCode}
            department={department} onDepartment={setDepartment} />
        )}
      </div>

      {newRoom && <NewRoomSheet onClose={() => setNewRoom(false)} />}
      {sheet?.kind === "compare" && <CompareSheet profiles={profiles} sessions={sessions} initial={sheet.agent ?? picked} onClose={() => setSheet(null)} />}
      {sheet?.kind === "new" && <NewAgentSheet departments={allDepartments} department={sheet.department} onClose={() => setSheet(null)} onCreated={(id) => { setSheet(null); pick(id); }} />}
      {sheet?.kind === "templates" && <Suspense fallback={null}><TemplatesSheet departments={allDepartments} onClose={() => setSheet(null)} onCreated={(id) => { setSheet(null); pick(id); }} /></Suspense>}
      {sheet?.kind === "department" && (
        <NameSheet title="Add department" label="Department name" hint="Drag agents onto it, or move them from their menu." action="Add department" agents={profiles} onClose={() => setSheet(null)}
          onSubmit={async (name, ids) => { await moveToDepartment(ids, name); setSheet(null); }} />
      )}
      {sheet?.kind === "rename-dept" && (
        <NameSheet title={`Rename ${sheet.name}`} label="New name" initial={sheet.name} action="Rename" onClose={() => setSheet(null)}
          onSubmit={async (name) => {
            await renameDepartment(sheet.name, name);
            const head = org.heads[sheet.name];
            if (head) await save({ heads: { [sheet.name]: null, [name]: head } });
            setSheet(null);
          }} />
      )}
      {sheet?.kind === "delete" && (
        <div className="scrim" onMouseDown={() => setSheet(null)}>
          <div className="palette sheet" role="alertdialog" aria-modal="true" aria-label={`Delete ${sheet.agent.name}`} onMouseDown={(e) => e.stopPropagation()}>
            <h2>Delete {sheet.agent.name}?</h2>
            <p className="quiet">This removes the agent and all of its sessions for good. Archive keeps it and lets you bring it back.</p>
            <div className="sheet-actions">
              <button onClick={() => setSheet(null)}>Cancel</button>
              <button onClick={() => { const a = sheet.agent; setSheet(null); if (picked === a.id) { setSettings(false); pick(null); } act(() => archiveAgent(a.id)); }}>Archive instead</button>
              <button className="primary danger-fill" onClick={() => { const a = sheet.agent; setSheet(null); if (picked === a.id) { setSettings(false); pick(null); } act(() => deleteAgent(a.id)); }}>Delete</button>
            </div>
          </div>
        </div>
      )}
      {sheet?.kind === "delete-room" && (
        <div className="scrim" onMouseDown={() => setSheet(null)}>
          <div className="palette sheet" role="alertdialog" aria-modal="true" aria-label={`Delete room ${sheet.room.name}`} onMouseDown={(e) => e.stopPropagation()}>
            <h2>Delete room "{sheet.room.name}"?</h2>
            <p className="quiet">This permanently removes the room and its conversation history. Agents inside the room are kept.</p>
            <div className="sheet-actions">
              <button type="button" onClick={() => setSheet(null)}>Cancel</button>
              <button
                type="button"
                className="primary danger-fill"
                onClick={() => {
                  const target = sheet.room;
                  setSheet(null);
                  if (room === target.id) setRoom(null);
                  act(() => deleteRoom(target.id));
                }}
              >
                Delete room
              </button>
            </div>
          </div>
        </div>
      )}
      {sheet?.kind === "delete-dept" && (
        <div className="scrim" onMouseDown={() => setSheet(null)}>
          <div className="palette sheet" role="alertdialog" aria-modal="true" aria-label={`Delete department ${sheet.name}`} onMouseDown={(e) => e.stopPropagation()}>
            <h2>Delete department "{sheet.name}"?</h2>
            <p className="quiet">
              {sheet.count > 0
                ? `Moves its ${sheet.count} ${sheet.count === 1 ? "agent" : "agents"} back to General and deletes the department group. No agents are deleted.`
                : "Deletes this empty department group."}
            </p>
            <div className="sheet-actions">
              <button type="button" onClick={() => setSheet(null)}>Cancel</button>
              <button
                type="button"
                className="primary danger-fill"
                onClick={() => {
                  const name = sheet.name;
                  setSheet(null);
                  if (department === name) setDepartment(null);
                  act(async () => {
                    if (org.heads[name]) await save({ heads: { [name]: null } });
                    await deleteDepartment(name);
                  });
                }}
              >
                Delete department
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function NewAgentSheet({ departments, department, onClose, onCreated }: { departments: string[]; department?: string; onClose: () => void; onCreated: (id: string) => void }) {
  useDialog(onClose);
  const [name, setName] = useState("");
  const [dept, setDept] = useState(department ?? "General");
  const [title, setTitle] = useState("");
  const [does, setDoes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="scrim" onMouseDown={onClose}>
        <form className="palette sheet new-agent" role="dialog" aria-modal="true" aria-label="New agent" onMouseDown={(e) => e.stopPropagation()} onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try { onCreated(await createAgent({ name, section: dept === "General" ? "" : dept, title, description: does, soul: does })); }
        catch (failure) { setError((failure as Error).message); setBusy(false); }
      }}>
        <h2>New agent</h2>
        <label>Name<input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Atlas" /></label>
        <label>Department
          <MenuSelect label="Department" value={dept} onChange={setDept} options={[...new Set([...departments, dept])].map((d) => ({ value: d, label: d }))} />
        </label>
        <label>Title <small>optional</small><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Backend engineer, Researcher, Copywriter" /></label>
        <label>What it does <small>optional; becomes its standing instructions</small><textarea rows={3} value={does} onChange={(e) => setDoes(e.target.value)} placeholder="Owns the API and database; reviews schema changes" /></label>
        {error && <p className="error">{error}</p>}
        <div className="sheet-actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy || !name.trim()}>{busy ? "Creating" : "Create agent"}</button>
        </div>
      </form>
    </div>
  );
}

function NameSheet({ title, label, hint, action, initial = "", agents, onClose, onSubmit }: {
  title: string; label: string; hint?: string; action: string; initial?: string; agents?: Profile[]; onClose: () => void; onSubmit: (name: string, ids: string[]) => Promise<void>;
}) {
  useDialog(onClose);
  const [name, setName] = useState(initial);
  const [ids, setIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="scrim" onMouseDown={onClose}>
      <form className="palette sheet" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()} onSubmit={(e) => {
        e.preventDefault();
        void onSubmit(name.trim(), ids).catch((failure: Error) => setError(failure.message));
      }}>
        <h2>{title}</h2>
        <label>{label}<input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={60} /></label>
        {agents && (
          <fieldset className="pick-agents">
            <legend className="quiet">Move agents into it <small>at least one; departments exist while they have members</small></legend>
            {agents.map((a) => (
              <label key={a.id} className="check"><input type="checkbox" checked={ids.includes(a.id)} onChange={(e) => setIds((v) => (e.target.checked ? [...v, a.id] : v.filter((x) => x !== a.id)))} />
                <AgentCrest profile={a} size={22} model={false} /> {displayName(a.name)} <span className="quiet">{departmentOf(a.section)}</span></label>
            ))}
          </fieldset>
        )}
        {hint && <p className="quiet">{hint}</p>}
        {error && <p className="error">{error}</p>}
        <div className="sheet-actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!name.trim() || name.trim() === initial || (agents ? !ids.length : false)}>{action}</button>
        </div>
      </form>
    </div>
  );
}

function AgentWorkBar({ agent, sessions, org, agents, details, settings, onHome, view, onView, onRename, onNewSession, onOpenCode, onSettings, onToggleDetails }: {
  onHome: () => void; view: "chat" | "profile"; onView: (view: "chat" | "profile") => void;
  agent: Profile; sessions: Session[]; org: OrgState; agents: OrgAgent[]; details: boolean; settings: boolean;
  onRename: (name: string) => void; onNewSession: () => void; onOpenCode?: () => void; onSettings: () => void; onToggleDetails: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const dept = departmentOf(agent.section);
  const isChief = chiefId(agents, org) === agent.id;
  const isHead = org.heads[dept] === agent.id;
  const subtitle = isChief ? "Chief of Staff" : isHead ? `Head of ${dept}` : roleLine(agent, org.roles[agent.id]?.does, signatureOf(agent.model)?.family);
  // With a conversation open, this bar shares one row with the chat's own controls. It keeps clear of them by measuring
  // where they start, and lines up with their middle.
  const barRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const bar = barRef.current;
    const work = bar?.parentElement;
    if (!bar || !work) return;
    let frame = 0;
    let watched: Element | null = null;
    const resize = new ResizeObserver(() => schedule());
    const place = () => {
      frame = 0;
      const controls = work.querySelector(".chat-with-rail [data-chathead-controls]");
      if (controls !== watched) { resize.disconnect(); resize.observe(work); if (controls) resize.observe(controls); watched = controls; }
      if (!controls) { bar.style.removeProperty("--chathead-reserve"); bar.style.removeProperty("--chathead-mid"); return; }
      const c = controls.getBoundingClientRect(), w = work.getBoundingClientRect();
      if (!c.width) return;
      bar.style.setProperty("--chathead-reserve", `${Math.max(8, Math.round(w.right - c.left + 12))}px`);
      bar.style.setProperty("--chathead-mid", `${Math.round(c.top + c.height / 2 - w.top)}px`);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(place); };
    const mutations = new MutationObserver(schedule);
    mutations.observe(work, { childList: true, subtree: true });
    resize.observe(work);
    schedule();
    return () => { cancelAnimationFrame(frame); mutations.disconnect(); resize.disconnect(); };
  }, []);
  return (
    <header className="agent-workbar" ref={barRef}>
      <div className="lhs">
        <button type="button" className="workbar-back" onClick={onHome} title="Back to your team (Esc)" aria-label="Back to your team">‹ Team</button>
        <AgentCrest profile={agent} size={28} mood={moodOf(agent.id, sessions)} />
        {editing ? (
          <input autoFocus className="workbar-rename" defaultValue={agent.name} aria-label={`Rename ${agent.name}`}
            onKeyDown={(e) => { if (e.key === "Escape") setEditing(false); if (e.key === "Enter") e.currentTarget.blur(); }}
            onBlur={(e) => { const next = e.currentTarget.value.trim(); setEditing(false); if (next && next !== agent.name) onRename(next); }} />
        ) : <button type="button" className="workbar-name" title="Click to rename" onClick={() => setEditing(true)}>{displayName(agent.name)}</button>}
        <span className="workbar-badge" title={subtitle}>{agent.model ? `${prettyModel(agent.model)} · ` : ""}{isChief ? "Chief of Staff" : isHead ? `Head of ${dept}` : dept}</span>
      </div>
      <div className="rhs">
        <div className="segmented view-switch" role="tablist" aria-label="Agent view">
          <button type="button" role="tab" aria-selected={view === "chat" && !settings} className={view === "chat" && !settings ? "on" : ""} onClick={() => onView("chat")}>Chat</button>
          <button type="button" role="tab" aria-selected={view === "profile" && !settings} className={view === "profile" && !settings ? "on" : ""} onClick={() => onView("profile")}>Profile</button>
        </div>
        <button type="button" className="ghost small" onClick={onNewSession}>New session</button>
        {onOpenCode && <button type="button" className="ghost small" title="Move this chat into Code as a coding session" onClick={onOpenCode}>Open in Code</button>}
        <button type="button" className={`ghost small${settings ? " on" : ""}`} aria-pressed={settings} onClick={onSettings}>Settings</button>
        <button type="button" className={`ghost small${details ? " on" : ""}`} aria-pressed={details} onClick={onToggleDetails}>Inspector</button>
      </div>
    </header>
  );
}

export function TeamOverview({ profiles, sessions, org, chief, entries, onPick, onOpen, department, onDepartment, onAdd }: {
  profiles: Profile[]; sessions: Session[]; org: OrgState; chief: string | null;
  entries: ChainEntry[] | null; onPick: (id: string) => void; onOpen: (threadId: string) => void;
  department?: string | null; onDepartment?: (department: string | null) => void; onAdd?: (department: string) => void;
}) {
  const workbenchButtons = useRef(new Map<string, HTMLButtonElement>());
  const backTo = useRef<string | null>(null);
  useEffect(() => {
    if (department || !backTo.current) return;
    workbenchButtons.current.get(backTo.current)?.focus();
    backTo.current = null;
  }, [department]);
  const floor = floorOf(profiles, org.heads, chief, departmentOf);
  if (department && onDepartment) {
    const selected = floor.departments.find((item) => item.name === department) ?? { name: department, head: null, members: [] };
    return <DepartmentWorkbench department={selected} profiles={profiles} sessions={sessions} entries={entries}
      onOpen={onOpen} onOpenAgent={onPick} onAdd={onAdd} onBack={() => { backTo.current = department; onDepartment(null); }} />;
  }
  const names = new Map(profiles.map(p => [p.id, displayName(p.name)]));
  const byThread = new Set(sessions.map(session => session.threadId));
  const work = sessions.filter(s => s.state !== "idle").sort((a, b) => b.updatedAt - a.updatedAt);
  const latestHandoffs = new Map<string, ChainEntry>();
  for (const entry of entries ?? []) {
    if (entry.kind !== "handoff" || !names.has(entry.from) || !names.has(entry.to)) continue;
    for (const id of [entry.from, entry.to]) {
      if ((latestHandoffs.get(id)?.at ?? -Infinity) < entry.at) latestHandoffs.set(id, entry);
    }
  }
  const card = (p: Profile, role: string) => (
    <button key={p.id} type="button" className="org-card" onClick={() => onPick(p.id)} title={`Open ${displayName(p.name)}`}>
      <AgentCrest profile={p} size={28} mood={moodOf(p.id, sessions)} model={false} />
      <span className="org-card-text"><strong>{displayName(p.name)}</strong><small>{role}</small></span>
    </button>
  );
  const workRows = (items: Session[]) => (
    <ul className="org-work-list">
      {items.map(s => (
        <li key={s.threadId}>
          <button type="button" className="org-card" onClick={() => onOpen(s.threadId)}>
            <span className="org-card-text"><strong title={s.title}>{s.title}</strong>
              <small>{names.get(s.profileId)} · {s.state === "needs-you" ? "Needs you" : s.state === "failed" ? "Failed" : "Working"}</small></span>
          </button>
        </li>
      ))}
    </ul>
  );
  const workGroup = (label: string, items: Session[]) => items.length ? (
    <div className="org-work-group">
      <h4>{label}</h4>
      {workRows(items.slice(0, 3))}
      {items.length > 3 && <details><summary>{items.length - 3} more</summary>{workRows(items.slice(3))}</details>}
    </div>
  ) : null;
  const overview = (members: Profile[]) => {
    const ids = new Set(members.map(p => p.id));
    const mine = work.filter(s => ids.has(s.profileId));
    const latest = members.reduce<ChainEntry | undefined>((found, p) => {
      const entry = latestHandoffs.get(p.id);
      return entry && (!found || entry.at > found.at) ? entry : found;
    }, undefined);
    return (
      <>
        {mine.length ? <div className="org-work">
          {workGroup("Needs attention", mine.filter(s => s.state !== "running"))}
          {workGroup("Working now", mine.filter(s => s.state === "running"))}
        </div> : <p className="quiet org-idle">No sessions running or waiting.</p>}
        {latest && <div className="org-handoff">
          <span><strong>Latest handoff</strong><small>{names.get(latest.from)} → {names.get(latest.to)}</small></span>
          {byThread.has(latest.thread) && <button type="button" className="ghost small" onClick={() => onOpen(latest.thread)}>Open handoff</button>}
        </div>}
      </>
    );
  };
  return (
    <section className="org-chart" aria-label="Team overview">
      {floor.chief && <section className="org-chief" aria-label="Chief of Staff">
        {card(floor.chief, "Chief of Staff")}
        {overview([floor.chief])}
      </section>}
      {floor.departments.length > 0 && <div className="org-depts">
        {floor.departments.map(({ name, head, members }) => {
          const count = members.length + Number(Boolean(head));
          return <section key={name} className="org-dept" aria-label={name}>
            <div className="org-dept-title">
              <h3>{name}<span className="quiet">{count} {count === 1 ? "agent" : "agents"}</span></h3>
              {onDepartment && <button type="button" className="ghost small" aria-label={name + " workbench"}
                ref={(node) => { if (node) workbenchButtons.current.set(name, node); else workbenchButtons.current.delete(name); }}
                onClick={() => onDepartment(name)}>Open workbench</button>}
            </div>
            {head && card(head, `Head of ${name}`)}
            {overview(head ? [head, ...members] : members)}
            {members.length > 0 && <details className="org-roster">
              <summary>{head ? `Other agents (${members.length})` : "Agents"}</summary>
              {members.map(p => card(p, p.model ? prettyModel(p.model) : "Agent"))}
            </details>}
          </section>;
        })}
      </div>}
    </section>
  );
}

type HomeView = "cards" | OrgMode;
const HOME_VIEW_KEY = "kerr.agents.view.v1";
const GROUP_BY_KEY = "kerr.agents.groupBy.v1";
const HOP_WINDOW_MS = 30 * 60_000;
const readPref = <T extends string>(key: string, allowed: readonly T[]): T | null => {
  try { const v = localStorage.getItem(key); return v && (allowed as readonly string[]).includes(v) ? v as T : null; } catch { return null; }
};
const writePref = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* this window only */ } };

function TeamHome({ profiles, sessions, org, chief, visible = true, onOpen, onPick, onTemplates, onCompare, onNew, onAsk, lastCode, department, onDepartment }: {
  profiles: Profile[]; sessions: Session[]; org: OrgState; chief: string | null; visible?: boolean; onOpen: (threadId: string) => void; onPick?: (id: string) => void; onTemplates: () => void;
  onCompare: () => void; onNew: (department?: string) => void; onAsk?: (text: string, route: Route) => Promise<void>; lastCode?: { cwd: string | null; profileId: string | null };
  department: string | null; onDepartment: (department: string | null) => void;
}) {
  const active = profiles.filter((p) => moodOf(p.id, sessions) !== "idle").length;
  const waitingOn = sessions.filter((s) => s.state === "needs-you").length;
  const names = Object.fromEntries(profiles.map((p) => [p.id, p.name]));
  const entries = useChainEntries(visible);
  const [view, setView] = useState<HomeView>(() => readPref(HOME_VIEW_KEY, ["cards", "constellation", "tower"] as const) ?? "cards");
  const [groupBy, setGroupBy] = useState<GroupBy>(() => readPref(GROUP_BY_KEY, ["department", "lab"] as const) ?? defaultGroupBy(profiles, departmentOf));
  const chooseView = (next: HomeView) => { setView(next); writePref(HOME_VIEW_KEY, next); };
  const chooseGroup = (next: GroupBy) => { setGroupBy(next); writePref(GROUP_BY_KEY, next); };
  const mood = (id: string) => moodOf(id, sessions);
  const chiefProfile = profiles.find((p) => p.id === chief) ?? null;
  const openGroup = (name: string) => { if (groupBy === "department") onDepartment(name); };
  if (department && onPick) {
    return (
      <div className="team-home">
        <TeamOverview profiles={profiles} sessions={sessions} org={org} chief={chief} entries={entries} onPick={onPick} onOpen={onOpen}
          department={department} onDepartment={onDepartment} onAdd={onNew} />
      </div>
    );
  }
  const node = (p: Profile) => {
    const m = mood(p.id);
    const session = sessions.filter((s) => s.profileId === p.id && s.state !== "idle").sort((a, b) => b.updatedAt - a.updatedAt)[0];
    return { id: p.id, name: displayName(p.name), color: agentColor(p), mood: m,
      caption: m === "needs-you" ? "Needs you" : m !== "idle" ? (session?.title ?? "Working") : (p.model ? prettyModel(p.model) : "Ready") };
  };
  const recent = Date.now() - HOP_WINDOW_MS;
  const hops = (entries ?? []).filter((e) => e.kind === "handoff" && e.at >= recent).slice(-6).map((e) => ({ from: e.from, to: e.to }));
  const orgGroups = groupAgents(profiles.filter((p) => p.id !== chief), groupBy, departmentOf).map((g) => ({ name: g.name, members: g.members.map(node) }));
  return (
    <div className={`team-home team-home-${view}`}>
      <div className="team-bar">
        <div className="team-bar-title">
          <h1>Your team</h1>
          <p className="quiet">{profiles.length} agents · {active} working{waitingOn ? ` · ${waitingOn} need you` : ""}</p>
          <Hint>Each agent takes its model's colour. Cards show what each one is doing now; Org shows the team in 3D, as a constellation around your Chief of Staff or as a tower of departments. Group by department, or by the kind of model when everyone is in one department.</Hint>
        </div>
        <div className="team-actions">
          <div className="segmented view-switch" role="tablist" aria-label="View">
            <button role="tab" aria-selected={view === "cards"} className={view === "cards" ? "on" : ""} onClick={() => chooseView("cards")}>Cards</button>
            <button role="tab" aria-selected={view === "constellation"} className={view === "constellation" ? "on" : ""} onClick={() => chooseView("constellation")}>Constellation</button>
            <button role="tab" aria-selected={view === "tower"} className={view === "tower" ? "on" : ""} onClick={() => chooseView("tower")}>Tower</button>
          </div>
          <div className="segmented view-switch" role="tablist" aria-label="Group by">
            <button role="tab" aria-selected={groupBy === "department"} className={groupBy === "department" ? "on" : ""} onClick={() => chooseGroup("department")}>Departments</button>
            <button role="tab" aria-selected={groupBy === "lab"} className={groupBy === "lab" ? "on" : ""} onClick={() => chooseGroup("lab")}>Models</button>
          </div>
          <button className="ghost small" onClick={onCompare}>Compare</button>
          <button className="ghost small" onClick={onTemplates}>Teams and templates</button>
          <button className="ghost small" onClick={() => onNew()}>+ New agent</button>
        </div>
      </div>
      {chiefProfile && onPick ? (
        <ChiefBanner chief={chiefProfile} sessions={sessions} mood={mood(chiefProfile.id)} working={active} waiting={waitingOn} onPick={onPick}>
          {onAsk && <AskBox profiles={profiles} chief={chief} org={org} lastCode={lastCode ?? { cwd: null, profileId: null }} onSend={onAsk} placeholder="Ask the team. The Chief of Staff routes it, or name an agent with @." />}
        </ChiefBanner>
      ) : onAsk && (
        <div className="ask-team">
          <AskBox profiles={profiles} chief={chief} org={org} lastCode={lastCode ?? { cwd: null, profileId: null }} onSend={onAsk} placeholder="Ask the team. Name an agent with @." />
        </div>
      )}
      {onPick && (view === "cards"
        ? <AgentGallery profiles={profiles} sessions={sessions} chief={chief} groupBy={groupBy} moodOf={mood} onPick={onPick} onDepartment={groupBy === "department" ? onDepartment : undefined} />
        : <Suspense fallback={<div className="org-stage org-loading" aria-busy="true" />}>
            <OrgScene mode={view} chief={chiefProfile ? node(chiefProfile) : null} groups={orgGroups} hops={hops} active={visible} onPick={onPick} onGroup={openGroup} />
          </Suspense>)}
      {!chief && <p className="notice">No Chief of Staff yet. Right-click an agent and choose Make Chief of Staff so work can route between departments.</p>}
      {profiles.length < 3 && <p className="notice">Start a whole team in one click: <button className="link" onClick={onTemplates}>teams and templates</button>.</p>}
      <ChainHistory entries={entries} names={names} onOpen={onOpen} />
      <details className="team-memory"><summary>Team memory rules</summary><MemoryRulesPanel owner="You" /></details>
    </div>
  );
}

/** A department's lane colour: a stable hue from its name; General stays neutral. */
function AgentPanel({ billing, agent, profiles, sessions, org, agents, visible = true, save, onOpen, onChat, onNewSession, onClose, onPick, onMove, departments, act, chatThread }: {
  billing: Billing; agent: Profile; profiles: Profile[]; sessions: Session[]; org: OrgState; agents: OrgAgent[]; visible?: boolean; save: (patch: OrgPatch) => Promise<void>; onOpen: (threadId: string) => void; onChat: (threadId: string) => void;
  onNewSession: () => void; onClose: () => void; onPick: (id: string) => void; onMove: (dept: string) => void; departments: string[]; act: (work: () => Promise<unknown>) => void;
  chatThread: string | null;
}) {
  const [tab, setTab] = useState<"overview" | "skills" | "role" | "sessions" | "approvals" | "handoffs">("overview");
  const [skills, setSkills] = useState<number | null>(null);
  const [delegateTo, setDelegateTo] = useState<string>("");
  const [delegateText, setDelegateText] = useState("");
  const [delegating, setDelegating] = useState(false);
  const [delegateNotice, setDelegateNotice] = useState<string | null>(null);
  useEffect(() => { void skillCount(agent.id).then(setSkills); }, [agent.id]);
  const otherAgents = profiles.filter((p) => p.id !== agent.id);
  const runDelegateOnce = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = delegateTo || otherAgents[0]?.id;
    const prompt = delegateText.trim();
    if (!targetId || !prompt || delegating) return;
    setDelegating(true);
    setDelegateNotice(null);
    try {
      const targetName = displayName(profiles.find((p) => p.id === targetId)?.name ?? targetId);
      const threadId = await createSession(targetId, `Delegated: ${prompt.slice(0, 42)}`);
      await send(targetId, threadId, `[Delegated once by ${displayName(agent.name)} — strategic lead stays unchanged]\n\n${prompt}`);
      setDelegateText("");
      setDelegateNotice(`Delegated once to ${targetName}. Strategic lead unchanged.`);
    } catch (err) {
      setDelegateNotice(err instanceof Error ? err.message : "Delegation failed.");
    } finally {
      setDelegating(false);
    }
  };
  const dept = departmentOf(agent.section);
  const isChief = chiefId(agents, org) === agent.id;
  const isHead = org.heads[dept] === agent.id;
  const manager = isManager(agent.id, agents, org);
  const mine = sessions.filter((s) => s.profileId === agent.id);
  const storeBot = useStoreSelector((s) => s.bots.find((b) => b.id === agent.id) ?? null);
  const mood = moodOf(agent.id, sessions);
  const path = [...managersOf(agent.id, org, agents)].reverse();
  const name = (id: string) => displayName(profiles.find((p) => p.id === id)?.name ?? id);
  const reports = profiles.filter((p) => p.id !== agent.id && managersOf(p.id, org, agents)[0] === agent.id);
  const subtitle = isChief ? "Chief of Staff" : isHead ? `Head of ${dept}` : dept;
  // The agent's default model, and the model this conversation actually runs on when it is a different one.
  const thread = chatThread ?? agent.mainThread;
  const chat = sessions.find((s) => s.threadId === thread)?.model ?? null;
  // "agent-default" means the conversation follows the agent's default, so there is nothing different to show.
  const chatModel = chat && chat.model && chat.model !== agent.model && chat.model !== "agent-default" ? chat.model : null;

  return (
    <div className="agent-panel">
      <button className="panel-close" aria-label="Hide details" title="Hide details" onClick={onClose}>×</button>
      <AgentBanner agent={agent} mood={mood} subtitle={subtitle} chain={path.map((id) => ({ id, name: name(id) }))} modelLabel={agent.model || "No default model"} chatModel={chatModel}
        onChat={() => { if (agent.mainThread) onChat(agent.mainThread); }} />

      <div className="segmented panel-tabs" role="tablist">
        {(["overview", "skills", "role", "sessions", ...(manager ? ["approvals"] as const : [])] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
            {t === "overview" ? "Overview" : t === "skills" ? `Skills${skills ? ` ${skills}` : ""}` : t === "role" ? "Role" : t === "sessions" ? `Sessions ${mine.length || ""}` : "Approvals"}
          </button>
        ))}
      </div>

      {tab === "overview" && (
        <div className="panel-groups">
          <AgentStats agent={agent} sessions={sessions} />
          <section className="pgroup">
            <h4>Model</h4>
            <div className="prow stack"><span className="pl">Default model</span>
              <span className="pv pv-model">
                {storeBot
                  ? <Suspense fallback={<span className="quiet">{agent.model || "Loading…"}</span>}><ModelPicker bot={storeBot} contained size="sm" /></Suspense>
                  : <ModelSelect label={`${agent.name}'s default model`} value={agent.model ? { instanceId: agent.engine, model: agent.model } : undefined}
                      onChange={(pick) => { if (pick && agent.mainThread) act(() => setDefaultModel(agent.id, agent.mainThread, pick)); }} />}
              </span></div>
            {chatModel && <p className="quiet pnote">This conversation runs on {prettyModel(chatModel)}. New sessions start on the default.</p>}
          </section>
          <section className="pgroup">
            <h4>Place in the team</h4>
            <div className="prow"><span className="pl">Department</span>
              <span className="pv"><MenuSelect label="Department" value={dept} onChange={onMove} options={[...new Set([...departments, dept])].map((d) => ({ value: d, label: d }))} /></span></div>
            {!isChief && (
              <div className="prow"><span className="pl">Reports to</span>
                <span className="pv">{path.length ? <button className="link" onClick={() => onPick(path[path.length - 1]!)}>{name(path[path.length - 1]!)}</button> : <span className="quiet">You</span>}</span></div>
            )}
            {!isChief && (
              <div className="prow"><span className="pl">Change lead · Head of {dept}</span>
                <span className="pv"><Switch on={isHead} label={`Head of ${dept}`} onChange={(on) => void save({ heads: { [dept]: on ? agent.id : null } })} /></span></div>
            )}
            {otherAgents.length > 0 && (
              <form className="prow stack delegate-once-box" onSubmit={(e) => void runDelegateOnce(e)}>
                <span className="pl">Delegate once <small className="quiet">(keeps lead pinned)</small></span>
                <div className="delegate-once-row">
                  <select aria-label="Delegate one task to" value={delegateTo || otherAgents[0]?.id || ""} onChange={(e) => setDelegateTo(e.target.value)}>
                    {otherAgents.map((p) => <option key={p.id} value={p.id}>{displayName(p.name)}</option>)}
                  </select>
                  <input
                    value={delegateText}
                    onChange={(e) => setDelegateText(e.target.value)}
                    placeholder="One task to hand off without changing lead…"
                    aria-label="Task to delegate once"
                  />
                  <button type="submit" className="ghost small" disabled={delegating || !delegateText.trim()}>
                    {delegating ? "Sending…" : "Delegate once"}
                  </button>
                </div>
                {delegateNotice && <small className="quiet" role="status">{delegateNotice}</small>}
              </form>
            )}
            {reports.length > 0 && (
              <div className="prow stack"><span className="pl">Manages</span>
                <span className="pv reports">{reports.map((r) => <button key={r.id} className="chip" onClick={() => onPick(r.id)}><AgentCrest profile={r} size={18} model={false} /> {displayName(r.name)}</button>)}</span></div>
            )}
            {manager && (
              <button className="prow" onClick={() => setTab("approvals")}><span className="pl">May approve</span>
                <span className="pv quiet">{LEVELS.find((l) => l.id === (org.approvals[agent.id]?.level ?? "off"))?.label} ›</span></button>
            )}
          </section>
          <section className="pgroup">
            <h4>Work</h4>
            <button className="prow" onClick={() => setTab("sessions")}><span className="pl">Sessions</span>
              <span className="pv quiet">{mine.length ? `${mine.length}${mine.some((s) => s.state === "running") ? ", working" : ""}` : "None"} ›</span></button>
            <button className="prow" onClick={() => setTab("handoffs")}><span className="pl">Handoffs</span>
              <span className="pv quiet">Packets in and out ›</span></button>
            <button className="prow" onClick={() => setTab("skills")}><span className="pl">Skills</span>
              <span className="pv quiet">{skills === null ? "–" : skills || "None"} ›</span></button>
          </section>
          {agent.description && <p className="quiet about">{agent.description}</p>}
        </div>
      )}

      {tab === "skills" && <SkillCloud agentId={agent.id} />}

      {tab === "role" && <RoleCard agent={agent} profiles={profiles} org={org} save={save} />}

      {tab === "sessions" && (
        <div className="rows">
          <button className="prow" onClick={onNewSession}><span className="pi" aria-hidden>+</span><span className="pl">New session</span></button>
          {mine.length === 0 ? <Empty title="No sessions yet">Start one and it shows here.</Empty> : mine.map((s) => (
            <button key={s.threadId} className="prow" title="Show this session here" onClick={() => onChat(s.threadId)}>
              <span className={`state ${s.state}`} aria-hidden /><span className="pl">{s.title}</span>
              <span className="pv quiet">{s.state === "needs-you" ? "Needs you" : s.state === "running" ? "Working" : s.updatedAt ? new Date(s.updatedAt).toLocaleDateString() : ""}</span>
            </button>
          ))}
        </div>
      )}

      {tab === "handoffs" && <HandoffPanel agent={agent} profiles={profiles} />}
      {tab === "approvals" && manager && <Approvals agent={agent} org={org} billing={billing} save={save} profiles={profiles} onOpen={onOpen} visible={visible} />}
    </div>
  );
}

function RoleCard({ agent, profiles, org, save }: { agent: Profile; profiles: Profile[]; org: OrgState; save: (patch: OrgPatch) => Promise<void> }) {
  const dept = departmentOf(agent.section);
  const role = org.roles[agent.id] ?? { does: "", accepts: "", handsOffTo: [] };
  const [does, setDoes] = useState(role.does);
  const [accepts, setAccepts] = useState(role.accepts);
  const teammates = profiles.filter((p) => p.id !== agent.id && departmentOf(p.section) === dept);
  return (
    <div className="role-card">
      <p className="quiet">The role card tells the chain of command what to send this agent. Teammates and managers read it when they route work.</p>
      <label>Does<textarea rows={2} value={does} onChange={(e) => setDoes(e.target.value)} placeholder="What this agent is for" /></label>
      <label>Accepts<textarea rows={2} value={accepts} onChange={(e) => setAccepts(e.target.value)} placeholder="What it takes from teammates" /></label>
      <div className="handoffs">
        <span className="quiet">Hands off to</span>
        {teammates.length === 0 ? <span className="quiet">no teammates in {dept}</span> : teammates.map((t) => {
          const on = role.handsOffTo.includes(t.id);
          return (
            <button key={t.id} className={`chip${on ? " on" : ""}`} onClick={() => void save({ roles: { [agent.id]: { does, accepts, handsOffTo: on ? role.handsOffTo.filter((id) => id !== t.id) : [...role.handsOffTo, t.id] } } })}>
              <AgentCrest profile={t} size={18} model={false} /> {displayName(t.name)}
            </button>
          );
        })}
      </div>
      <button className="primary small" disabled={does === role.does && accepts === role.accepts} onClick={() => void save({ roles: { [agent.id]: { does, accepts, handsOffTo: role.handsOffTo } } })}>Save role card</button>
    </div>
  );
}

function Approvals({ agent, org, billing, save, profiles, onOpen, visible = true }: { agent: Profile; org: OrgState; billing: Billing; save: (patch: OrgPatch) => Promise<void>; profiles: Profile[]; onOpen: (threadId: string) => void; visible?: boolean }) {
  const approval = org.approvals[agent.id] ?? { level: "off" as ApprovalLevel, weeklyCapUsd: null };
  const [cap, setCap] = useState(approval.weeklyCapUsd === null ? "" : String(approval.weeklyCapUsd));
  const names = Object.fromEntries(profiles.map((p) => [p.id, p.name]));
  return (
    <div className="role-card">
      <h3>What {agent.name} may approve for its reports</h3>
      <div className="segmented levels" role="radiogroup" aria-label="Approval level">
        {LEVELS.map((l) => (
          <button key={l.id} role="radio" aria-checked={approval.level === l.id} className={approval.level === l.id ? "on" : ""} title={l.hint}
            onClick={() => void save({ approvals: { [agent.id]: { level: l.id, weeklyCapUsd: approval.weeklyCapUsd } } })}>{l.label}</button>
        ))}
      </div>
      <p className="quiet">{LEVELS.find((l) => l.id === approval.level)?.hint}</p>
      {billing === "allow-metered" ? (
        <label>Weekly spending cap (USD)
          <span className="row">
            <input className="mono" inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} placeholder="No cap" />
            <button onClick={() => {
              const value = cap.trim() === "" ? null : Number(cap);
              void save({ approvals: { [agent.id]: { level: approval.level, weeklyCapUsd: value } } });
            }}>Set</button>
          </span>
        </label>
      ) : (
        <p className="quiet">No spending: Kerr runs on your subscriptions and local models only, so nothing here can cost money.</p>
      )}
      <h3>Approvals given</h3>
      <ApprovalLog by={agent.id} names={names} />
      <ChainFeed names={names} onOpen={onOpen} informed={agent.id} visible={visible} />
    </div>
  );
}

const KIND_LABEL: Record<ChainEntry["kind"], string> = { handoff: "Handoff", ask: "Request", "to-code": "To Code", answer: "Answer" };

function useChainEntries(visible: boolean) {
  const [entries, setEntries] = useState<ChainEntry[] | null>(null);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    const pull = () => loadChain().then((list) => { if (live) setEntries(list); }, () => { if (live) setEntries((e) => e ?? []); });
    void pull();
    const timer = window.setInterval(() => { if (!document.hidden) void pull(); }, 10_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [visible]);
  return entries;
}

function ChainFeed({ names, onOpen, informed, visible = true }: { names: Record<string, string>; onOpen: (threadId: string) => void; informed: string; visible?: boolean }) {
  const entries = useChainEntries(visible);
  return <ChainHistory entries={entries} names={names} onOpen={onOpen} informed={informed} />;
}

/** The chain of command at work: every hop between agents, newest first. With `informed`, only items that passed through that manager. */
function ChainHistory({ entries, names, onOpen, informed }: { entries: ChainEntry[] | null; names: Record<string, string>; onOpen: (threadId: string) => void; informed?: string }) {
  const [open, setOpen] = useState(Boolean(informed));
  if (!entries) return null;
  const shown = (informed ? entries.filter((e) => e.hops.slice(1, -1).includes(informed)) : entries).slice(0, 30);
  const name = (id: string) => names[id] ?? id;
  return (
    <div className="chain-feed">
      <button type="button" className="chain-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span>{informed ? "Informed of" : "Chain of command"}</span>
        <span className="quiet">{open ? "Hide" : shown.length ? String(shown.length) : "Quiet"}</span>
      </button>
      {open && (!shown.length ? <p className="quiet">{informed ? "Nothing has passed through this manager yet." : "No handoffs yet. When agents hand work to each other, each hop shows here."}</p> : (
        <ul>
          {shown.map((e) => (
            <li key={e.id}>
              <span className={`chain-kind ${e.kind}`}>{KIND_LABEL[e.kind]}</span>
              <span className="chain-hops">{(e.hops.length ? e.hops : [e.from, e.to]).map((h, i) => <span key={i}>{i ? <i aria-hidden> → </i> : null}{name(h)}</span>)}</span>
              {e.note && <span className="chain-note quiet">{e.note.slice(0, 120)}</span>}
              <time className="quiet">{new Date(e.at).toLocaleString()}</time>
              {e.thread && <button className="ghost small" onClick={() => onOpen(e.thread)}>Open</button>}
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}

type Approval = { at: number; bot: string; tool: string; summary: string; class: string; level: string };
function ApprovalLog({ by, names }: { by: string; names: Record<string, string> }) {
  const [entries, setEntries] = useState<Approval[] | null>(null);
  useEffect(() => {
    fetch("/api/kerr/approvals").then((r) => r.json()).then((b: { approvals?: (Approval & { by: string })[] }) => setEntries((b.approvals ?? []).filter((e) => e.by === by).slice(0, 20)), () => setEntries([]));
  }, [by]);
  if (!entries) return null;
  if (!entries.length) return <p className="quiet">No approvals given yet.</p>;
  return (
    <ul className="approval-log">
      {entries.map((e, i) => (
        <li key={i}><time>{new Date(e.at).toLocaleString()}</time> <strong>{names[e.bot] ?? e.bot}</strong>: {e.tool} <code>{e.summary.slice(0, 90)}</code> <span className="quiet">({e.class})</span></li>
      ))}
    </ul>
  );
}
