// Built-in git in the session bar (Claude Code desktop and Codex app style): branch, Commit, Push, Open PR and the pull
// request's state with its checks. Pushing the repo's main branch asks first.
import { useCallback, useEffect, useRef, useState } from "react";
import { turnCount, useKerr, type Session } from "./client";

type GitStatus = { branch: string | null; upstream: string | null; ahead: number; behind: number; changed: number; defaultBranch: string | null; github: string | null };
export type PrSummary = { number: number; url: string; state: "open" | "merged" | "closed"; draft: boolean; checks: "passing" | "failing" | "pending" | "none" };

async function call<T>(path: string, init?: RequestInit, timeoutMs = 20_000): Promise<T> {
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
    if (!res.ok && res.status !== 409) throw new Error(typeof body?.error === "string" ? body.error : `${res.status}`);
    return body as T;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (outer) outer.removeEventListener("abort", onOuter);
  }
}

export const PR_LABEL = (pr: PrSummary) => `#${pr.number} ${pr.state === "open" ? (pr.draft ? "draft" : "open") : pr.state}${pr.state === "open" && pr.checks !== "none" ? ` · checks ${pr.checks}` : ""}`;

const GIT_CACHE_MS = 15_000;
const MAX_GIT_CACHE = 16;
const gitCache = new Map<string, { at: number; status: GitStatus | null; pr: PrSummary | null }>();

function rememberGit(cwd: string, status: GitStatus | null, pr: PrSummary | null): void {
  gitCache.delete(cwd);
  gitCache.set(cwd, { at: Date.now(), status, pr });
  if (gitCache.size > MAX_GIT_CACHE) gitCache.delete(gitCache.keys().next().value!);
}

