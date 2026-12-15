// Side chat drawer (Ctrl+;): ask about the session without adding to it. One side thread per session, remembered.
// Supplies verbatim active owner decisions (scope, cancellations, constraints) even after 8+ newer messages or compressions,
// and lets the owner inspect active decisions directly inside the drawer (Proposal 09).
import { useEffect, useMemo, useRef, useState } from "react";
import { formatIntentBlock, type IntentRecord } from "../shared/intent-ledger";
import { createSession, openSession, send, useKerr, useKerrLive, type Profile, type Row, type Session } from "./client";
import { collectSideDecisions, SIDE_PREFIX, sidePrompt } from "./side-chat";

const KEY = "kerr.sideChats";
const EMPTY_ROWS: readonly Row[] = [];
let sideMapCache: Record<string, string> | null = null;
let sideStorageBound = false;
const readMap = (): Record<string, string> => {
  if (!sideStorageBound && typeof window !== "undefined") {
    sideStorageBound = true;
    window.addEventListener("storage", (e) => { if (e.key === null || e.key === KEY) sideMapCache = null; });
  }
  if (sideMapCache) return sideMapCache;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    sideMapCache = raw && typeof raw === "object" ? (raw as Record<string, string>) : {};
  } catch { sideMapCache = {}; }
  return sideMapCache;
};
const remember = (main: string, side: string) => {
  const next = { ...readMap(), [main]: side };
  sideMapCache = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* this window only */ }
};

export function SideChat({ session, profile, onClose }: { session: Session; profile?: Profile; onClose: () => void }) {
  const [sideId, setSideId] = useState<string | null>(() => readMap()[session.threadId] ?? null);
  const mainRows = useKerr((s) => s.rows[session.threadId]) ?? EMPTY_ROWS;
  const rows = useKerr((s) => (sideId ? s.rows[sideId] : undefined));
  const live = useKerrLive(sideId);
  const [persisted, setPersisted] = useState<IntentRecord[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastSentDecisionVer = useRef(0);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let active = true;
    fetch(`/api/kerr/decisions?threadId=${encodeURIComponent(session.threadId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { records?: IntentRecord[] } | null) => {
        if (active && Array.isArray(body?.records)) setPersisted(body.records);
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [session.threadId, mainRows.length]);

  const activeDecisions = useMemo(
    () => collectSideDecisions(mainRows, persisted, session.threadId).filter((rec) => rec.active),
    [mainRows, persisted, session.threadId],
  );

  useEffect(() => { if (sideId) void openSession(sideId).catch(() => { setSideId(null); }); }, [sideId]);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [rows?.length, live]);
  useEffect(() => { input.current?.focus(); }, []);

  const ask = async () => {
    const question = draft.trim();
    if (!question || !profile || busy) return;
    setBusy(true);
    setError(null);
    try {
      const maxVer = activeDecisions.reduce((m, rec) => Math.max(m, rec.version), 0);
      if (sideId) {
        // Carry forward any newly recorded owner decisions (e.g. a fresh cancellation) into an existing side thread.
        const fresh = activeDecisions.filter((rec) => rec.version > lastSentDecisionVer.current);
        const updateBlock = formatIntentBlock(fresh, "Updated owner decisions (verbatim):");
        const payload = updateBlock ? `${updateBlock}\n\nQuestion: ${question}` : question;
        await send(profile.id, sideId, payload);
        lastSentDecisionVer.current = Math.max(lastSentDecisionVer.current, maxVer);
      } else {
        const id = await createSession(profile.id, `${SIDE_PREFIX}${session.title}`, session.cwd ?? undefined);
        remember(session.threadId, id);
        setSideId(id);
        await send(profile.id, id, sidePrompt(session.title, mainRows, question, persisted, session.threadId));
        lastSentDecisionVer.current = maxVer;
      }
      setDraft("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="side-chat" aria-label="Side chat">
      <div className="side-chat-head">
        <strong>Side chat</strong>
        <span className="quiet">Does not add to this session</span>
        <button className="link" onClick={onClose} title="Close (Ctrl+;)">Close</button>
      </div>
      {activeDecisions.length > 0 && (
        <details className="side-decisions" data-testid="side-active-decisions">
          <summary className="small-text">
            Active decisions kept verbatim ({activeDecisions.length})
          </summary>
          <ul>
            {activeDecisions.map((rec) => (
              <li key={rec.id} className={`decision-${rec.kind}`}>
                <span className="decision-tag">v{rec.version} · {rec.kind}</span>
                <span>{rec.text}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="side-chat-body">
        {!sideId && <p className="quiet">Ask about what this session is doing. The agent sees active owner decisions and latest messages, and will not change files here.</p>}
        {(rows ?? []).filter((r) => r.kind === "user" || r.kind === "agent").map((r, i) => (
          <div key={r.id} className={`msg ${r.kind}`}>
            <h3>{r.kind === "user" ? "You" : profile?.name ?? "Agent"}</h3>
            {/* The first message (or decision-updated message) carries session context: show only the question. */}
            <p>{r.kind === "user" && "text" in r && (i === 0 || r.text.includes("\nQuestion: ")) ? r.text.split("\nQuestion: ").pop() : "text" in r ? r.text : ""}</p>
          </div>
        ))}
        {live && <div className="msg agent"><h3>{profile?.name ?? "Agent"}</h3><p>{live}<span className="caret" aria-hidden /></p></div>}
        <div ref={end} />
      </div>
      {error && <p className="error small-text">{error}</p>}
      <form className="side-chat-input" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
        <textarea ref={input} dir="auto" rows={2} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Ask on the side"
          onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229) return; if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void ask(); } if (e.key === "Escape") onClose(); }} />
        <button className="primary small" disabled={busy || !draft.trim()}>{busy ? "Asking" : "Ask"}</button>
      </form>
    </aside>
  );
}
