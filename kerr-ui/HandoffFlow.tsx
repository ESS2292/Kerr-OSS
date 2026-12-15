// Handoffs you can see: the team on a ring, and each hop of the chain of command as an arc between agents. Hops from
// the last two minutes carry a travelling light from sender to receiver (through any managers on the way); older ones
// stay as faint arcs. Click an agent to open it.
import { useEffect, useState } from "react";
import type { Profile, Session } from "./client";
import { loadChain, type ChainEntry } from "./chain";
import { orbColor } from "./AgentOrb";

const W = 560;
const H = 300;
const RECENT = 2 * 60_000;

function ringPoint(index: number, count: number): [number, number] {
  const a = (index / Math.max(count, 1)) * Math.PI * 2 - Math.PI / 2;
  return [W / 2 + Math.cos(a) * (W / 2 - 70), H / 2 + Math.sin(a) * (H / 2 - 44)];
}

/** A gentle curve from one point to the next, bowed toward the middle of the ring. */
function arc(from: [number, number], to: [number, number]): string {
  const mx = (from[0] + to[0]) / 2;
  const my = (from[1] + to[1]) / 2;
  const cx = mx + (W / 2 - mx) * 0.45;
  const cy = my + (H / 2 - my) * 0.45;
  return `M ${from[0].toFixed(1)} ${from[1].toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${to[0].toFixed(1)} ${to[1].toFixed(1)}`;
}

export function HandoffFlow({ profiles, sessions, onPick }: { profiles: Profile[]; sessions: Session[]; onPick: (id: string) => void }) {
  const [entries, setEntries] = useState<ChainEntry[]>([]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let live = true;
    const pull = () => loadChain().then((list) => { if (live) { setEntries(list); setNow(Date.now()); } }, () => undefined);
    void pull();
    const timer = setInterval(() => { if (!document.hidden) void pull(); }, 12_000);
    const onVisible = () => { if (!document.hidden) void pull(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { live = false; clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, []);
  if (profiles.length < 2) return null;
  const index = new Map(profiles.map((p, i) => [p.id, i]));
  const at = (id: string) => { const i = index.get(id); return i === undefined ? null : ringPoint(i, profiles.length); };
  const hops = entries.slice(0, 24).flatMap((e) => {
    const path = (e.hops.length ? e.hops : [e.from, e.to]).map(at).filter((p): p is [number, number] => p !== null);
    if (path.length < 2) return [];
    const d = path.slice(1).map((p, i) => arc(path[i]!, p)).join(" ");
    return [{ id: e.id, d, recent: now - e.at < RECENT, kind: e.kind }];
  });
  const busy = new Set(sessions.filter((s) => s.state === "running").map((s) => s.profileId));
  const blocked = new Set(sessions.filter((s) => s.state === "needs-you").map((s) => s.profileId));
  const recent = hops.filter((h) => h.recent).length;

  return (
    <section className="handoff-flow" aria-label="Handoffs between agents">
      <h2>Handoffs <span>{recent ? `${recent} in the last 2 minutes` : hops.length ? "quiet now" : "none yet"}</span></h2>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${profiles.length} agents, ${hops.length} recent hops`}>
        {hops.map((h) => <path key={h.id} d={h.d} className={`hop-line ${h.kind}${h.recent ? " recent" : ""}`} />)}
        {hops.filter((h) => h.recent).map((h, i) => (
          <circle key={`p-${h.id}`} r="3.4" className={`hop-packet ${h.kind}`}>
            <animateMotion dur="1.8s" begin={`${(i % 6) * 0.3}s`} repeatCount="indefinite" path={h.d} />
          </circle>
        ))}
        {profiles.map((p, i) => {
          const [x, y] = ringPoint(i, profiles.length);
          const state = blocked.has(p.id) ? " alert" : busy.has(p.id) ? " live" : "";
          return (
            <g key={p.id} className={`hop-node${state}`} transform={`translate(${x.toFixed(1)} ${y.toFixed(1)})`} onClick={() => onPick(p.id)} role="button" tabIndex={0} aria-label={p.name}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(p.id); } }}>
              <circle r="15" className="hop-halo" style={{ fill: orbColor(p.look?.color) }} />
              <circle r="7" className="hop-core" style={{ fill: orbColor(p.look?.color) }} />
              <text y="29" textAnchor="middle">{p.name.length > 16 ? `${p.name.slice(0, 15)}…` : p.name}</text>
            </g>
          );
        })}
      </svg>
    </section>
  );
}
