import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Hint } from "./UxPanels";
import { HealthDots } from "./FeatureViews";
import { SessionHealth } from "./boot-widgets";
import { openSession, type Profile, type Session } from "./client";
import { addProject, createScratchProject, hideProject, loadProjects, type Project } from "./org-client";
import { PR_LABEL, type PrSummary } from "./GitBar";
import { isSideTitle } from "./side-chat";
import { hasSavedDraft, SAVED_DRAFT_EVENT } from "./drafts";
import { loadCrews, NewJob, TeamEditor, type Crew } from "./Crew";
import { loadJobs, subscribeJobs } from "./crew-driver";
import type { Job } from "./crew-engine";
import { toast } from "./Toasts";
import { useElasticPill } from "./motion";
import * as Icon from "./Icons";
import { displayName } from "@/lib/display-name";
import { loadGoalContracts } from "./goal-contract";
import { ProjectPortfolio } from "./ProjectPortfolio";
import { useDiffStats } from "./CodeViews";
import { relTime } from "./code-views";
import { loadPortfolioStages, OPEN_PROJECT_PORTFOLIO, portfolioProjects, savePortfolioStages, takeProjectPortfolioRequest, type PortfolioStage } from "./project-portfolio";

/** Folders Kerr keeps for its own agents are not your projects; their sessions list under Agent folders. */
const isAgentFolder = (p: Project) => !p.git && /[\\/]\.kerr[\\/]/i.test(p.path);

/** Crew threads (the lead's split, each part, each review) are reached from their job, not listed on their own. */
const CREW_THREAD = /^(Lead|Part|Review|Ask) · /;

const key = (path: string) => path.replace(/[\\/]+$/, "").toLowerCase();
const URGENCY: Record<Session["state"], number> = { "needs-you": 0, failed: 1, running: 2, idle: 3 };

const PINNED_KEY = "kerr.pinnedCodeSessions.v1";
function readPinned(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PINNED_KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch { return []; }
}

