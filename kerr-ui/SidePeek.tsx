// Dual-Agent Side Peek: monitor, approve, steer, or swap with a second running session right inside the workspace pane.
import { useEffect, useRef, useState } from "react";
import { interrupt, openSession, respond, send, useKerr, useKerrLive, type Profile, type Row, type Session } from "./client";
import { isRiskyAsk } from "./liveliness";
import { SteerForm } from "./SteerForm";
import { toast } from "./Toasts";

export function SidePeek({
  currentThreadId,
  peekThreadId,
  sessions,
  profiles,
  onPick,
  onSwap,
}: {
  currentThreadId: string;
  peekThreadId: string | null;
  sessions: readonly Session[];
  profiles: readonly Profile[];
  onPick: (threadId: string | null) => void;
  onSwap: (threadId: string) => void;
}) {
  const candidates = sessions
    .filter((s) => s.threadId !== currentThreadId)
    .sort((a, b) => {
      const rank = (st: Session["state"]) => (st === "needs-you" ? 0 : st === "running" ? 1 : st === "failed" ? 2 : 3);
      return rank(a.state) - rank(b.state) || b.updatedAt - a.updatedAt;
    });

  const target = (peekThreadId ? candidates.find((s) => s.threadId === peekThreadId) : null) ?? candidates[0] ?? null;
  const rows = useKerr((s) => (target ? s.rows[target.threadId] : undefined));
  const live = useKerrLive(target?.threadId);
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (target && !rows) void openSession(target.threadId).catch(() => undefined);
  }, [target, rows]);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [rows?.length, live]);

  if (!target) {
    return (
      <div className="side-peek-empty">
        <p className="quiet">No other sessions yet. Start a second Code session to monitor two agents side-by-side.</p>
      </div>
    );
  }

  const profile = profiles.find((p) => p.id === target.profileId);
  const recentRows = (rows ?? []).filter((r) => r.kind === "user" || r.kind === "agent" || r.kind === "tool" || r.kind === "ask").slice(-10);
  const pendingAsk = [...(rows ?? [])].reverse().find(
    (r): r is Extract<Row, { kind: "ask" }> => r.kind === "ask" && !r.resolved && !r.question,
  );
  const risky = pendingAsk ? isRiskyAsk(pendingAsk.tool, pendingAsk.summary) : false;

  const answerAsk = async (behavior: "allow" | "deny") => {
    if (!pendingAsk) return;
    setBusy(true);
    try {
      await respond(target.profileId, target.threadId, pendingAsk.requestId, behavior);
      toast(behavior === "allow" ? `Allowed ${pendingAsk.tool} in "${target.title}"` : `Denied ${pendingAsk.tool}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="side-peek">
      <div className="side-peek-bar">
        <select
          aria-label="Choose session to monitor in Side Peek"
          value={target.threadId}
          onChange={(e) => onPick(e.target.value)}
        >
          {candidates.slice(0, 20).map((s) => (
            <option key={s.threadId} value={s.threadId}>
              {s.state === "running" ? "● " : s.state === "needs-you" ? "◎ " : ""}
              {s.title || "Session"}
            </option>
          ))}
        </select>
        <button type="button" className="ghost small" title="Swap primary and peeked sessions" onClick={() => onSwap(target.threadId)}>
          Swap ⇄
        </button>
      </div>

      <div className="side-peek-meta">
        <span className={`side-peek-state ${target.state}`}>
          <i className={`state ${target.state}`} aria-hidden />
          {target.state === "needs-you" ? "Needs you" : target.state}
        </span>
        <span className="quiet">{profile?.name ?? "Agent"}</span>
        {target.state === "running" && (
          <button
            type="button"
            className="ghost small danger-inline"
            onClick={() => void interrupt(target.profileId, target.threadId).catch(() => undefined)}
          >
            Stop
          </button>
        )}
      </div>

      {pendingAsk && (
        <div className={`inbox-inline-ask${risky ? " risky" : ""}`}>
          <div className="inbox-inline-head">
            <span>Allow <strong>{pendingAsk.tool}</strong>?</span>
            <span className={`inbox-risk-pill${risky ? " risky" : ""}`}>{risky ? "Elevated risk" : "Local"}</span>
          </div>
          {pendingAsk.summary && <pre className="inbox-inline-cmd">{pendingAsk.summary.slice(0, 200)}</pre>}
          <div className="inbox-inline-actions">
            <button type="button" className="primary small" disabled={busy} onClick={() => void answerAsk("allow")}>Allow once</button>
            <button type="button" className="ghost small danger-inline" disabled={busy} onClick={() => void answerAsk("deny")}>Deny</button>
          </div>
        </div>
      )}

      <div className="side-peek-log" ref={logRef}>
        {recentRows.length === 0 && !live && <p className="quiet">No messages yet in this session.</p>}
        {recentRows.map((r) => {
          if (r.kind === "user") return <div key={r.id} className="peek-msg user"><b>You</b><p>{r.text}</p></div>;
          if (r.kind === "agent") return <div key={r.id} className="peek-msg agent"><b>{profile?.name ?? "Agent"}</b><p>{r.text.slice(0, 600)}{r.text.length > 600 ? "…" : ""}</p></div>;
          if (r.kind === "tool") return <div key={r.id} className="peek-tool"><i className={`state ${!r.tool.done ? "running" : r.tool.ok === false ? "failed" : "idle"}`} aria-hidden /><code>{r.tool.title}</code><span>{r.tool.summary || (r.tool.done ? "done" : "running")}</span></div>;
          return null;
        })}
        {live && (
          <div className="peek-msg agent live">
            <b>{profile?.name ?? "Agent"} · live</b>
            <p>{live}<span className="caret" aria-hidden /></p>
          </div>
        )}
      </div>

      <SteerForm
        placeholder={`Steer ${profile?.name ?? "agent"}…`}
        disabled={busy}
        onSend={async (text) => {
          try {
            await send(target.profileId, target.threadId, text);
          } catch (err) {
            toast(err instanceof Error ? err.message : String(err), { tone: "error" });
            throw err;
          }
        }}
      />
    </div>
  );
}