export function GitBar({ session, onBranchChange }: { session: Session; onBranchChange?: (branch: { cwd: string; name: string } | null) => void }) {
  const cwd = session.cwd;
  const turns = useKerr((s) => turnCount(s.rows[session.threadId]));
  const [status, setStatus] = useState<GitStatus | null>(() => (cwd ? gitCache.get(cwd)?.status ?? null : null));
  const [pr, setPr] = useState<PrSummary | null>(() => (cwd ? gitCache.get(cwd)?.pr ?? null : null));
  const [panel, setPanel] = useState<null | "commit" | "pr" | "push-main">(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const prevTurnRef = useRef<{ threadId: string; turns: number }>({ threadId: session.threadId, turns });

  const load = useCallback(async (fresh = false) => {
    abortRef.current?.abort();
    if (!cwd) { setStatus(null); setPr(null); return; }
    const cached = gitCache.get(cwd);
    if (!fresh && cached && Date.now() - cached.at < GIT_CACHE_MS) {
      setStatus(cached.status);
      setPr(cached.pr);
      return;
    }
    if (cached) {
      setStatus(cached.status);
      setPr(cached.pr);
    }
    const seq = ++seqRef.current;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const out = await call<{ status: GitStatus | null; pr: PrSummary | null }>(
        `/api/kerr/git?cwd=${encodeURIComponent(cwd)}${fresh ? "&fresh=1" : ""}`,
        { signal: ctrl.signal },
      );
      if (seq !== seqRef.current || ctrl.signal.aborted) return;
      rememberGit(cwd, out.status, out.pr);
      setStatus(out.status);
      setPr(out.pr);
    } catch {
      if (seq === seqRef.current && !ctrl.signal.aborted) setStatus(null);
    }
  }, [cwd]);
  useEffect(() => {
    const prev = prevTurnRef.current;
    const turnFinished = prev.threadId === session.threadId && turns > prev.turns;
    prevTurnRef.current = { threadId: session.threadId, turns };
    void load(turnFinished);
    return () => { abortRef.current?.abort(); };
  }, [load, session.threadId, turns]);
  useEffect(() => { onBranchChange?.(cwd && status?.branch ? { cwd, name: status.branch } : null); }, [cwd, status?.branch, onBranchChange]);

  if (!cwd || !status?.branch) return null;
  const onMain = status.branch === (status.defaultBranch ?? "main");

  const act = async (path: string, body: Record<string, unknown>, done: (out: Record<string, unknown>) => string) => {
    setBusy(true);
    setNote(null);
    try {
      const out = await call<{ ok: boolean; reason?: string } & Record<string, unknown>>(path, { method: "POST", body: JSON.stringify({ cwd, ...body }) });
      setNote(out.ok ? done(out) : out.reason ?? "Did not work.");
      if (out.ok) setPanel(null);
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
      await load(true);
    }
  };

  return (
    <div className="git-bar">
      <div className="git-capsule">
        <span className="branch mono" title={status.upstream ? `Tracks ${status.upstream}` : "Not pushed yet"}>⑂ {status.branch}{status.ahead ? <b className="git-ahead"> ↑{status.ahead}</b> : ""}{status.behind ? <b className="git-behind"> ↓{status.behind}</b> : ""}</span>
        {status.changed > 0 && <button className="git-pill dirty" disabled={busy} onClick={() => { setMessage((m) => m || session.title); setPanel("commit"); }}>Commit · {status.changed}</button>}
        {(status.ahead > 0 || (!status.upstream && status.changed === 0)) && !onMain && <button className="git-pill" disabled={busy} onClick={() => void act("/api/kerr/git/push", {}, (o) => `Pushed ${String(o.branch)}`)}>Push</button>}
        {status.ahead > 0 && onMain && <button className="git-pill warn" disabled={busy} onClick={() => setPanel("push-main")}>Push</button>}
        {pr ? (
          <a className={`pr-chip ${pr.state} checks-${pr.checks}`} href={pr.url} target="_blank" rel="noreferrer">{PR_LABEL(pr)}</a>
        ) : status.github && !onMain ? (
          <button className="git-pill" disabled={busy} onClick={() => { setMessage(session.title); setPanel("pr"); }}>Open PR</button>
        ) : null}
      </div>
      {panel === "commit" && (
        <form className="git-pop" onSubmit={(e) => { e.preventDefault(); void act("/api/kerr/git/commit", { message }, (o) => `Committed ${String(o.hash)}`); }}>
          <div className="git-pop-head">
            <span className="eyebrow">Commit · {status.changed} {status.changed === 1 ? "file" : "files"}</span>
            <span className="quiet mono">{status.branch}</span>
          </div>
          <textarea autoFocus rows={3} aria-label="Commit message" value={message} onChange={(e) => setMessage(e.target.value)} />
          <div className="row">
            <span className="quiet mono git-chars">{message.trim().length} chars</span>
            <button type="button" className="ghost small" onClick={() => setPanel(null)}>Cancel</button>
            <button className="primary small" disabled={busy || !message.trim()}>Commit ↵</button>
          </div>
        </form>
      )}
      {panel === "pr" && (
        <form className="git-pop" onSubmit={(e) => { e.preventDefault(); void act("/api/kerr/git/pr", { title: message, body: `Opened from Kerr: ${session.title}` }, () => "Pull request opened"); }}>
          <div className="git-pop-head">
            <span className="eyebrow">Open Pull Request</span>
            <span className="quiet mono">→ {status.defaultBranch ?? "main"}</span>
          </div>
          <input autoFocus aria-label="Pull request title" value={message} onChange={(e) => setMessage(e.target.value)} />
          <p className="quiet">Pushes {status.branch} first if needed, then opens it against {status.defaultBranch ?? "main"}.</p>
          <div className="row"><button type="button" className="ghost small" onClick={() => setPanel(null)}>Cancel</button><button className="primary small" disabled={busy || !message.trim()}>Open PR</button></div>
        </form>
      )}
      {panel === "push-main" && (
        <div className="git-pop warn">
          <div className="git-pop-rail" aria-hidden />
          <p>Push {status.ahead} {status.ahead === 1 ? "commit" : "commits"} straight to <strong>{status.branch}</strong>, the repo's main branch?</p>
          <div className="row"><button className="ghost small" onClick={() => setPanel(null)}>Cancel</button><button className="primary small" disabled={busy} onClick={() => void act("/api/kerr/git/push", { allowDefault: true }, (o) => `Pushed ${String(o.branch)}`)}>Push to {status.branch}</button></div>
        </div>
      )}
      {note && <span className="quiet git-note">{note}</span>}
    </div>
  );
}