/** Code tab: projects sidebar grouped by project (branch, dirty), jobs per project, the workspace in the middle. */
export function CodeTab({ sessions: allSessions, profiles, active, activeJob, visible = true, onOpen, onOpenJob, onNew, onPeek, onSettings, settingsOn, children }: {
  sessions: Session[]; profiles: Profile[]; active: string | null; activeJob: string | null; visible?: boolean; onOpen: (threadId: string) => void; onOpenJob: (jobId: string) => void; onNew: (cwd?: string) => void; onPeek?: (threadId: string) => void; onSettings?: () => void; settingsOn?: boolean; children: ReactNode;
}) {
  // Side chats and crew threads are reached from their session or job, not listed on their own.
  const sessions = useMemo(() => allSessions.filter((s) => !isSideTitle(s.title) && !CREW_THREAD.test(s.title)), [allSessions]);
  const [filter, setFilter] = useState<"all" | "live" | "wait">("all");
  const filterTabs = useElasticPill<HTMLDivElement>(`${filter}:${visible}:${sessions.length}`);
  const [search, setSearch] = useState("");
  const [pinned, setPinned] = useState<string[]>(readPinned);
  const [, setDraftTick] = useState(0);
  useEffect(() => {
    const onDraft = () => setDraftTick((n) => n + 1);
    window.addEventListener(SAVED_DRAFT_EVENT, onDraft);
    return () => window.removeEventListener(SAVED_DRAFT_EVENT, onDraft);
  }, []);
  const togglePin = (threadId: string) => {
    setPinned((prev) => {
      const next = prev.includes(threadId) ? prev.filter((id) => id !== threadId) : [threadId, ...prev].slice(0, 12);
      try { localStorage.setItem(PINNED_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  };
  const [crews, setCrews] = useState<Record<string, Crew>>({});
  const [crewJobs, setCrewJobs] = useState<Job[]>([]);
  const [team, setTeam] = useState<Project | null>(null);
  const [newJob, setNewJob] = useState<Project | null>(null);
  useEffect(() => { loadCrews().then(setCrews, () => undefined); void loadJobs().catch(() => undefined); return subscribeJobs(setCrewJobs); }, []);
  const crewOf = (p: Project) => crews[p.path] ?? Object.entries(crews).find(([k]) => key(k) === key(p.path))?.[1];
  const [projects, setProjects] = useState<Project[]>([]);
  const [portfolioOpen, setPortfolioOpen] = useState(false);
  const [portfolioSelection, choosePortfolioProject] = useState<string | null>(null);
  const [portfolioStages, setPortfolioStages] = useState(loadPortfolioStages);
  useEffect(() => {
    if (!visible) return;
    const open = () => { takeProjectPortfolioRequest(); setPortfolioOpen(true); };
    if (takeProjectPortfolioRequest()) setPortfolioOpen(true);
    window.addEventListener(OPEN_PROJECT_PORTFOLIO, open);
    return () => window.removeEventListener(OPEN_PROJECT_PORTFOLIO, open);
  }, [visible]);
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);
  const cwds = useMemo(() => sessions.map((s) => s.cwd).filter((c): c is string => Boolean(c)), [sessions]);
  const cwdKey = [...new Set(cwds.map(key))].sort().join("|");

  const diffStats = useDiffStats(cwds, visible);
  const meta = (s: Session) => {
    const d = s.cwd ? diffStats[s.cwd] : undefined;
    return (
      <span className="job-meta">
        {d && d.files > 0 && <><em className="add">+{d.added}</em><em className="del">−{d.removed}</em></>}
        <time dateTime={new Date(s.updatedAt).toISOString()}>{relTime(s.updatedAt)}</time>
      </span>
    );
  };
  const cwdsRef = useRef(cwds);
  cwdsRef.current = cwds;
  const [prs, setPrs] = useState<Record<string, PrSummary>>({});
  useEffect(() => {
    if (!visible) return;
    const list = [...new Set(cwds)];
    if (!list.length) return;
    let gone = false;
    const get = () => fetch(`/api/kerr/git/prs?${list.map((c) => `cwd=${encodeURIComponent(c)}`).join("&")}`).then((r) => r.json()).then((b: { prs?: Record<string, PrSummary> }) => { if (!gone) setPrs(b.prs ?? {}); }, () => undefined);
    void get();
    const timer = setInterval(() => { if (!document.hidden) void get(); }, 90_000);
    return () => { gone = true; clearInterval(timer); };
  }, [cwdKey, visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastReload = useRef(0);
  const reload = useCallback(() => {
    lastReload.current = Date.now();
    return loadProjects(cwdsRef.current).then((all) => setProjects(all.filter((p) => !isAgentFolder(p))), (e: Error) => setError(e.message));
  }, []);
  useEffect(() => { if (visible) void reload(); }, [reload, cwdKey, visible]);
  useEffect(() => {
    if (!visible) return;
    const onFocus = () => { if (Date.now() - lastReload.current > 20_000) void reload(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [reload, visible]);

  const profileNames = useMemo(() => new Map(profiles.map((p) => [p.id, p.name])), [profiles]);
  const name = useCallback((id: string) => displayName(profileNames.get(id) ?? ""), [profileNames]);
  const q = search.trim().toLowerCase();
  const { liveCount, waitCount } = useMemo(() => {
    let live = 0;
    let wait = 0;
    for (const s of sessions) {
      if (s.state === "running") live++;
      else if (s.state === "needs-you" || s.state === "failed") wait++;
    }
    return { liveCount: live, waitCount: wait };
  }, [sessions]);
  const filteredSessions = useMemo(() => sessions.filter((s) => {
    if (filter === "live" && s.state !== "running") return false;
    if (filter === "wait" && s.state !== "needs-you" && s.state !== "failed") return false;
    if (q && !`${s.title} ${s.cwd ?? ""} ${profileNames.get(s.profileId) ?? ""}`.toLowerCase().includes(q)) return false;
    return true;
  }), [sessions, filter, q, profileNames]);
  const pinnedSet = useMemo(() => new Set(pinned), [pinned]);
  const pinnedSessions = useMemo(() => {
    const byId = new Map(filteredSessions.map((s) => [s.threadId, s]));
    return pinned.map((id) => byId.get(id)).filter((s): s is Session => Boolean(s));
  }, [pinned, filteredSessions]);
  const owns = useCallback((p: Project, cwd: string | null) => Boolean(cwd) && (key(p.path) === key(cwd!) || (p.worktrees ?? []).some((w) => key(w.path) === key(cwd!))), []);
  const branchOf = (p: Project, cwd: string | null) => (p.worktrees ?? []).find((w) => cwd && key(w.path) === key(cwd))?.branch ?? null;
  const groups = useMemo(
    () => projects
      .map((p) => ({ project: p, jobs: filteredSessions.filter((s) => owns(p, s.cwd)).sort((a, b) => URGENCY[a.state] - URGENCY[b.state] || b.updatedAt - a.updatedAt) }))
      .filter((g) => (filter === "all" && !q ? true : g.jobs.length > 0)),
    [projects, filteredSessions, owns, filter, q],
  );
  const loose = useMemo(() => filteredSessions.filter((s) => !projects.some((p) => owns(p, s.cwd))), [filteredSessions, projects, owns]);

  return (
    <div className="code-tab">
      <nav className="projects" aria-label="Projects">
        <button className="side-new" onClick={() => onNew()}><span>New session</span><kbd>Ctrl N</kbd></button>
        <div className="projects-filter-box">
          <input
            type="search"
            className="projects-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter sessions…"
            aria-label="Filter coding sessions"
          />
          <div ref={filterTabs.containerRef} className="projects-status-tabs elastic-host" role="tablist" aria-label="Filter by status">
            <i ref={filterTabs.pillRef} className="elastic-pill" aria-hidden />
            <button type="button" role="tab" aria-selected={filter === "all"} className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>All · {sessions.length}</button>
            <button type="button" role="tab" aria-selected={filter === "live"} className={filter === "live" ? "on live" : "live"} onClick={() => setFilter("live")}>Live · {liveCount}</button>
            <button type="button" role="tab" aria-selected={filter === "wait"} className={filter === "wait" ? "on wait" : "wait"} onClick={() => setFilter("wait")}>Wait · {waitCount}</button>
          </div>
        </div>
        {pinnedSessions.length > 0 && (
          <div className="project pinned-group">
            <div className="project-row"><strong>★ Pinned</strong><span className="quiet">{pinnedSessions.length}</span></div>
            {pinnedSessions.map((s) => (
              <div key={`pin-${s.threadId}`} className={`job-wrap${active === s.threadId ? " on" : ""}`}>
                <button className={`job${active === s.threadId ? " on" : ""}`} onPointerEnter={() => void openSession(s.threadId).catch(() => undefined)} onClick={() => onOpen(s.threadId)}>
                  <i className={`state ${s.state}`} role="img" aria-label={s.state === "needs-you" ? "Needs you" : s.state === "running" ? "Running" : s.state === "failed" ? "Failed" : "Idle"} />
                  <span>{s.title}</span>
                  {hasSavedDraft(s.threadId) && <em className="draft-pill">Draft</em>}
                  <small>{name(s.profileId)}</small>
                  {meta(s)}
                </button>
                <div className="job-hover-actions">
                  {onPeek && active && active !== s.threadId && (
                    <button type="button" className="job-act" title="Open in Side Peek" aria-label={`Side peek ${s.title}`} onClick={() => onPeek(s.threadId)}>⇄</button>
                  )}
                  <button type="button" className="job-act pinned" title="Unpin session" aria-label={`Unpin ${s.title}`} onClick={() => togglePin(s.threadId)}>★</button>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="projects-head">
          <span>Projects <Hint>A project is a folder the agents work in, usually a git repo. Each session can work in a separate copy (a git worktree on its own branch) so it never touches your checkout. Drop a folder onto Kerr to add and start one.</Hint></span>
          <button className="link" onClick={() => setAdding((a) => !a)}>{adding ? "Cancel" : "Add"}</button>
        </div>
        <button type="button" className="ghost small portfolio-launch" onClick={() => setPortfolioOpen(true)}>Project portfolio</button>
        <button
          type="button"
          className="ghost small portfolio-launch"
          title="Start a session in an isolated temporary scratch workspace without picking a Git repo"
          onClick={() => {
            void createScratchProject().then((created) => {
              void reload();
              onNew(created.path);
            }, (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)));
          }}
        >
          No project (scratch)
        </button>
        {adding && (
          <form className="add-project" onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try { await addProject(path.trim()); setPath(""); setAdding(false); await reload(); } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
          }}>
            <input autoFocus className="mono" value={path} onChange={(e) => setPath(e.target.value)} placeholder="C:\Users\you\repos\project" />
          </form>
        )}
        {error && <p className="error small-text">{error}</p>}
        {groups.map(({ project, jobs }) => (
          <div key={project.path} className="project">
            <div className="project-row" title={project.path}>
              <strong>{project.name}</strong>
              <span className="branch">{project.git ? project.branch : "No Git · checkpoints off"}</span>
              {project.git && <HealthDots cwd={project.path} />}
              {project.dirty ? <i className="dirty" title="Uncommitted changes" aria-label="Uncommitted changes" /> : null}
              <button className="new-job" title={crewOf(project) ? `Edit the team for ${project.name}` : `Pick a coding crew for ${project.name}`} onClick={() => setTeam(project)}>{crewOf(project) ? "Team" : "+Team"}</button>
              {crewOf(project) && project.git && <button className="new-job" title={`New crew job in ${project.name}`} onClick={() => setNewJob(project)}>Crew</button>}
              <button className="new-job" title={`New session in ${project.name}`} onClick={() => onNew(project.path)}>+</button>
              <button className="hide-project" title="Hide from sidebar" aria-label={`Hide ${project.name}`} onClick={() => {
                void hideProject(project.path).then(() => {
                  void reload();
                  toast(`Hid "${project.name}"`, { action: { label: "Undo", run: () => void addProject(project.path).then(reload) } });
                });
              }}>×</button>
            </div>
            {crewJobs.filter((j) => key(j.repo) === key(project.path) && j.state !== "cancelled").map((j) => (
              <button key={j.id} className={`job crew-job${activeJob === j.id ? " on" : ""}`} onClick={() => onOpenJob(j.id)} title={`Crew job · ${j.state}`}>
                <i className={`state ${j.state === "needs-you" || j.state === "split-approval" || j.state === "final-review" ? "needs-you" : j.state === "done" ? "idle" : j.state === "failed" ? "failed" : "running"}`} role="img" aria-label={j.state === "needs-you" || j.state === "split-approval" || j.state === "final-review" ? "Needs you" : j.state === "done" ? "Idle" : j.state === "failed" ? "Failed" : "Running"} />
                <span>{j.title}</span>
                <small>crew · {j.parts.length || "…"}</small>
              </button>
            ))}
            {jobs.map((s) => {
              const copy = branchOf(project, s.cwd);
              const isPinned = pinnedSet.has(s.threadId);
              return (
                <div key={s.threadId} className={`job-wrap${active === s.threadId ? " on" : ""}`}>
                  <button className={`job${active === s.threadId ? " on" : ""}`} onPointerEnter={() => void openSession(s.threadId).catch(() => undefined)} onClick={() => onOpen(s.threadId)} title={copy ? `Separate copy on ${copy}` : "Runs in the project folder"}>
                    <i className={`state ${s.state}`} role="img" aria-label={s.state === "needs-you" ? "Needs you" : s.state === "running" ? "Running" : s.state === "failed" ? "Failed" : "Idle"} />
                    <span>{s.title}</span>
                    {hasSavedDraft(s.threadId) && <em className="draft-pill">Draft</em>}
                    {copy ? <i className="wt" aria-label="Separate copy"><Icon.GitBranch size={11} aria-hidden /></i> : null}
                    {s.cwd && prs[s.cwd] ? <i className={`pr-dot ${prs[s.cwd]!.state} checks-${prs[s.cwd]!.checks}`} title={PR_LABEL(prs[s.cwd]!)} aria-label={PR_LABEL(prs[s.cwd]!)}>PR</i> : null}
                    <SessionHealth threadId={s.threadId} size={18} />
                    <small>{name(s.profileId)}</small>
                    {meta(s)}
                  </button>
                  <div className="job-hover-actions">
                    {onPeek && active && active !== s.threadId && (
                      <button type="button" className="job-act" title="Monitor in Side Peek" aria-label={`Side peek ${s.title}`} onClick={() => onPeek(s.threadId)}>⇄</button>
                    )}
                    <button type="button" className={`job-act${isPinned ? " pinned" : ""}`} title={isPinned ? "Unpin session" : "Pin session to top"} aria-label={isPinned ? `Unpin ${s.title}` : `Pin ${s.title}`} onClick={() => togglePin(s.threadId)}>
                      {isPinned ? "★" : "☆"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ))}
        {loose.length > 0 && (
          <div className="project">
            <div className="project-row" title="Sessions that work in their agent's own folder, not in one of your projects"><strong>Agent folders</strong><span className="quiet">{loose.length}</span></div>
            {loose.slice(0, 15).map((s) => (
              <button key={s.threadId} className={`job${active === s.threadId ? " on" : ""}`} onPointerEnter={() => void openSession(s.threadId).catch(() => undefined)} onClick={() => onOpen(s.threadId)}>
                <i className={`state ${s.state}`} role="img" aria-label={s.state === "needs-you" ? "Needs you" : s.state === "running" ? "Running" : s.state === "failed" ? "Failed" : "Idle"} />
                <span>{s.title}</span>
                <small>{name(s.profileId)}</small>
                {meta(s)}
              </button>
            ))}
            {loose.length > 15 && <p className="quiet small-text">Showing 15 of {loose.length} · Use Ctrl+K to search all</p>}
          </div>
        )}
        {onSettings && <button className={`code-settings-btn${settingsOn ? " on" : ""}`} onClick={onSettings}><Icon.Settings size={14} aria-hidden />Settings</button>}
      </nav>
      <div className="code-main">{children}</div>
      {visible && portfolioOpen && <ProjectPortfolio
        rows={portfolioProjects(projects, sessions, crewJobs, prs, loadGoalContracts(), portfolioStages, name)}
        selected={portfolioSelection} error={error} onSelect={choosePortfolioProject}
        onStage={(path, stage: PortfolioStage) => {
          const next = { ...portfolioStages, [path]: stage };
          try { savePortfolioStages(next); setPortfolioStages(next); }
          catch { toast("The project stage could not be saved.", { tone: "error" }); }
        }}
        onOpenSession={id => { setPortfolioOpen(false); onOpen(id); }}
        onOpenJob={id => { setPortfolioOpen(false); onOpenJob(id); }}
        onNew={path => { setPortfolioOpen(false); onNew(path); }}
        onClose={() => setPortfolioOpen(false)}
        onAdd={() => { setPortfolioOpen(false); setAdding(true); }}
      />}
      {team && <TeamEditor repo={team.path} name={team.name} profiles={profiles} crew={crewOf(team)} onClose={() => setTeam(null)} onSaved={(crew) => { setCrews((c) => { const next = { ...c }; if (crew) next[team.path] = crew; else delete next[team.path]; return next; }); setTeam(null); }} />}
      {newJob && crewOf(newJob) && <NewJob repo={newJob.path} name={newJob.name} crew={crewOf(newJob)!} profiles={profiles} onClose={() => setNewJob(null)} onStarted={(id) => { setNewJob(null); onOpenJob(id); }} />}
    </div>
  );
}
