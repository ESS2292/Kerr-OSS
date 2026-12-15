// Handoff packets for one agent: what it was handed, what changed since the last packet on that thread (including
// source-message revisions, affected work, and active cancellations) and which decisions it must keep,
// with Acknowledge and Return; plus a way to hand a bounded packet to a teammate.
import { useCallback, useEffect, useState } from "react";
import type { Profile } from "./client";

type SourceDiff = {
  before: string;
  after: string;
  beforeRevision?: number;
  afterRevision?: number;
  addedLines: string[];
  removedLines: string[];
  affectedWork: string[];
};

type Diff = {
  added: string[];
  removed: string[];
  pinnedAdded: string[];
  pinnedRemoved: string[];
  scope: { before: string; after: string } | null;
  source?: SourceDiff;
  cancellationsAdded?: string[];
  cancellationsRemoved?: string[];
};

type SourceRevision = { revision: number; at: number; source: string; scope: string };

type Packet = {
  id: string;
  at: number;
  from: string;
  to: string;
  thread: string;
  revision: number;
  scope: string;
  constraints: string[];
  pinned: string[];
  cancellations?: string[];
  affectedWork?: string[];
  source: string;
  status: "pending" | "acknowledged" | "returned";
  returnNote?: string;
  diff: Diff;
  sourceRevisions?: SourceRevision[];
};

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { ...init, headers: { "content-type": "application/json" } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? `Request failed (${r.status})`);
  return body as T;
}
const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);

