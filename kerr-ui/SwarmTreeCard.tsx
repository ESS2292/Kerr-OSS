// Collapsible Luxury Noir Swarm / Mission Tree card showing active and recent agent handoffs
// for the current conversation without flooding the main chat transcript.
import { useEffect, useState } from "react";

export interface HandoffPacketView {
  id: string;
  from: string;
  to: string;
  thread?: string;
  scope?: string;
  status?: string;
  note?: string;
  at?: number;
}

export function useThreadHandoffs(botId: string, threadId?: string | null, busy?: boolean, messageCount?: number): HandoffPacketView[] {
  const [packets, setPackets] = useState<HandoffPacketView[]>([]);
  useEffect(() => {
    if (!botId) { setPackets([]); return; }
    const ctrl = new AbortController();
    fetch("/api/kerr/handoffs", { signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { packets?: HandoffPacketView[] } | null) => {
        const list = Array.isArray(data?.packets) ? data.packets : [];
        const matched = list
          .filter((p) => (threadId && p.thread === threadId) || p.from === botId || p.to === botId)
          .slice(0, 8);
        setPackets(matched);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [botId, threadId, busy, messageCount]);
  return packets;
}

export function SwarmTreeCard({
  packets,
  onClose,
}: {
  packets: readonly HandoffPacketView[];
  onClose: () => void;
}) {
  if (packets.length === 0) return null;
  return (
    <div className="swarm-tree-card mono" data-testid="swarm-tree-card" role="region" aria-label="Swarm handoff tree">
      <div className="tt-verify-head">
        <span>Swarm Tree ({packets.length})</span>
        <button type="button" className="tt-revert-btn" onClick={onClose}>Close</button>
      </div>
      <ul className="swarm-tree-list">
        {packets.map((p) => {
          const st = p.status || "open";
          return (
            <li key={p.id} className="swarm-tree-row">
              <span className={`tt-dot ${st === "returned" || st === "acknowledged" ? "ok" : ""}`} />
              <span className="swarm-edge">{p.from.slice(0, 8)} → {p.to.slice(0, 8)}</span>
              <span className="swarm-status">{st}</span>
              {p.scope && <span className="swarm-scope quiet">{p.scope.slice(0, 90)}</span>}
              {p.note && <span className="swarm-note">{p.note.slice(0, 80)}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
