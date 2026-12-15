// Dedicated mobile Code section for the Kerr Phone web app (#phone).
// Mirrors Kerr desktop's Code tab: Projects + Worktree creation, Code sessions list,
// and a 4-view mobile workspace (Chat, Changes/Diff, Git Commit/Push/PR, Shell runner).
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeft, Check, Code2, FileDiff, FolderGit2, GitBranch, GitCommit, GitPullRequest,
  Play, Plus, RefreshCw, Send, ShieldAlert, Square, Terminal as TerminalIcon, Upload,
} from "lucide-react";
import {
  createSession, interrupt, latestTodos, openSession, respond, runInFolder, send, turnCount, useKerr, useKerrLive,
  type Profile, type Row, type Session,
} from "./client";
import { isCodeSession, type CodeThreadState } from "./code-sessions";
import { diffStats, type FileChange } from "./diff-view";
import { PR_LABEL, type PrSummary } from "./GitBar";
import { isRiskyAsk } from "./liveliness";
import {
  loadCodeThreads, loadProjects, makeWorktree, markCodeThreads, type Project,
} from "./org-client";

interface GitStatus {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  changed: number;
  defaultBranch: string | null;
  github: string | null;
}

interface ChangesPayload {
  checkpoints: { hash: string; at: number }[];
  from: string | null;
  files: FileChange[];
}

interface PhoneDiffFinding {
  id: string;
  reviewer: string;
  lens: string;
  severity: "high" | "medium" | "low";
  file: string;
  line?: number;
  title: string;
  detail: string;
  fixPrompt: string;
}

interface PhoneDiffReview {
  models: string[];
  findings: PhoneDiffFinding[];
  elapsedMs: number;
  truncated: boolean;
}

type WorkspacePane = "chat" | "diff" | "git" | "shell";

const normPath = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const baseName = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || p;

async function jsonReq<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 409) {
    throw Object.assign(new Error(typeof body?.error === "string" ? body.error : `HTTP ${res.status}`), { status: res.status });
  }
  return body as T;
}

const EMPTY_CODE_ROWS: readonly Row[] = [];

function PhoneCodeSessionRow({ session: s, agent, onOpen }: { session: Session; agent: string; onOpen: () => void }) {
  const sRows = useKerr((st) => st.rows[s.threadId]);
  const todos = sRows ? latestTodos(sRows) : null;
  const doneTodos = todos ? `${todos.filter((t) => t.status === "completed").length}/${todos.length} steps` : null;
  return (
    <button className="kphone-row-btn" onClick={onOpen}>
      <span className={`kphone-state-dot ${s.state}`} aria-hidden />
      <div className="kphone-row-main">
        <strong>{s.title}</strong>
        <span className="quiet">
          {[s.cwd ? baseName(s.cwd) : null, agent, doneTodos ?? s.state].filter(Boolean).join(" · ")}
        </span>
      </div>
    </button>
  );
}

