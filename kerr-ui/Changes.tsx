// Diff review for a Code session, styled after the Claude Code desktop and Codex apps: a +N -M counter in the session
// bar opens it; unified or split view; click a line to comment, send the comments and the agent revises; it can take
// over the window. Every hunk can still be rejected, and the folder restored to any per-turn checkpoint.
// Server side: server/routes/kerr-changes.ts (checkpoints in a shadow repo; the project's own .git is never touched).
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { send, turnCount, useKerr, type Session } from "./client";
import { commentMessage, diffStats, numberLines, splitRows, type FileChange, type LineComment, type NumberedLine } from "./diff-view";
import { undoable } from "./Toasts";
import { useElasticPill } from "./motion";
import { loadProjects } from "./org-client";
import { noCheckpointMessage } from "./changes-copy";
import { ProofControl } from "./ProofControl";
import { readProofs, type Proof } from "./proof";

const NO_CHECKPOINT = "no-checkpoint";

interface Checkpoint { hash: string; at: number }
interface ChangesView { checkpoints: Checkpoint[]; from: string | null; files: FileChange[] }
interface DiffFinding { id: string; reviewer: string; lens: string; severity: "high" | "medium" | "low"; file: string; line?: number; title: string; detail: string; fixPrompt: string }
interface DiffReview { models: string[]; findings: DiffFinding[]; elapsedMs: number; truncated: boolean }
export type ChangesState = { view: ChangesView | null; error: string | null; from: string | null; setFrom: (hash: string | null) => void; reload: () => Promise<void> };

async function call<T>(path: string, init?: RequestInit, timeoutMs = 25_000): Promise<T> {
  const ctrl = new AbortController();
  const outer = init?.signal;
  const onOuter = () => ctrl.abort(outer?.reason);
  if (outer) {
    if (outer.aborted) ctrl.abort(outer.reason);
    else outer.addEventListener("abort", onOuter, { once: true });
  }
  const timer = timeoutMs > 0 ? setTimeout(() => ctrl.abort(), timeoutMs) : undefined;
  try {
    const res = await fetch(path, { ...init, signal: ctrl.signal, headers: { "content-type": "application/json", ...init?.headers } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(typeof body?.error === "string" ? body.error : `${res.status}`), { status: res.status });
    return body as T;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (outer) outer.removeEventListener("abort", onOuter);
  }
}

const MAX_CHANGES_CACHE = 16;
const changesCache = new Map<string, ChangesView>();

function rememberChanges(key: string, value: ChangesView): void {
  changesCache.delete(key);
  changesCache.set(key, value);
  if (changesCache.size > MAX_CHANGES_CACHE) changesCache.delete(changesCache.keys().next().value!);
}

function dropChangesPrefix(prefix: string): void {
  for (const k of changesCache.keys()) {
    if (k.startsWith(prefix)) changesCache.delete(k);
  }
}

/** The session's changes, reloaded after every turn. Defaults to the whole session (its first checkpoint), as the desktop apps do.
 * Skips spawning shadow git on brand-new 0-turn sessions and LRU-caches diffs per (thread, turns, from) for instant flips. */
export function useChanges(session: Session): ChangesState {
  const turns = useKerr((s) => turnCount(s.rows[session.threadId]));
  const hasRows = useKerr((s) => s.rows[session.threadId] !== undefined);
  const { cwd, profileId: bot, threadId: thread } = session;
  const [from, setFrom] = useState<string | null>(null);
  const cachePrefix = `${bot}\0${thread}\0${cwd ?? ""}\0`;
  const cacheKey = `${cachePrefix}${turns}\0${from ?? "whole"}`;
  const [view, setView] = useState<ChangesView | null>(() => (cwd ? changesCache.get(cacheKey) ?? null : null));
  const [error, setError] = useState<string | null>(null);
  const [git, setGit] = useState<boolean | null>(null);
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let live = true;
    if (!cwd) { setGit(null); return; }
    loadProjects([cwd]).then(
      (projects) => { if (live) setGit(projects[0]?.git ?? null); },
      () => { if (live) setGit(null); },
    );
    return () => { live = false; };
  }, [cwd]);

  const load = useCallback(async (force = false) => {
    abortRef.current?.abort();
    if (!cwd) {
      setView(null);
      setError(null);
      return;
    }
    if (!force && hasRows && turns === 0 && !from && session.state !== "running") {
      setView(null);
      setError(NO_CHECKPOINT);
      return;
    }
    if (!force) {
      const cached = changesCache.get(cacheKey);
      if (cached) {
        setView(cached);
        setError(null);
        return;
      }
    } else {
      dropChangesPrefix(cachePrefix);
    }
    const seq = ++seqRef.current;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const next = await call<ChangesView>(
        `/api/kerr/changes?${new URLSearchParams({ bot, thread, cwd, ...(from ? { from } : { whole: "1" }) })}`,
        { signal: ctrl.signal },
      );
      if (seq !== seqRef.current || ctrl.signal.aborted) return;
      rememberChanges(cacheKey, next);
      setView(next);
      setError(null);
    } catch (e) {
      if (seq !== seqRef.current || ctrl.signal.aborted) return;
      setView(null);
      setError((e as { status?: number }).status === 404 ? NO_CHECKPOINT : (e as Error).message);
    }
  }, [bot, thread, cwd, from, turns, hasRows, session.state, cacheKey, cachePrefix]);

  const reload = useCallback(() => load(true), [load]);

  useEffect(() => {
    void load(false);
    return () => { abortRef.current?.abort(); };
  }, [load]);
  return { view, error: error === NO_CHECKPOINT ? noCheckpointMessage(git) : error, from, setFrom, reload };
}

