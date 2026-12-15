// A phone-sized page of what needs you: open Kerr's address with #approvals on a phone's browser. Each blocked session
// shows its waiting asks with Allow and Deny; risky ones (delete, push, publish) can only be denied here and need the
// hold on the computer. It reaches the phone only where this server is reachable from it.
import { useEffect } from "react";
import { connect, latestTodos, openSession, respond, useKerr, type Row, type Session } from "./client";
import { isRiskyAsk } from "./liveliness";
import { Empty } from "./EmptyState";

export function PhoneApprovals() {
  useEffect(() => connect(), []);
  const connected = useKerr((s) => s.connected);
  const loaded = useKerr((s) => s.loaded);
  const error = useKerr((s) => s.error);
  const sessions = useKerr((s) => s.sessions);
  const profiles = useKerr((s) => s.profiles);
  const rows = useKerr((s) => s.rows);
  const waiting = sessions.filter((s) => s.state === "needs-you");
  useEffect(() => { for (const s of waiting) if (!rows[s.threadId]) void openSession(s.threadId); }, [waiting.map((s) => s.threadId).join(), rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const running = sessions.filter((s) => s.state === "running").length;
  return (
    <main className="phone">
      <header>
        <span className="brand-mark" aria-hidden />
        <h1>Kerr</h1>
        <span className="quiet">{connected ? `${running} running · ${waiting.length} need you` : loaded ? "Reconnecting…" : "Connecting…"}</span>
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      {!connected && !loaded ? (
        <Empty title="Connecting">Waiting for Kerr on your computer…</Empty>
      ) : !connected ? (
        <Empty title="Disconnected">Lost connection to Kerr. Check Tailscale or reopen after pairing.</Empty>
      ) : !waiting.length ? (
        <Empty title="All clear">Nothing needs you right now.</Empty>
      ) : null}
      {waiting.map((s) => <PhoneSession key={s.threadId} session={s} agent={profiles.find((p) => p.id === s.profileId)?.name ?? "Agent"} rows={rows[s.threadId] ?? []} />)}
    </main>
  );
}

function PhoneSession({ session, agent, rows }: { session: Session; agent: string; rows: readonly Row[] }) {
  const asks = rows.filter((r): r is Extract<Row, { kind: "ask" }> => r.kind === "ask" && !r.resolved);
  const todos = latestTodos([...rows]);
  return (
    <section className="phone-card">
      <h2>{session.title}</h2>
      <p className="quiet">{agent}{todos ? ` · ${todos.filter((t) => t.status === "completed").length} of ${todos.length} steps done` : ""}</p>
      {!asks.length && <p className="quiet">Loading what it needs…</p>}
      {asks.map((a) => {
        const risky = !a.question && isRiskyAsk(a.tool, a.summary);
        return (
          <div key={a.id} className="phone-ask">
            <strong>{a.question ? "Question" : `Allow ${a.tool}?`}</strong>
            {a.summary && <pre>{a.summary}</pre>}
            <div className="phone-actions">
              {a.question && a.choices.length
                ? a.choices.map((c) => <button key={c} onClick={() => void respond(session.profileId, session.threadId, a.requestId, "answer", { message: c })}>{c}</button>)
                : <>
                    {risky ? <span className="quiet">Risky: approve on the computer</span> : <button className="primary" onClick={() => void respond(session.profileId, session.threadId, a.requestId, "allow")}>Allow</button>}
                    <button onClick={() => void respond(session.profileId, session.threadId, a.requestId, "deny")}>Deny</button>
                  </>}
            </div>
          </div>
        );
      })}
    </section>
  );
}