export function HandoffPanel({ agent, profiles }: { agent: Profile; profiles: readonly Profile[] }) {
  const [packets, setPackets] = useState<Packet[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [returning, setReturning] = useState<{ id: string; note: string } | null>(null);
  const [draft, setDraft] = useState({ to: "", thread: "", scope: "", constraints: "", pinned: "", affectedWork: "", source: "" });
  const name = (id: string) => profiles.find((p) => p.id === id)?.name ?? id;
  const load = useCallback(() => call<{ packets: Packet[] }>("/api/kerr/handoffs").then((b) => setPackets(b.packets), (e: Error) => setError(e.message)), []);
  useEffect(() => { void load(); }, [load]);
  const settle = (id: string, action: "ack" | "return", note?: string) => call(`/api/kerr/handoffs/${id}/${action}`, { method: "POST", body: JSON.stringify({ note }) }).then(load, (e: Error) => setError(e.message));
  const send = () => call("/api/kerr/handoffs", {
    method: "POST",
    body: JSON.stringify({
      from: agent.id,
      to: draft.to,
      ...(draft.thread.trim() ? { thread: draft.thread.trim() } : {}),
      scope: draft.scope,
      constraints: lines(draft.constraints),
      pinned: lines(draft.pinned),
      ...(lines(draft.affectedWork).length ? { affectedWork: lines(draft.affectedWork) } : {}),
      source: draft.source,
    }),
  })
    .then(() => { setComposing(false); setDraft({ to: "", thread: "", scope: "", constraints: "", pinned: "", affectedWork: "", source: "" }); return load(); }, (e: Error) => setError(e.message));
  if (!packets) return null;
  const incoming = packets.filter((p) => p.to === agent.id).slice(0, 10);
  const returned = packets.filter((p) => p.from === agent.id && p.status === "returned").slice(0, 5);
  return (
    <div className="handoff-panel">
      <div className="handoff-head"><strong>Handoffs</strong><button type="button" className="ghost small" onClick={() => setComposing((v) => !v)}>{composing ? "Cancel" : "Hand off…"}</button></div>
      {error && <p className="error" role="alert">{error}</p>}
      {composing && (
        <form className="handoff-form" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <label>To<select value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} required><option value="">Choose a teammate</option>{profiles.filter((p) => p.id !== agent.id).map((p) => <option key={p.id} value={p.id}>{p.name}{p.section ? ` · ${p.section}` : ""}</option>)}</select></label>
          <label>Thread <small>optional, links revisions together</small><input value={draft.thread} onChange={(e) => setDraft({ ...draft, thread: e.target.value })} placeholder="e.g. quote-rev-b" /></label>
          <label>Scope<input value={draft.scope} onChange={(e) => setDraft({ ...draft, scope: e.target.value })} placeholder="What the receiver should do" required /></label>
          <label>Constraints <small>one per line</small><textarea rows={3} value={draft.constraints} onChange={(e) => setDraft({ ...draft, constraints: e.target.value })} /></label>
          <label>Pinned decisions <small>the receiver must keep these</small><textarea rows={2} value={draft.pinned} onChange={(e) => setDraft({ ...draft, pinned: e.target.value })} /></label>
          <label>Affected work <small>optional, one per line</small><textarea rows={2} value={draft.affectedWork} onChange={(e) => setDraft({ ...draft, affectedWork: e.target.value })} placeholder="Which dependent tasks this covers" /></label>
          <label>Source message <small>optional, compared across revisions</small><textarea rows={2} value={draft.source} onChange={(e) => setDraft({ ...draft, source: e.target.value })} /></label>
          <button className="primary small" disabled={!draft.to || !draft.scope.trim()}>Send packet</button>
        </form>
      )}
      {returned.map((p) => <p key={p.id} className="handoff-returned">Returned by {name(p.to)} · revision {p.revision}: {p.returnNote || "no note"}. Send a revised packet to continue.</p>)}
      {!incoming.length ? <p className="quiet">Nothing handed to {agent.name} yet.</p> : (
        <ul className="handoff-list">
          {incoming.map((p) => {
            const hasDiff = Boolean(
              p.diff.added.length > 0
              || p.diff.removed.length > 0
              || p.diff.scope
              || p.diff.pinnedAdded.length > 0
              || p.diff.pinnedRemoved.length > 0
              || p.diff.source
              || (p.diff.cancellationsAdded?.length ?? 0) > 0
              || (p.diff.cancellationsRemoved?.length ?? 0) > 0,
            );
            return (
              <li key={p.id} className={p.status}>
                <header>
                  <strong>{name(p.from)}</strong> → {agent.name} · revision {p.revision}
                  {p.thread ? ` · ${p.thread}` : ""} ·{" "}
                  <span className="quiet">{p.status === "pending" ? "Waiting for you" : p.status === "acknowledged" ? "Acknowledged" : "Returned"}</span>
                </header>
                <p>{p.scope}</p>
                {hasDiff && (
                  <ul className="handoff-diff" aria-label="Changes since the last packet">
                    {p.diff.scope && <li className="changed">Changed scope: {p.diff.scope.before} → {p.diff.scope.after}</li>}
                    {p.diff.added.map((c) => <li key={`a${c}`} className="added">Added: {c}</li>)}
                    {p.diff.removed.map((c) => <li key={`r${c}`} className="removed">Removed: {c}</li>)}
                    {p.diff.pinnedAdded.map((c) => <li key={`pa${c}`} className="added">New pinned decision: {c}</li>)}
                    {p.diff.pinnedRemoved.map((c) => <li key={`pr${c}`} className="removed">Pinned decision dropped: {c}</li>)}
                    {(p.diff.cancellationsAdded ?? []).map((c) => <li key={`ca${c}`} className="removed">Cancelled: {c}</li>)}
                    {(p.diff.cancellationsRemoved ?? []).map((c) => <li key={`cr${c}`} className="added">Cancellation lifted: {c}</li>)}
                  </ul>
                )}
                {p.diff.source && (
                  <div className="handoff-source-diff" data-testid={`handoff-source-diff-${p.id}`}>
                    <div className="handoff-source-diff-head">
                      <strong>Source message changed</strong>
                      <span className="quiet small-text">
                        rev {p.diff.source.beforeRevision ?? p.revision - 1} → rev {p.diff.source.afterRevision ?? p.revision}
                      </span>
                    </div>
                    <div className="handoff-source-compare">
                      <div>
                        <span className="quiet small-text">Before</span>
                        <p className="source-before">{p.diff.source.before || "(empty)"}</p>
                      </div>
                      <div>
                        <span className="quiet small-text">Now</span>
                        <p className="source-after">{p.diff.source.after || "(empty)"}</p>
                      </div>
                    </div>
                    {p.diff.source.affectedWork.length > 0 && (
                      <p className="quiet small-text">Affects: {p.diff.source.affectedWork.join(" · ")}</p>
                    )}
                  </div>
                )}
                {p.cancellations && p.cancellations.length > 0 && (
                  <p className="handoff-cancellations">Cancelled (must stay stopped): {p.cancellations.join(" · ")}</p>
                )}
                {p.pinned.length > 0 && <p className="handoff-pinned">Keep: {p.pinned.join(" · ")}</p>}
                {p.constraints.length > 0 && <p className="quiet">Constraints: {p.constraints.join(" · ")}</p>}
                {(p.source || (p.sourceRevisions && p.sourceRevisions.length > 1)) && (
                  <details>
                    <summary>Source message{p.sourceRevisions && p.sourceRevisions.length > 1 ? ` (${p.sourceRevisions.length} revisions kept)` : ""}</summary>
                    {p.source && <p>{p.source}</p>}
                    {p.sourceRevisions && p.sourceRevisions.length > 1 && (
                      <ul className="handoff-revisions">
                        {p.sourceRevisions.map((rev) => (
                          <li key={rev.revision} className="small-text">
                            <strong>rev {rev.revision}:</strong> {rev.source || "(empty)"}
                          </li>
                        ))}
                      </ul>
                    )}
                  </details>
                )}
                {p.status === "pending" && (
                  <div className="answer-actions">
                    <button type="button" className="primary small" onClick={() => void settle(p.id, "ack")}>Acknowledge</button>
                    <button type="button" className="ghost small" onClick={() => setReturning({ id: p.id, note: "" })}>Return for clarification</button>
                  </div>
                )}
                {returning?.id === p.id && (
                  <form className="handoff-return" onSubmit={(e) => { e.preventDefault(); void settle(p.id, "return", returning.note).then(() => setReturning(null)); }}>
                    <label>What needs clarifying?<input autoFocus value={returning.note} onChange={(e) => setReturning({ id: p.id, note: e.target.value })} /></label>
                    <button className="ghost small" disabled={!returning.note.trim()}>Return it</button>
                    <button type="button" className="link" onClick={() => setReturning(null)}>Cancel</button>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