/** The +N -M counter for the session bar. Nothing when there is nothing to review. */
export function DiffCounter({ changes, onOpen }: { changes: ChangesState; onOpen: () => void }) {
  const filesList = changes.view?.files;
  const stats = useMemo(() => (filesList && filesList.length ? diffStats(filesList) : null), [filesList]);
  if (!stats) return null;
  const { added, removed, files } = stats;
  return (
    <button className="diff-counter" onClick={onOpen} title={`${files} ${files === 1 ? "file" : "files"} changed this session. Open the diff.`}>
      <span className="add">+{added}</span> <span className="del">-{removed}</span>
    </button>
  );
}

type Mode = "unified" | "split";
const MODE_KEY = "kerr.diffMode";
const readMode = (): Mode => { try { return localStorage.getItem(MODE_KEY) === "split" ? "split" : "unified"; } catch { return "unified"; } };

export function Changes({ session, changes, full = false, onToggleFull }: { session: Session; changes: ChangesState; full?: boolean; onToggleFull?: () => void }) {
  const [mode, setModeState] = useState<Mode>(readMode);
  const modeSeg = useElasticPill<HTMLDivElement>(mode);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [comments, setComments] = useState<LineComment[]>([]);
  const [editing, setEditing] = useState<{ path: string; line: NumberedLine } | null>(null);
  const [draft, setDraft] = useState("");
  const [review, setReview] = useState<DiffReview | null>(null);
  const [reviewErr, setReviewErr] = useState<string | null>(null);
  const [verifyState, setVerifyState] = useState<{ ok: boolean; status?: "passed" | "failed" | "skipped"; command: string; durationMs: number; errorCount: number; errors: string[]; skipped?: string } | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState(false);
  /** Files you kept: reviewed and folded away. Nothing is written; keeping is the default. */
  const [kept, setKept] = useState<Set<string>>(() => new Set());
  const [proofs, setProofs] = useState<Record<string, Proof>>(() => readProofs(session.threadId));
  const { view, error, from, setFrom, reload } = changes;
  const { cwd, profileId: bot, threadId } = session;
  const stats = useMemo(() => (view ? diffStats(view.files) : { added: 0, removed: 0, files: 0 }), [view]);
  const verifyFingerprint = `${cwd ?? ""}\0${threadId}\0${view?.from ?? ""}\0${view?.checkpoints[0]?.hash ?? ""}\0${stats.files}\0${stats.added}\0${stats.removed}`;
  useEffect(() => {
    setVerifyState(null);
  }, [verifyFingerprint]);
  const fileStatsMap = useMemo(() => {
    const map = new Map<string, { added: number; removed: number }>();
    if (!view) return map;
    for (const f of view.files) map.set(f.path, diffStats([f]));
    return map;
  }, [view]);
  const commentsByLoc = useMemo(() => {
    const map = new Map<string, LineComment[]>();
    for (const c of comments) {
      const k = `${c.path}\0${c.side}\0${c.line}`;
      const list = map.get(k);
      if (list) list.push(c);
      else map.set(k, [c]);
    }
    return map;
  }, [comments]);

  const setMode = (next: Mode) => { setModeState(next); try { localStorage.setItem(MODE_KEY, next); } catch { /* per view only */ } };

  if (!cwd) return <p className="quiet">The diff works for sessions in a project folder. This one runs in the Kerr workspace folder.</p>;
  if (error) return <p className="quiet" role="status">{error}</p>;
  if (!view) return <p className="quiet">Reading changes</p>;

  const reject = async (hunk: string) => {
    if (!view.from) return;
    setBusy(hunk);
    try {
      await call("/api/kerr/changes/reject", { method: "POST", body: JSON.stringify({ bot, cwd, from: view.from, hunk }) });
    } catch (e) {
      const status = (e as { status?: number }).status;
      setNote(status === 409 || status === 404 ? "That hunk changed again since it was listed, so nothing was reverted. Refreshed." : (e as Error).message);
    } finally {
      setBusy(null);
      await reload();
    }
  };

  /** Reject every hunk of one file. Bottom-up, so each earlier hunk's header (and so its id) is unchanged when it is
   * reached. Stops at the first hunk that no longer applies, and says how far it got. */
  const rejectFile = async (path: string) => {
    const file = view.files.find((f) => f.path === path);
    if (!file || !view.from) return;
    setBusy(`file:${path}`);
    let done = 0;
    try {
      for (const hunk of [...file.hunks].reverse()) {
        await call("/api/kerr/changes/reject", { method: "POST", body: JSON.stringify({ bot, cwd, from: view.from, hunk: hunk.id }) });
        done++;
      }
      setNote(`Rejected ${path}: ${done} ${done === 1 ? "change" : "changes"} undone.`);
    } catch (e) {
      const status = (e as { status?: number }).status;
      setNote(status === 409 || status === 404 ? `${path} changed again since it was listed; ${done} of ${file.hunks.length} changes were undone. Refreshed.` : (e as Error).message);
    } finally {
      setBusy(null);
      await reload();
    }
  };

  const restore = async (hash: string) => {
    setBusy(hash);
    try {
      await call("/api/kerr/changes/restore", { method: "POST", body: JSON.stringify({ bot, cwd, hash }) });
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(null);
      await reload();
    }
  };

  const sendComments = async () => {
    setBusy("comments");
    try {
      await send(bot, threadId, commentMessage(comments));
      setComments([]);
      setNote("Comments sent. The agent is revising.");
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const runCouncilReview = async () => {
    setBusy("council");
    setReviewErr(null);
    try {
      const result = await call<DiffReview>("/api/kerr/changes/review", {
        method: "POST",
        body: JSON.stringify({ bot, cwd, thread: threadId, ...(view.from ? { from: view.from } : {}) }),
      }, 90_000);
      setReview(result);
    } catch (e) {
      setReviewErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const applyFindingFix = async (finding: DiffFinding) => {
    setBusy(finding.id);
    try {
      await send(bot, threadId, `Council review finding (${finding.severity.toUpperCase()} · ${finding.file}${finding.line ? `:${finding.line}` : ""}): ${finding.title}\n\n${finding.fixPrompt}`);
      setNote(`Sent fix request for "${finding.title}" to the agent.`);
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const lineNo = (line: NumberedLine) => line.newNo ?? line.oldNo ?? 0;
  const sideOf = (line: NumberedLine): LineComment["side"] => (line.kind === "del" ? "old" : "new");
  const commentsAt = (path: string, line: NumberedLine) => commentsByLoc.get(`${path}\0${sideOf(line)}\0${lineNo(line)}`) ?? [];
  const pick = (path: string, line: NumberedLine | null) => { if (line) { setEditing({ path, line }); setDraft(""); } };
  const box = (path: string, line: NumberedLine | null) => {
    if (!line) return null;
    const here = commentsAt(path, line);
    const open = editing !== null && editing.path === path && lineNo(editing.line) === lineNo(line) && sideOf(editing.line) === sideOf(line);
    if (!here.length && !open) return null;
    return (
      <div className="line-comments">
        {here.map((c, i) => (
          <div key={i} className="line-comment"><span>{c.text}</span><button className="link" onClick={() => setComments((all) => all.filter((x) => x !== c))}>Remove</button></div>
        ))}
        {open && (
          <form onSubmit={(e) => {
            e.preventDefault();
            if (!draft.trim()) return;
            setComments((all) => [...all, { path, line: lineNo(line), side: sideOf(line), quote: line.text, text: draft.trim() }]);
            setEditing(null);
          }}>
            <textarea autoFocus rows={2} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Comment for the agent"
              onKeyDown={(e) => { if (e.key === "Escape") setEditing(null); if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) e.currentTarget.form?.requestSubmit(); }} />
            <div className="row"><button type="button" className="ghost" onClick={() => setEditing(null)}>Cancel</button><button className="primary small" disabled={!draft.trim()}>Add comment</button></div>
          </form>
        )}
      </div>
    );
  };

  const deleted = (line: NumberedLine | null) => (line && line.kind === "del" ? line : null);

  const runDiffVerify = async () => {
    setBusy("verify");
    try {
      const res = await call<{ ok: boolean; status?: "passed" | "failed" | "skipped"; command: string; durationMs: number; errorCount: number; errors: string[]; skipped?: string }>(
        "/api/kerr/verify",
        { method: "POST", body: JSON.stringify({ cwd }) },
        30_000,
      );
      setVerifyState(res);
    } catch (e) {
      setNote(`Verify failed: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={`changes${full ? " full" : ""}`}>
      <div className="changes-head">
        <select value={from ?? view.from ?? ""} onChange={(event) => setFrom(event.target.value || null)} aria-label="Compare against checkpoint">
          {view.checkpoints.map((c, i) => (
            <option key={c.hash} value={c.hash}>{i === view.checkpoints.length - 1 ? "Whole session" : i === 0 ? "Since last turn" : `Since turn ${view.checkpoints.length - i}`} · {new Date(c.at).toLocaleTimeString()}</option>
          ))}
        </select>
        <span className="diff-counter static"><span className="add">+{stats.added}</span> <span className="del">-{stats.removed}</span> · {stats.files} {stats.files === 1 ? "file" : "files"}</span>
        <button className="ghost" data-testid="diff-verify-btn" disabled={busy !== null} onClick={() => void runDiffVerify()} title="Run deterministic typecheck/lint before reviewing raw diff lines">
          {busy === "verify"
            ? "Verifying…"
            : verifyState
              ? (verifyState.status === "skipped" || verifyState.skipped
                ? `Skipped: ${verifyState.skipped || "no verifier"}`
                : verifyState.ok
                  ? `✓ ${verifyState.command} (${(verifyState.durationMs / 1000).toFixed(1)}s)`
                  : `✗ ${verifyState.command} (${verifyState.errorCount} error${verifyState.errorCount === 1 ? "" : "s"})`)
              : "Verify build"}
        </button>
        {view.files.length > 0 && (
          <button className="ghost" disabled={busy !== null} onClick={() => void runCouncilReview()} title="Run up to 3 models in parallel to review this diff for bugs, security, and edge cases">
            {busy === "council" ? "Reviewing…" : "Council review"}
          </button>
        )}
        <div ref={modeSeg.containerRef} className="segmented elastic-host" role="radiogroup" aria-label="Diff layout">
          <i ref={modeSeg.pillRef} className="elastic-pill" aria-hidden />
          <button role="radio" aria-checked={mode === "unified"} className={mode === "unified" ? "on" : ""} onClick={() => setMode("unified")}>Unified</button>
          <button role="radio" aria-checked={mode === "split"} className={mode === "split" ? "on" : ""} onClick={() => setMode("split")}>Split</button>
        </div>
        {view.checkpoints.length > 0 && view.files.length > 0 && (confirmUndo ? (
          <span className="restore-confirm inline">
            <span>Put the folder back to before this session?</span>
            <button className="primary small" disabled={busy !== null} onClick={() => { setConfirmUndo(false); void restore(view.checkpoints.at(-1)!.hash); }}>Yes, undo</button>
            <button className="ghost small" onClick={() => setConfirmUndo(false)}>Cancel</button>
          </span>
        ) : (
          <button className="ghost danger" disabled={busy !== null} onClick={() => setConfirmUndo(true)} title="Restore every file to how it was before this session started. A recovery checkpoint is taken first.">
            {busy === view.checkpoints.at(-1)?.hash ? "Undoing" : "Undo this session"}
          </button>
        ))}
        {onToggleFull && <button className="ghost" onClick={onToggleFull} title={full ? "Back to the session" : "Review in the whole window"}>{full ? "Close" : "Expand"}</button>}
      </div>
      {verifyState && !verifyState.skipped && (
        <div className={`diff-verify-strip mono ${verifyState.ok ? "ok" : "err"}`} data-testid="diff-verify-strip">
          <div className="tt-verify-head">
            <span>
              {verifyState.ok
                ? `✓ Validation passed: ${verifyState.command} (${(verifyState.durationMs / 1000).toFixed(2)}s)`
                : `✗ Validation failed: ${verifyState.command} (${verifyState.errorCount} error${verifyState.errorCount === 1 ? "" : "s"})`}
            </span>
            {!verifyState.ok && (
              <button
                type="button"
                className="ghost small"
                onClick={() => void send(bot, threadId, `Fix these ${verifyState.command} verification errors:\n\n${verifyState.errors.join("\n")}`)}
              >
                Send errors to agent
              </button>
            )}
          </div>
          {!verifyState.ok && verifyState.errors.length > 0 && <pre>{verifyState.errors.join("\n")}</pre>}
        </div>
      )}
      {note && <p className="quiet">{note}</p>}
      {reviewErr && <p className="error" role="alert">{reviewErr}</p>}
      {review && (
        <section className="council-review-box" aria-label="Multi-model council diff review">
          <div className="council-review-head">
            <strong>Council review · {review.models.join(", ") || "No models"}</strong>
            <span className="quiet">{(review.elapsedMs / 1000).toFixed(1)}s{review.truncated ? " · diff truncated" : ""}</span>
            <button className="ghost small" onClick={() => setReview(null)}>Dismiss</button>
          </div>
          {review.findings.length === 0 ? (
            <p className="quiet">No high-signal bugs, security issues, or edge cases flagged across {review.models.length} {review.models.length === 1 ? "model" : "models"}.</p>
          ) : (
            <ul className="council-findings">
              {review.findings.map((f) => (
                <li key={f.id} className={`council-finding sev-${f.severity}`}>
                  <div className="cf-top">
                    <span className={`cf-sev ${f.severity}`}>{f.severity}</span>
                    <strong>{f.title}</strong>
                    <code className="cf-loc">{f.file}{f.line ? `:${f.line}` : ""}</code>
                    <span className="quiet">{f.reviewer} · {f.lens}</span>
                  </div>
                  <p>{f.detail}</p>
                  <button className="ghost small" disabled={busy !== null} onClick={() => void applyFindingFix(f)}>
                    {busy === f.id ? "Sending…" : "Fix this"}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {comments.length > 0 && (
        <div className="comment-bar">
          <span>{comments.length} {comments.length === 1 ? "comment" : "comments"} for the agent</span>
          <button
            className="ghost"
            onClick={() => {
              const snapshot = [...comments];
              setComments([]);
              undoable(`Discarded ${snapshot.length} diff ${snapshot.length === 1 ? "comment" : "comments"}`, {
                undo: () => setComments(snapshot),
              });
            }}
          >
            Discard
          </button>
          <button className="primary small" disabled={busy !== null} onClick={() => void sendComments()}>{busy === "comments" ? "Sending" : "Send to agent"}</button>
        </div>
      )}
      {view.files.length === 0 && <p className="quiet">No changes since this checkpoint.</p>}
      {view.files.map((file) => {
        const fStats = fileStatsMap.get(file.path) ?? { added: 0, removed: 0 };
        const total = fStats.added + fStats.removed;
        const pips = 5;
        const addPips = total > 0 ? Math.min(pips, Math.round((fStats.added / total) * pips)) : 0;
        const delPips = total > 0 ? Math.min(pips - addPips, Math.max(fStats.removed > 0 && addPips < pips ? 1 : 0, Math.round((fStats.removed / total) * pips))) : 0;
        const isKept = kept.has(file.path);
        const isClosed = Boolean(collapsed[file.path]) || (isKept && collapsed[file.path] !== false);
        return (
        <section key={file.path} className={`file${isKept ? " kept" : ""}`}>
          <span className="file-actions">
            {!file.binary && cwd && <ProofControl file={file} cwd={cwd} threadId={threadId} proofs={proofs} onSaved={setProofs} />}
            {isKept
              ? <span className="file-kept" title="You reviewed and kept this file">Kept</span>
              : <button type="button" className="ghost small" disabled={busy !== null} onClick={() => { setKept((s) => new Set(s).add(file.path)); setCollapsed((prev) => { const next = { ...prev }; delete next[file.path]; return next; }); }}>Keep</button>}
            <button type="button" className="ghost small danger" disabled={busy !== null || file.binary} title={file.binary ? "Binary file: use Undo this session or a checkpoint restore" : "Undo every change in this file"}
              onClick={() => void rejectFile(file.path)}>{busy === `file:${file.path}` ? "Rejecting" : "Reject file"}</button>
          </span>
          <button
            type="button"
            className="file-toggle"
            aria-expanded={!isClosed}
            onClick={() => setCollapsed((prev) => ({ ...prev, [file.path]: !prev[file.path] }))}
          >
            <span className="file-chev" aria-hidden>▾</span>
            <span className={`badge ${file.status}`}>{file.status[0]!.toUpperCase()}</span>
            <span className="file-path">{file.path}</span>
            {total > 0 && (
              <span className="file-diff-stat" aria-label={`+${fStats.added} added, -${fStats.removed} removed`}>
                <span className="add">+{fStats.added}</span>
                <span className="del">-{fStats.removed}</span>
                <span className="diff-pips" aria-hidden>
                  {Array.from({ length: pips }, (_, idx) => (
                    <i key={idx} className={idx < addPips ? "add" : idx < addPips + delPips ? "del" : ""} />
                  ))}
                </span>
              </span>
            )}
          </button>
          {!isClosed && file.binary && <p className="quiet">Binary file. Use restore to undo it.</p>}
          {!isClosed && file.hunks.map((hunk) => (
            <div key={hunk.id} className="hunk">
              <div className="hunk-bar">
                <code>{hunk.header}</code>
                <button className="ghost" disabled={busy !== null} onClick={() => void reject(hunk.id)}>{busy === hunk.id ? "Rejecting" : "Reject"}</button>
              </div>
              <table className={`diff ${mode}`}>
                <tbody>
                  {mode === "unified" ? numberLines(hunk).map((line, i) => {
                    const commentBox = box(file.path, line);
                    return (
                      <Fragment key={i}>
                        <tr className={line.kind} onClick={() => pick(file.path, line)} title="Comment on this line">
                          <td className="ln">{line.kind === "add" ? "" : line.oldNo}</td>
                          <td className="ln">{line.kind === "del" ? "" : line.newNo}</td>
                          <td className="code"><span className="sign">{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}</span>{line.text}</td>
                        </tr>
                        {commentBox && <tr className="comment-row"><td colSpan={3}>{commentBox}</td></tr>}
                      </Fragment>
                    );
                  }) : splitRows(hunk).map((row, i) => {
                    const leftBox = box(file.path, deleted(row.left));
                    const rightBox = box(file.path, row.right);
                    return (
                      <Fragment key={i}>
                        <tr>
                          <td className="ln">{row.left?.oldNo ?? ""}</td>
                          <td className={`code half ${row.left?.kind === "del" ? "del" : row.left ? "ctx" : "empty"}`} onClick={() => pick(file.path, deleted(row.left))}>{row.left?.text ?? ""}</td>
                          <td className="ln">{row.right?.newNo ?? ""}</td>
                          <td className={`code half ${row.right?.kind === "add" ? "add" : row.right ? "ctx" : "empty"}`} onClick={() => pick(file.path, row.right)}>{row.right?.text ?? ""}</td>
                        </tr>
                        {(leftBox || rightBox) && (
                          <tr className="comment-row"><td colSpan={4}>{leftBox}{rightBox}</td></tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
        </section>
        );
      })}
      {view.from && (
        confirmRestore ? (
          <div className="restore-confirm">
            <span>Restore folder to this checkpoint?</span>
            <button
              className="primary small"
              disabled={busy !== null}
              onClick={() => { setConfirmRestore(false); void restore(view.from!); }}
            >
              {busy === view.from ? "Restoring…" : "Yes, restore"}
            </button>
            <button className="ghost small" onClick={() => setConfirmRestore(false)}>Cancel</button>
          </div>
        ) : (
          <button className="ghost danger" disabled={busy !== null} onClick={() => setConfirmRestore(true)}>
            {busy === view.from ? "Restoring" : "Restore folder to this checkpoint"}
          </button>
        )
      )}
    </div>
  );
}
