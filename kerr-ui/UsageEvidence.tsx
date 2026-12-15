import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import type { UsageEvidenceRow } from "../shared/usage-evidence";
import { traceRootId } from "../shared/usage-trace";
import { formatCost } from "@/lib/usage-trace";
import type { Profile, Session } from "./client";
import { useDialog } from "./use-dialog";

const TraceView = lazy(() => import("@/components/usage/TraceView").then(module => ({ default: module.TraceView })));
const OUTCOME = { ok: "Completed", error: "Failed", interrupted: "Interrupted", ended: "Ended" } as const;

function amount(row: UsageEvidenceRow): string {
  if (row.costUsd === null || !row.costSource) return "Unknown";
  return `${formatCost(row.costUsd)} ${row.costSource === "estimated" ? "estimated" : "reported"}`;
}

export function UsageEvidence({ sessions, profiles, onOpen, onClose }: {
  sessions: readonly Session[]; profiles: readonly Profile[];
  onOpen: (threadId: string) => void; onClose: () => void;
}) {
  const visible = useMemo(() => [...sessions].sort((a, b) => b.updatedAt - a.updatedAt), [sessions]);
  const [id, select] = useState(() => visible[0]?.threadId ?? "");
  const current = visible.find(session => session.threadId === id);
  const [data, setData] = useState<{ id: string; rows: UsageEvidenceRow[] } | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const [attempt, retry] = useState(0);
  const [receipt, setReceipt] = useState<{ id: string; at: number } | null>(null);
  useDialog(onClose);
  useEffect(() => {
    if (!id || !current) return;
    const ctrl = new AbortController();
    void fetch(`/api/kerr/usage/thread?evidence=1&threadId=${encodeURIComponent(id)}`, { signal: ctrl.signal }).then(async response => {
      const result = await response.json();
      if (!response.ok || !Array.isArray(result.evidence)) throw new Error(response.status === 403
        ? "Usage evidence is unavailable with your current access." : "Kerr couldn’t load the usage records.");
      if (!ctrl.signal.aborted) setData({ id, rows: result.evidence });
    }).catch((cause: unknown) => {
      if (!ctrl.signal.aborted) setError({ id, message: cause instanceof Error ? cause.message : "Couldn’t load usage records." });
    });
    return () => ctrl.abort();
  }, [attempt, id, current?.threadId]);
  const rows = data?.id === id ? data.rows : null;
  return <div className="scrim" onMouseDown={onClose}>
    <section className="founder-sheet" role="dialog" aria-modal="true" aria-label="Usage and evidence" onMouseDown={event => event.stopPropagation()}>
      <header className="founder-sheet-head"><h2>Usage and evidence</h2><button type="button" className="link" onClick={onClose}>Close</button></header>
      <div className="founder-list-pane">
        {visible.length ? <div className="founder-actions">
          <label>Session{" "}<select value={id} onChange={event => {
            select(event.target.value); setData(null); setError(null); setReceipt(null);
          }}>
            {!current && <option value="">Choose a session</option>}
            {visible.map(item => <option key={item.threadId} value={item.threadId}>
              {item.title || "Untitled session"} · {profiles.find(profile => profile.id === item.profileId)?.name ?? "Agent"}
            </option>)}
          </select></label>
          {current && <button type="button" className="link" onClick={() => onOpen(id)}>Open source session</button>}
        </div> : <p className="quiet">No sessions to inspect yet.</p>}
        {error?.id === id ? <p role="alert">{error.message}{" "}<button type="button" className="link" onClick={() => { setError(null); retry(n => n + 1); }}>Retry</button></p>
          : current && rows === null ? <p role="status">Loading usage records…</p> : null}
        {rows?.length === 0 && <p className="quiet">No usage records for this session in the last 90 days.</p>}
        {rows && rows.length > 0 && <div className="founder-table-scroll" tabIndex={0} role="region" aria-label="Session usage table">
          <table className="founder-table"><caption>Latest usage records</caption><thead><tr>
            <th scope="col">Time</th><th scope="col">Model</th><th scope="col">Payer</th><th scope="col">Outcome</th><th scope="col">Amount</th><th scope="col">Evidence</th>
          </tr></thead><tbody>{rows.map((row, index) => {
            const at = Date.parse(row.at);
            const key = row.turnId ? traceRootId(id, row.turnId) : null;
            return <tr key={`${row.at}:${row.instanceId}:${index}`}>
              <td>{Number.isFinite(at) ? new Date(at).toLocaleString() : "Unknown"}</td>
              <td>{row.model || "Unknown"}</td>
              <td>{row.billing === "subscription" ? "Subscription" : row.billing === "metered" ? "Pay-per-token" : "Unknown"}</td>
              <td>{row.outcome ? OUTCOME[row.outcome] : "Unknown"}</td>
              <td>{amount(row)}</td>
              <td>{key ? <button type="button" className="link" aria-expanded={receipt?.id === key}
                onClick={() => setReceipt(receipt?.id === key ? null : { id: key, at })}>Open receipt</button> : "No receipt"}</td>
            </tr>;
          })}</tbody></table>
        </div>}
        {receipt && <section aria-label="Selected usage receipt">
          <Suspense fallback={<p role="status">Loading receipt…</p>}><TraceView id={receipt.id} at={receipt.at} /></Suspense>
        </section>}
      </div>
    </section>
  </div>;
}