export function PhoneCodeTab({
  sessions,
  profiles,
  selectedThreadId,
  onSelectThread,
}: {
  sessions: Session[];
  profiles: Profile[];
  selectedThreadId: string | null;
  onSelectThread: (threadId: string | null) => void;
}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [codeState, setCodeState] = useState<CodeThreadState>({ threads: new Set(), root: null, seeded: false });
  const [selectedProject, setSelectedProject] = useState<string>("all");
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const cwdsKey = useMemo(
    () => [...new Set(sessions.map((s) => s.cwd).filter((c): c is string => Boolean(c)))].sort().join("|"),
    [sessions],
  );

  const reloadMeta = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const cwds = cwdsKey ? cwdsKey.split("|") : [];
      const [ct, projs] = await Promise.all([loadCodeThreads(), loadProjects(cwds)]);
      setCodeState({ threads: new Set(ct.threads), root: ct.worktreeRoot || null, seeded: ct.seeded });
      setProjects(projs);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [cwdsKey]);

  useEffect(() => { void reloadMeta(); }, [reloadMeta]);

  const codeSessions = useMemo(() => {
    const marked = sessions.filter((s) => isCodeSession(s, codeState));
    const pool = marked.length > 0 ? marked : sessions.filter((s) => Boolean(s.cwd));
    return [...pool].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [sessions, codeState]);

  const filteredSessions = useMemo(() => {
    if (selectedProject === "all") return codeSessions;
    const target = normPath(selectedProject);
    const proj = projects.find((p) => normPath(p.path) === target);
    const validRoots = [target, ...(proj?.worktrees ?? []).map((w) => normPath(w.path))];
    return codeSessions.filter((s) => {
      if (!s.cwd) return false;
      const c = normPath(s.cwd);
      return validRoots.some((r) => c === r || c.startsWith(`${r}/`));
    });
  }, [codeSessions, selectedProject, projects]);

  const activeSession = selectedThreadId ? sessions.find((s) => s.threadId === selectedThreadId) ?? null : null;

  if (activeSession) {
    return (
      <PhoneCodeWorkspace
        session={activeSession}
        profile={profiles.find((p) => p.id === activeSession.profileId)}
        onBack={() => onSelectThread(null)}
      />
    );
  }

  return (
    <div className="kphone-stack">
      <div className="kphone-card-head">
        <div>
          <h2 className="kphone-sec-title"><Code2 size={13} aria-hidden className="kerr-inline-ico" /> Code</h2>
        </div>
        <div className="kphone-inline-actions">
          <button className="kphone-chip" onClick={() => void reloadMeta()} disabled={loading} aria-label="Refresh projects">
            <RefreshCw size={13} aria-hidden />
          </button>
          <button className="primary kphone-chip" onClick={() => setCreating((v) => !v)}>
            <Plus size={14} aria-hidden /> {creating ? "Close" : "New session"}
          </button>
        </div>
      </div>

      {err && <p className="error" role="alert">{err}</p>}

      {creating && (
        <NewPhoneCodeForm
          projects={projects}
          profiles={profiles}
          defaultProject={selectedProject === "all" ? projects[0]?.path ?? "" : selectedProject}
          onCreated={(threadId) => {
            setCreating(false);
            void reloadMeta();
            void openSession(threadId);
            onSelectThread(threadId);
          }}
        />
      )}

      {projects.length > 0 && (
        <div className="kphone-chips" role="group" aria-label="Filter by project">
          <button
            type="button"
            className={`kphone-chip${selectedProject === "all" ? " on" : ""}`}
            onClick={() => setSelectedProject("all")}
          >
            All ({codeSessions.length})
          </button>
          {projects.map((p) => (
            <button
              key={p.path}
              type="button"
              className={`kphone-chip${selectedProject === p.path ? " on" : ""}`}
              onClick={() => setSelectedProject(selectedProject === p.path ? "all" : p.path)}
            >
              <FolderGit2 size={12} aria-hidden />
              <span>{p.name}</span>
              {p.branch && <small className="kphone-branch-mini">{p.branch}</small>}
              {p.dirty && <i className="kphone-dirty-dot" aria-label="uncommitted changes" />}
            </button>
          ))}
        </div>
      )}

      <section className="kphone-section">
        <h3 className="kphone-sec-title">
          {selectedProject === "all" ? `Sessions (${filteredSessions.length})` : `${baseName(selectedProject)} (${filteredSessions.length})`}
        </h3>
        {filteredSessions.length === 0 ? (
          <div className="kphone-card kphone-empty">
            <Code2 size={16} aria-hidden />
            <span>{loading ? "Loading coding projects…" : "No Code sessions here yet. Tap New session to start coding."}</span>
          </div>
        ) : (
          <div className="kphone-list">
            {filteredSessions.map((s) => (
              <PhoneCodeSessionRow
                key={s.threadId}
                session={s}
                agent={profiles.find((p) => p.id === s.profileId)?.name ?? "Agent"}
                onOpen={() => { void openSession(s.threadId); onSelectThread(s.threadId); }}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function NewPhoneCodeForm({
  projects,
  profiles,
  defaultProject,
  onCreated,
}: {
  projects: Project[];
  profiles: Profile[];
  defaultProject: string;
  onCreated: (threadId: string) => void;
}) {
  const chief = profiles.find((p) => p.chief) ?? profiles[0] ?? null;
  const [repo, setRepo] = useState(defaultProject);
  const [profileId, setProfileId] = useState(chief?.id ?? "");
  const [useWorktree, setUseWorktree] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!repo && projects[0]) setRepo(projects[0].path);
  }, [projects, repo]);

  useEffect(() => {
    if (!profileId && chief) setProfileId(chief.id);
  }, [chief, profileId]);

  const selectedProj = projects.find((p) => p.path === repo);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = prompt.trim();
    const chosenProfile = profileId || chief?.id;
    if (!text || !chosenProfile || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const title = text.slice(0, 64);
      let cwd = repo.trim() || undefined;
      if (useWorktree && cwd && selectedProj?.git) {
        const wt = await makeWorktree(cwd, title);
        if (!wt.ok) throw new Error(wt.reason);
        cwd = wt.path;
      }
      const threadId = await createSession(chosenProfile, title, cwd);
      await markCodeThreads([threadId], repo.trim() || undefined).catch(() => undefined);
      await send(chosenProfile, threadId, text);
      setPrompt("");
      onCreated(threadId);
    } catch (failure) {
      setErr(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="kphone-card kphone-code-new" onSubmit={(e) => void submit(e)}>
      <strong>New Code session</strong>
      {projects.length > 0 ? (
        <label className="kphone-field-label">
          <span className="quiet">Project</span>
          <select className="kphone-select" value={repo} onChange={(e) => setRepo(e.target.value)}>
            {projects.map((p) => (
              <option key={p.path} value={p.path}>
                {p.name}{p.branch ? ` (${p.branch})` : ""}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <input
          className="kphone-input"
          value={repo}
          onChange={(e) => setRepo(e.target.value)}
          placeholder="Project folder path (e.g. C:\Users\...\repo)"
        />
      )}

      <div className="kphone-chips">
        {profiles.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`kphone-chip${profileId === p.id ? " on" : ""}`}
            onClick={() => setProfileId(p.id)}
          >
            {p.name}
          </button>
        ))}
      </div>

      {selectedProj?.git && (
        <label className="kphone-check-row">
          <input type="checkbox" checked={useWorktree} onChange={(e) => setUseWorktree(e.target.checked)} />
          <span>Isolate in a new git worktree branch</span>
        </label>
      )}

      <textarea
        className="kphone-textarea"
        rows={3}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        placeholder="Describe the feature, bugfix, or refactor…"
      />
      {err && <p className="error" role="alert">{err}</p>}
      <button className="primary kphone-full-btn" type="submit" disabled={busy || !prompt.trim()}>
        {busy ? "Starting…" : "Start coding session"}
      </button>
    </form>
  );
}

function PhoneCodeWorkspace({
  session,
  profile,
  onBack,
}: {
  session: Session;
  profile?: Profile;
  onBack: () => void;
}) {
  const rows = useKerr((s) => s.rows[session.threadId]) ?? EMPTY_CODE_ROWS;
  const liveText = useKerrLive(session.threadId);
  const [pane, setPane] = useState<WorkspacePane>("chat");
  const [git, setGit] = useState<GitStatus | null>(null);
  const [pr, setPr] = useState<PrSummary | null>(null);
  const [changes, setChanges] = useState<ChangesPayload | null>(null);
  const [changesErr, setChangesErr] = useState<string | null>(null);
  const turns = turnCount(rows as Row[]);

  const loadGit = useCallback(async (fresh = false) => {
    if (!session.cwd) return;
    try {
      const out = await jsonReq<{ status: GitStatus | null; pr: PrSummary | null }>(
        `/api/kerr/git?cwd=${encodeURIComponent(session.cwd)}${fresh ? "&fresh=1" : ""}`,
      );
      setGit(out.status);
      setPr(out.pr);
    } catch { /* non-git folder */ }
  }, [session.cwd]);

  const loadChanges = useCallback(async () => {
    if (!session.cwd) return;
    try {
      const params = new URLSearchParams({ bot: session.profileId, thread: session.threadId, cwd: session.cwd, whole: "1" });
      const data = await jsonReq<ChangesPayload>(`/api/kerr/changes?${params}`);
      setChanges(data);
      setChangesErr(null);
    } catch (e) {
      setChanges(null);
      setChangesErr((e as { status?: number }).status === 404
        ? "No checkpoint diff yet. Changes appear once the agent edits files in this project."
        : (e instanceof Error ? e.message : String(e)));
    }
  }, [session.cwd, session.profileId, session.threadId]);

  useEffect(() => {
    void loadGit();
    void loadChanges();
  }, [loadGit, loadChanges, turns]);

  const stats = changes?.files.length ? diffStats(changes.files) : null;
  const todos = useMemo(() => latestTodos([...rows]), [rows]);

  return (
    <div className="kphone-thread">
      <div className="kphone-subhead">
        <button className="kphone-icon-btn" onClick={onBack} aria-label="Back to Code"><ArrowLeft size={18} /></button>
        <div className="kphone-subhead-title">
          <strong>{session.title}</strong>
          <span className="quiet">
            {session.cwd ? baseName(session.cwd) : "Workspace"}
            {git?.branch ? ` · ⑂ ${git.branch}` : ""}
            {` · ${profile?.name ?? "Agent"}`}
          </span>
        </div>
        {session.state === "running" && (
          <button className="kphone-chip" onClick={() => void interrupt(session.profileId, session.threadId)}>
            <Square size={12} aria-hidden /> Stop
          </button>
        )}
      </div>

      <div className="kphone-code-tabs" role="tablist" aria-label="Code session panes">
        <button role="tab" aria-selected={pane === "chat"} className={pane === "chat" ? "on" : ""} onClick={() => setPane("chat")}>
          <Code2 size={13} aria-hidden /> Chat
        </button>
        <button role="tab" aria-selected={pane === "diff"} className={pane === "diff" ? "on" : ""} onClick={() => { setPane("diff"); void loadChanges(); }}>
          <FileDiff size={13} aria-hidden /> Diffs
          {stats && <span className="kphone-diff-mini">+{stats.added}/-{stats.removed}</span>}
        </button>
        <button role="tab" aria-selected={pane === "git"} className={pane === "git" ? "on" : ""} onClick={() => { setPane("git"); void loadGit(true); }}>
          <GitBranch size={13} aria-hidden /> Git
          {git && git.changed > 0 && <span className="kphone-diff-mini">{git.changed}</span>}
        </button>
        <button role="tab" aria-selected={pane === "shell"} className={pane === "shell" ? "on" : ""} onClick={() => setPane("shell")}>
          <TerminalIcon size={13} aria-hidden /> Shell
        </button>
      </div>

      {pane === "chat" && (
        <PhoneCodeChatPane session={session} profile={profile} rows={rows} liveText={liveText} todos={todos} />
      )}
      {pane === "diff" && (
        <PhoneCodeDiffPane
          session={session}
          changes={changes}
          error={changesErr}
          onReload={() => void loadChanges()}
          onJumpChat={() => setPane("chat")}
        />
      )}
      {pane === "git" && (
        <PhoneCodeGitPane
          session={session}
          git={git}
          pr={pr}
          onReload={() => void loadGit(true)}
        />
      )}
      {pane === "shell" && (
        <PhoneCodeShellPane cwd={session.cwd} />
      )}
    </div>
  );
}

function PhoneCodeChatPane({
  session,
  profile,
  rows,
  liveText,
  todos,
}: {
  session: Session;
  profile?: Profile;
  rows: readonly Row[];
  liveText: string;
  todos: ReturnType<typeof latestTodos>;
}) {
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
    <>
      {todos && todos.length > 0 && (
        <div className="kphone-todo-bar">
          <Check size={13} aria-hidden />
          <span>{todos.filter((t) => t.status === "completed").length} of {todos.length} steps complete</span>
        </div>
      )}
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
                <div className="kphone-ask-title">
                  {risky && <ShieldAlert size={14} aria-hidden />}
                  <strong>{r.question ? "Question" : `Allow ${r.tool}?`}</strong>
                </div>
                {r.summary && <pre className="kphone-pre">{r.summary}</pre>}
                <div className="kphone-actions">
                  {r.question && r.choices.length > 0
                    ? r.choices.map((c) => <button key={c} onClick={() => void respond(session.profileId, session.threadId, r.requestId, "answer", { message: c })}>{c}</button>)
                    : <>
                        {risky ? <span className="quiet">Risky: approve on PC</span> : <button className="primary" onClick={() => void respond(session.profileId, session.threadId, r.requestId, "allow")}>Allow</button>}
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
          placeholder={`Instruct ${profile?.name ?? "agent"}…`}
          disabled={sending}
        />
        <button className="primary" type="submit" disabled={sending || !draft.trim()} aria-label="Send">
          <Send size={16} />
        </button>
      </form>
    </>
  );
}

function PhoneCodeDiffPane({
  session,
  changes,
  error,
  onReload,
  onJumpChat,
}: {
  session: Session;
  changes: ChangesPayload | null;
  error: string | null;
  onReload: () => void;
  onJumpChat: () => void;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [review, setReview] = useState<PhoneDiffReview | null>(null);
  const [reviewErr, setReviewErr] = useState<string | null>(null);

  const runCouncil = async () => {
    if (!session.cwd || reviewing) return;
    setReviewing(true);
    setReviewErr(null);
    try {
      const res = await jsonReq<PhoneDiffReview>("/api/kerr/changes/review", {
        method: "POST",
        body: JSON.stringify({ bot: session.profileId, cwd: session.cwd, thread: session.threadId, ...(changes?.from ? { from: changes.from } : {}) }),
      });
      setReview(res);
    } catch (e) {
      setReviewErr(e instanceof Error ? e.message : String(e));
    } finally {
      setReviewing(false);
    }
  };

  const sendFindingFix = async (f: PhoneDiffFinding) => {
    setBusy(true);
    try {
      await send(session.profileId, session.threadId, `Council review (${f.severity.toUpperCase()} · ${f.file}${f.line ? `:${f.line}` : ""}): ${f.title}\n\n${f.fixPrompt}`);
      onJumpChat();
    } finally {
      setBusy(false);
    }
  };

  const askReview = async (path: string) => {
    setBusy(true);
    try {
      await send(session.profileId, session.threadId, `Review the diff in ${path} for bugs or edge cases and fix anything you find.`);
      onJumpChat();
    } finally {
      setBusy(false);
    }
  };

  if (!session.cwd) return <p className="quiet">Open a session in a project folder to inspect diffs.</p>;
  return (
    <div className="kphone-messages">
      <div className="kphone-card-head">
        <span className="quiet">
          {changes?.files.length
            ? `${changes.files.length} changed ${changes.files.length === 1 ? "file" : "files"}`
            : "Working tree clean"}
        </span>
        <div className="kphone-inline-actions">
          {changes && changes.files.length > 0 && (
            <button className="primary kphone-chip" disabled={reviewing} onClick={() => void runCouncil()}>
              {reviewing ? "Reviewing…" : "Council review"}
            </button>
          )}
          <button className="kphone-chip" onClick={onReload}><RefreshCw size={12} /></button>
        </div>
      </div>
      {reviewErr && <p className="error" role="alert">{reviewErr}</p>}
      {review && (
        <div className="kphone-card">
          <div className="kphone-card-head">
            <strong>Council review ({review.models.length})</strong>
            <span className="quiet">{(review.elapsedMs / 1000).toFixed(1)}s</span>
          </div>
          {review.findings.length === 0 ? (
            <p className="quiet">Clean — no high-signal bugs or security issues flagged.</p>
          ) : (
            review.findings.map((f) => (
              <div key={f.id} className="kphone-ask">
                <div className="kphone-card-head">
                  <strong>{f.title}</strong>
                  <span className={`cf-sev ${f.severity}`}>{f.severity}</span>
                </div>
                <span className="quiet mono">{f.file}{f.line ? `:${f.line}` : ""} · {f.reviewer}</span>
                <p className="kphone-msg-text">{f.detail}</p>
                <div className="kphone-actions">
                  <button className="primary" disabled={busy} onClick={() => void sendFindingFix(f)}>Fix this</button>
                </div>
              </div>
            ))
          )}
        </div>
      )}
      {error && <p className="quiet">{error}</p>}
      {changes?.files.map((file) => {
        const open = expanded[file.path] ?? changes.files.length <= 3;
        const lines = file.hunks.flatMap((h) => [h.header, ...h.lines]);
        const fileStats = diffStats([file]);
        return (
          <div key={file.path} className="kphone-card kphone-diff-card">
            <button
              type="button"
              className="kphone-diff-head"
              onClick={() => setExpanded((m) => ({ ...m, [file.path]: !open }))}
            >
              <strong className="mono">{file.path}</strong>
              <span className="kphone-diff-counts">
                <b className="add">+{fileStats.added}</b> <b className="del">-{fileStats.removed}</b>
              </span>
            </button>
            {open && (
              <>
                <pre className="kphone-diff-code">
                  {lines.slice(0, 140).map((line, i) => {
                    const cls = line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : line.startsWith("@@") ? "hdr" : "";
                    return <div key={i} className={`kphone-diff-line ${cls}`}>{line}</div>;
                  })}
                  {lines.length > 140 && <div className="quiet">… {lines.length - 140} more lines</div>}
                </pre>
                <div className="kphone-actions">
                  <button className="kphone-chip" disabled={busy} onClick={() => void askReview(file.path)}>
                    Ask agent to review file
                  </button>
                </div>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

function PhoneCodeGitPane({
  session,
  git,
  pr,
  onReload,
}: {
  session: Session;
  git: GitStatus | null;
  pr: PrSummary | null;
  onReload: () => void;
}) {
  const [commitMsg, setCommitMsg] = useState(session.title);
  const [prTitle, setPrTitle] = useState(session.title);
  const [confirmMain, setConfirmMain] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  if (!session.cwd || !git?.branch) {
    return (
      <div className="kphone-messages">
        <div className="kphone-card">
          <p className="quiet">No git repository detected for this session.</p>
          <button className="kphone-chip" onClick={onReload}><RefreshCw size={12} /> Refresh</button>
        </div>
      </div>
    );
  }

  const onMain = git.branch === (git.defaultBranch ?? "main");

  const runGit = async (key: string, endpoint: string, body: Record<string, unknown>, okText: (out: Record<string, unknown>) => string) => {
    setBusy(key);
    setNote(null);
    try {
      const out = await jsonReq<{ ok: boolean; reason?: string } & Record<string, unknown>>(endpoint, {
        method: "POST",
        body: JSON.stringify({ cwd: session.cwd, ...body }),
      });
      setNote(out.ok ? okText(out) : out.reason ?? "Git command did not complete.");
      if (out.ok) setConfirmMain(false);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      onReload();
    }
  };

  return (
    <div className="kphone-messages">
      <div className="kphone-card">
        <div className="kphone-card-head">
          <div>
            <strong className="mono">⑂ {git.branch}</strong>
            <span className="quiet">
              {git.upstream ? `Tracks ${git.upstream}` : "Local branch"}
              {git.ahead ? ` · ↑${git.ahead} ahead` : ""}
              {git.behind ? ` · ↓${git.behind} behind` : ""}
              {` · ${git.changed} changed`}
            </span>
          </div>
          <button className="kphone-chip" onClick={onReload} disabled={busy !== null}><RefreshCw size={12} /></button>
        </div>

        {pr && (
          <a className="web-source-chip" href={pr.url} target="_blank" rel="noreferrer">
            <GitPullRequest size={13} aria-hidden /> {PR_LABEL(pr)}
          </a>
        )}
        {note && <p className="quiet">{note}</p>}
      </div>

      {git.changed > 0 && (
        <form
          className="kphone-card"
          onSubmit={(e) => {
            e.preventDefault();
            void runGit("commit", "/api/kerr/git/commit", { message: commitMsg }, (o) => `Committed ${String(o.hash ?? "")}`);
          }}
        >
          <strong><GitCommit size={14} aria-hidden className="kerr-inline-ico" /> Commit {git.changed} changed {git.changed === 1 ? "file" : "files"}</strong>
          <input className="kphone-input" value={commitMsg} onChange={(e) => setCommitMsg(e.target.value)} placeholder="Commit message" />
          <button className="primary kphone-full-btn" type="submit" disabled={busy !== null || !commitMsg.trim()}>
            {busy === "commit" ? "Committing…" : "Commit all changes"}
          </button>
        </form>
      )}

      {(git.ahead > 0 || (!git.upstream && git.changed === 0)) && (
        <div className="kphone-card">
          <strong><Upload size={14} aria-hidden className="kerr-inline-ico" /> Push branch</strong>
          {onMain && !confirmMain ? (
            <button onClick={() => setConfirmMain(true)} disabled={busy !== null}>
              Push to {git.branch} (default branch)…
            </button>
          ) : onMain && confirmMain ? (
            <>
              <p className="quiet">Push {git.ahead} commit{git.ahead === 1 ? "" : "s"} straight to <strong>{git.branch}</strong>?</p>
              <div className="kphone-actions">
                <button className="primary" disabled={busy !== null} onClick={() => void runGit("push", "/api/kerr/git/push", { allowDefault: true }, (o) => `Pushed ${String(o.branch)}`)}>
                  {busy === "push" ? "Pushing…" : `Confirm push to ${git.branch}`}
                </button>
                <button onClick={() => setConfirmMain(false)}>Cancel</button>
              </div>
            </>
          ) : (
            <button className="primary kphone-full-btn" disabled={busy !== null} onClick={() => void runGit("push", "/api/kerr/git/push", {}, (o) => `Pushed ${String(o.branch)}`)}>
              {busy === "push" ? "Pushing…" : `Push ${git.branch}`}
            </button>
          )}
        </div>
      )}

      {!pr && git.github && !onMain && (
        <form
          className="kphone-card"
          onSubmit={(e) => {
            e.preventDefault();
            void runGit("pr", "/api/kerr/git/pr", { title: prTitle, body: `Opened from Kerr Phone: ${session.title}` }, () => "Pull request opened");
          }}
        >
          <strong><GitPullRequest size={14} aria-hidden className="kerr-inline-ico" /> Open Pull Request</strong>
          <input className="kphone-input" value={prTitle} onChange={(e) => setPrTitle(e.target.value)} placeholder="Pull request title" />
          <button className="primary kphone-full-btn" type="submit" disabled={busy !== null || !prTitle.trim()}>
            {busy === "pr" ? "Opening PR…" : "Open PR"}
          </button>
        </form>
      )}
    </div>
  );
}

const QUICK_CMDS = ["git status -sb", "git diff --stat", "git log -n 5 --oneline"];

function PhoneCodeShellPane({ cwd }: { cwd: string | null }) {
  const [cmd, setCmd] = useState("");
  const [busy, setBusy] = useState(false);
  const [runs, setRuns] = useState<{ cmd: string; code: number | null; output: string; timedOut: boolean }[]>([]);

  const execute = async (command: string) => {
    const clean = command.trim();
    if (!cwd || !clean || busy) return;
    setBusy(true);
    try {
      const res = await runInFolder(cwd, clean);
      setRuns((prev) => [{ cmd: clean, ...res }, ...prev].slice(0, 10));
      setCmd("");
    } catch (e) {
      setRuns((prev) => [{ cmd: clean, code: 1, output: e instanceof Error ? e.message : String(e), timedOut: false }, ...prev].slice(0, 10));
    } finally {
      setBusy(false);
    }
  };

  if (!cwd) return <p className="quiet">Shell commands require a project folder.</p>;

  return (
    <div className="kphone-thread">
      <div className="kphone-chips">
        {QUICK_CMDS.map((q) => (
          <button key={q} type="button" className="kphone-chip" disabled={busy} onClick={() => void execute(q)}>
            <Play size={11} aria-hidden /> {q}
          </button>
        ))}
      </div>

      <div className="kphone-messages">
        {runs.length === 0 ? (
          <p className="quiet">Run quick commands inside <code className="mono">{baseName(cwd)}</code>.</p>
        ) : (
          runs.map((r, i) => (
            <div key={i} className="kphone-card">
              <div className="kphone-card-head">
                <code className="mono">$ {r.cmd}</code>
                <span className={`kphone-pill${r.code === 0 ? " ok" : " bad"}`}>
                  {r.timedOut ? "timeout" : `exit ${r.code ?? "?"}`}
                </span>
              </div>
              <pre className="kphone-pre">{r.output || "(no output)"}</pre>
            </div>
          ))
        )}
      </div>

      <form className="kphone-composer" onSubmit={(e) => { e.preventDefault(); void execute(cmd); }}>
        <input value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="Run command in project…" aria-label="Run command in project" disabled={busy} />
        <button className="primary" type="submit" disabled={busy || !cmd.trim()} aria-label="Run command">
          <Play size={15} />
        </button>
      </form>
    </div>
  );
}
