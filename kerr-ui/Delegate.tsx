// Delegation both ways (spec 7.3): a coding session asks an agent (the answer comes back into the session), and any
// session hands its work to a project's coding crew.
import { Hint } from "./UxPanels";
import { useDialog } from "./use-dialog";
import { useEffect, useState } from "react";
import type { Profile, Session, Row } from "./client";
import { askAgent, record } from "./chain";
import { loadCrews, NewJob, type Crew } from "./Crew";
import { loadProjects, type Project } from "./org-client";

export function AskAgentSheet({ session, profiles, onClose }: { session: Session; profiles: Profile[]; onClose: () => void }) {
  const others = profiles.filter((p) => p.id !== session.profileId);
  useDialog(onClose);
  const [agent, setAgent] = useState(others[0]?.id ?? "");
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="scrim" onMouseDown={onClose}>
      <form className="palette sheet" role="dialog" aria-modal="true" aria-label="Ask an agent" onMouseDown={(e) => e.stopPropagation()} onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          const target = profiles.find((p) => p.id === agent)!;
          await askAgent({ coder: session.profileId, codeThread: session.threadId, codeTitle: session.title, agent, agentName: target.name, question });
          onClose();
        } catch (failure) { setError((failure as Error).message); setBusy(false); }
      }}>
        <h2>Ask an agent <Hint>Sends a question up the chain of command: managers on the path are informed, and the answer comes back into this session.</Hint></h2>
        <p className="quiet">The request goes through the chain of command, so every manager on the way is informed. The answer comes back into this session.</p>
        <label>Agent
          <select value={agent} onChange={(e) => setAgent(e.target.value)}>
            {others.map((p) => <option key={p.id} value={p.id}>{p.name}{p.section ? ` · ${p.section}` : ""}</option>)}
          </select>
        </label>
        <label>Request<textarea autoFocus rows={4} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="For example: write the launch copy for this feature" /></label>
        {error && <p className="error">{error}</p>}
        <div className="sheet-actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy || !agent || !question.trim()}>{busy ? "Sending" : "Send"}</button>
        </div>
      </form>
    </div>
  );
}

/** Pick a project that has a crew, then the usual crew job form, prefilled from this session. */
export function HandToCrew({ session, rows, profiles, onClose, onStarted }: { session: Session; rows: Row[]; profiles: Profile[]; onClose: () => void; onStarted: (jobId: string) => void }) {
  const [crews, setCrews] = useState<Record<string, Crew> | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [pick, setPick] = useState<Project | null>(null);
  useDialog(onClose, !(pick && crews?.[pick.path]));
  useEffect(() => {
    loadCrews().then(setCrews, () => setCrews({}));
    loadProjects([]).then(setProjects, () => undefined);
  }, []);
  const withCrew = projects.filter((p) => crews?.[p.path]);
  const last = [...rows].reverse().find((r): r is Extract<Row, { kind: "user" | "agent" }> => r.kind === "agent" || r.kind === "user");
  if (pick && crews?.[pick.path]) {
    const crew = crews[pick.path]!;
    return <NewJob repo={pick.path} name={pick.name} crew={crew} profiles={profiles} onClose={onClose}
      onStarted={(id) => { void record({ from: session.profileId, to: crew.lead, thread: session.threadId, kind: "to-code", note: `${session.title} → crew job in ${pick.name}` }).catch(() => undefined); onStarted(id); }}
      initialTitle={session.title} initialRequest={last ? `From ${profiles.find((p) => p.id === session.profileId)?.name ?? "an agent"}'s thread "${session.title}":\n\n${last.text}` : ""} />;
  }
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="palette sheet" role="dialog" aria-modal="true" aria-label="Hand to a coding crew" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Hand to a coding crew <Hint>A lead splits the job into parts. Each part is written by one agent in its own copy of the repo and reviewed by another, then the parts are merged for your final review. Cost: roughly two sessions per part plus the lead, and nothing starts until you approve the split.</Hint></h2>
        {crews === null ? <p className="quiet">Loading projects</p> : withCrew.length === 0 ? (
          <p className="quiet">No project has a crew yet. In the Code tab, use Team on a project first.</p>
        ) : (
          <ul className="list compact">{withCrew.map((p) => <li key={p.path}><button onClick={() => setPick(p)}><strong>{p.name}</strong> <span className="mono quiet">{p.path}</span></button></li>)}</ul>
        )}
        <div className="sheet-actions"><button type="button" onClick={onClose}>Cancel</button></div>
      </div>
    </div>
  );
}
