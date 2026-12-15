// The mini HUD (#hud): a small always-on-top window with the agents on a ring, lit while they work, and what waits on
// you with Allow and Deny. Risky asks are left for the main window, where the blast radius and hold-to-allow are.
// Pop-out panels (#panel=...&thread=...): one of a session's panels in its own window, for a second monitor.
import { useEffect, useMemo, useState } from "react";
import { connect, latestTodos, openSession, respond, useKerr, type Row, type Session } from "./client";
import { Changes, useChanges } from "./Changes";
import { Empty, Skeleton } from "./EmptyState";
import { blastRadius } from "./features";
import { FilesTree, FileView } from "./FilesPane";
import { PlanBoard } from "./FeatureViews";
import { PreviewPane } from "./PreviewPane";
import { TerminalPanel } from "./Terminal";
import { UsagePane, useThreadUsage } from "./UsagePane";
import { isRiskyAsk, latestStep } from "./liveliness";
import { signatureColor } from "./model-signature";

const openMain = (threadId: string) => void window.ogb?.kerrWin?.openThread(threadId);

export function Hud() {
  useEffect(() => connect(), []);
  useEffect(() => { document.documentElement.classList.add("hud-page"); }, []);
  const sessions = useKerr((s) => s.sessions);
  const profiles = useKerr((s) => s.profiles);
  const rows = useKerr((s) => s.rows);
  const live = useKerr((s) => s.live);
  const connected = useKerr((s) => s.connected);
  const waiting = sessions.filter((s) => s.state === "needs-you");
  const running = sessions.filter((s) => s.state === "running");
  useEffect(() => { for (const s of [...waiting, ...running].slice(0, 8)) if (!rows[s.threadId]) void openSession(s.threadId).catch(() => undefined); }, [waiting.map((s) => s.threadId).join(), running.map((s) => s.threadId).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const agents = profiles.slice(0, 12);
  return (
    <div className="hud">
      <header className="hud-head">
        <span className={`hud-conn${connected ? " on" : ""}`} aria-label={connected ? "Connected" : "Offline"} />
        <strong>KERR</strong>
        <span className="quiet">{running.length} working · {waiting.length} waiting</span>
        <button className="hud-x" aria-label="Close the HUD" onClick={() => void window.ogb?.kerrWin?.close()}>×</button>
      </header>
      <svg className="hud-ring" viewBox="-60 -60 120 120" aria-hidden>
        <circle r="44" className="hud-orbit" />
        <circle r="13" className="hud-core" />
        {agents.map((p, i) => {
          const a = (i / Math.max(1, agents.length)) * Math.PI * 2 - Math.PI / 2;
          const busy = running.some((s) => s.profileId === p.id);
          const needs = waiting.some((s) => s.profileId === p.id);
          return (
            <g key={p.id} transform={`translate(${Math.cos(a) * 44} ${Math.sin(a) * 44})`} className={needs ? "needs" : busy ? "busy" : ""}>
              {(busy || needs) && <line x1={0} y1={0} x2={-Math.cos(a) * 31} y2={-Math.sin(a) * 31} className="hud-link" />}
              <circle r={needs ? 5.5 : busy ? 5 : 3.5} style={{ fill: busy && !needs ? signatureColor(p.model, 62) : undefined }} />
            </g>
          );
        })}
      </svg>
      <div className="hud-list">
        {waiting.map((s) => <HudAsk key={s.threadId} session={s} rows={rows[s.threadId]} />)}
        {running.map((s) => (
          <button key={s.threadId} className="hud-row" onClick={() => openMain(s.threadId)}>
            <i className="state running" aria-hidden /><span>{s.title || "Session"}</span><small>{latestStep(s, rows[s.threadId], Boolean(live[s.threadId])) || "working"}</small>
          </button>
        ))}
        {!waiting.length && !running.length && <p className="quiet hud-quiet">All quiet.</p>}
      </div>
    </div>
  );
}

function HudAsk({ session, rows }: { session: Session; rows: Row[] | undefined }) {
  const ask = rows?.slice().reverse().find((r): r is Extract<Row, { kind: "ask" }> => r.kind === "ask" && !r.resolved);
  const [busy, setBusy] = useState(false);
  const act = (behavior: "allow" | "deny") => { setBusy(true); void respond(session.profileId, session.threadId, ask!.requestId, behavior).finally(() => setBusy(false)); };
  const risky = ask && !ask.question && (isRiskyAsk(ask.tool, ask.summary) || blastRadius(ask.tool, ask.summary, session.cwd).risk === "high");
  return (
    <div className="hud-ask">
      <button className="hud-row" onClick={() => openMain(session.threadId)}><i className="state needs-you" aria-hidden /><span>{session.title || "Session"}</span><small>{ask ? (ask.question ? "has a question" : `wants ${ask.tool}`) : "needs you"}</small></button>
      {ask && !ask.question && (
        <div className="hud-actions">
          {risky ? <button className="ghost small" onClick={() => openMain(session.threadId)}>Review in Kerr</button> : <button className="primary small" disabled={busy} onClick={() => act("allow")}>Allow</button>}
          <button className="ghost small" disabled={busy} onClick={() => act("deny")}>Deny</button>
        </div>
      )}
    </div>
  );
}

// ---------- pop-out panels ----------

export function Popout() {
  const params = useMemo(() => new URLSearchParams(location.hash.slice(1)), []);
  const tab = params.get("panel") ?? "changes";
  const threadId = params.get("thread") ?? "";
  useEffect(() => connect(), []);
  useEffect(() => { void openSession(threadId).catch(() => undefined); document.documentElement.classList.add("popout-page"); }, [threadId]);
  const session = useKerr((s) => s.sessions.find((x) => x.threadId === threadId));
  const loaded = useKerr((s) => s.loaded);
  useEffect(() => { if (session) document.title = `${session.title || "Session"} · ${tab} · Kerr`; }, [session, tab]);
  if (!session) return loaded ? <Empty title="Session not found">It may have been deleted.</Empty> : <Skeleton label="Loading the session" block lines={4} />;
  return (
    <div className="popout">
      <header className="popout-head"><strong>{session.title || "Session"}</strong><span className="quiet">{tab}</span></header>
      <div className="popout-body"><PopoutBody tab={tab} session={session} /></div>
    </div>
  );
}

function PopoutBody({ tab, session }: { tab: string; session: Session }) {
  const changes = useChanges(session);
  const rows = useKerr((s) => s.rows[session.threadId]);
  const usage = useThreadUsage(session.threadId, rows?.length ?? 0);
  const [url, setUrl] = useState<string | null>(null);
  const [file, setFile] = useState<string | null>(null);
  if (tab === "changes") return <Changes session={session} changes={changes} full />;
  if (tab === "preview") return <PreviewPane url={url} setUrl={setUrl} suggested={[]} />;
  if (tab === "plan") return rows && latestTodos(rows) ? <PlanBoard rows={rows} /> : <Empty title="No plan yet">The agent's to-do list shows here once it writes one.</Empty>;
  if (tab === "usage") return <UsagePane session={session} rows={rows ?? []} agent="Agent" usage={usage} />;
  if (tab === "terminal") return session.cwd ? <TerminalPanel cwd={session.cwd} onClose={() => window.close()} /> : <Empty title="No folder">This session has no folder to open a terminal in.</Empty>;
  if (tab === "files") return session.cwd ? (
    <div className="popout-files">
      <FilesTree cwd={session.cwd} current={file} onOpen={setFile} />
      {file && <FileView cwd={session.cwd} path={file} onPick={setFile} onClose={() => setFile(null)} />}
    </div>
  ) : <Empty title="No folder">This session has no folder.</Empty>;
  return null;
}
