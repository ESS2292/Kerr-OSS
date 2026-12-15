// The Brain over a day: a heat strip of the last 24 hours (brighter where more sessions worked, red where something
// waited on you) with a scrubber. Derives Brain nodes, links (synapses), accessible event list, and explicit missing
// history gaps from ONE event cursor.
import { useEffect, useMemo, useState } from "react";
import { DAY, heat, sampleAt, type Sample } from "./activity-history";
import type { BrainNode } from "./brain-nodes";
import type { SynapseEdge } from "./brain-smart";
import type { Profile } from "./client";

export interface ReplayEventItem {
  id: string;
  at: number;
  kind: "handoff" | "check" | "decision";
  label: string;
  detail?: string;
  threadId?: string;
  fromBotId?: string;
  toBotId?: string;
}

const WINDOW_MS = 15 * 60_000;

export interface BrainReplayCursorState {
  cursorAt: number | null;
  nodes: BrainNode[];
  links: SynapseEdge[];
  accessibleEvents: ReplayEventItem[];
  missingHistory: boolean;
}

/**
 * Derives Brain nodes, links, accessible list, and gap state from a single event cursor `at`.
 * When `at === null` (Live), returns live nodes and synapses. When scrubbing historically,
 * every surface (3D/2D nodes, synapse links, and accessible event list) reflects that exact cursor.
 */
export function deriveBrainReplayState(input: {
  at: number | null;
  profiles: readonly Profile[];
  samples: readonly Sample[];
  events: readonly ReplayEventItem[];
  liveNodes: BrainNode[];
  liveSynapses: readonly SynapseEdge[];
}): BrainReplayCursorState {
  if (input.at === null) {
    return {
      cursorAt: null,
      nodes: input.liveNodes,
      links: [...input.liveSynapses],
      accessibleEvents: [...input.events].sort((a, b) => b.at - a.at).slice(0, 8),
      missingHistory: false,
    };
  }
  const at = input.at;
  const nearbySamples = input.samples.filter((s) => Math.abs(s.t - at) <= WINDOW_MS);
  const nearbyEvents = input.events
    .filter((ev) => Math.abs(ev.at - at) <= WINDOW_MS)
    .sort((a, b) => b.at - a.at);
  const missingHistory = nearbySamples.length === 0 && nearbyEvents.length === 0;
  const then = missingHistory ? undefined : sampleAt([...input.samples], at);
  const nodes: BrainNode[] = input.profiles.map((profile) => ({
    profile,
    running: then?.run[profile.id] ?? 0,
    needsYou: then?.need.includes(profile.id) ?? false,
  }));

  // Derive links strictly from events active in this cursor window (or recorded edges up to cursor).
  const links: SynapseEdge[] = [];
  const seen = new Set<string>();
  for (const ev of nearbyEvents) {
    if (ev.fromBotId && ev.toBotId && ev.fromBotId !== ev.toBotId) {
      const key = `${ev.fromBotId}->${ev.toBotId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({
        id: `replay:${ev.id}`,
        from: ev.fromBotId,
        to: ev.toBotId,
        kind: ev.kind === "handoff" ? "handoff" : "ask",
        label: ev.label,
        at: ev.at,
      });
    }
  }
  if (links.length === 0 && !missingHistory) {
    for (const edge of input.liveSynapses) {
      if (typeof edge.at === "number" && Math.abs(edge.at - at) <= WINDOW_MS) {
        links.push({ ...edge });
      }
    }
  }

  return {
    cursorAt: at,
    nodes,
    links,
    accessibleEvents: nearbyEvents.slice(0, 8),
    missingHistory,
  };
}

export function DayScrubber({
  samples,
  at,
  onAt,
  events = [],
  cursorState,
  onOpen,
}: {
  samples: Sample[];
  at: number | null;
  onAt: (at: number | null) => void;
  events?: readonly ReplayEventItem[];
  cursorState?: BrainReplayCursorState;
  onOpen?: (threadId: string) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const bump = () => { if (!document.hidden) setNow(Date.now()); };
    const t = setInterval(bump, 60_000);
    document.addEventListener("visibilitychange", bump);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", bump); };
  }, []);
  const bins = useMemo(() => heat(samples, now, 96), [samples, now]);
  const peak = Math.max(1, ...bins.map((b) => b.level));
  const value = at === null ? 1000 : Math.round(((at - (now - DAY)) / DAY) * 1000);
  const when = (t: number) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  const replaySummary = useMemo(() => {
    if (at === null) return null;
    if (cursorState && cursorState.cursorAt === at) {
      return { missingHistory: cursorState.missingHistory, events: cursorState.accessibleEvents };
    }
    const nearbySamples = samples.filter((s) => Math.abs(s.t - at) <= WINDOW_MS);
    const nearbyEvents = events
      .filter((ev) => Math.abs(ev.at - at) <= WINDOW_MS)
      .sort((a, b) => b.at - a.at)
      .slice(0, 8);
    return {
      missingHistory: nearbySamples.length === 0 && nearbyEvents.length === 0,
      events: nearbyEvents,
    };
  }, [at, samples, events, cursorState]);

  return (
    <div className={`day-scrubber${at !== null ? " replaying" : ""}`}>
      <div className="day-heat" aria-hidden>
        {bins.map((b, i) => <i key={i} className={b.alert ? "alert" : ""} style={{ opacity: b.level ? 0.25 + (b.level / peak) * 0.75 : 0.06 }} />)}
      </div>
      <input type="range" min={0} max={1000} value={value} aria-label="Replay the last 24 hours"
        onChange={(e) => { const v = Number(e.target.value); onAt(v >= 995 ? null : now - DAY + (v / 1000) * DAY); }} />
      <div className="day-labels">
        <span>{when(now - DAY)}</span>
        {at !== null
          ? <span className="day-at">Replaying {when(at)} <button type="button" className="link" onClick={() => onAt(null)}>Live</button></span>
          : <span className="day-at">Live · drag back to replay handoffs and checks</span>}
        <span>Now</span>
      </div>
      {replaySummary && (
        <div className="day-replay-list" role="region" aria-label="Recorded activity at selected time">
          {replaySummary.missingHistory ? (
            <p className="quiet">Missing history for {when(at!)} (Kerr had no samples or events recorded in this window).</p>
          ) : replaySummary.events.length === 0 ? (
            <p className="quiet">No handoffs or checks recorded around {when(at!)}.</p>
          ) : (
            <ul>
              {replaySummary.events.map((ev) => (
                <li key={ev.id}>
                  <span className="quiet">{when(ev.at)} · {ev.kind}</span>
                  <strong>{ev.label}</strong>
                  {ev.detail && <span className="quiet">{ev.detail}</span>}
                  {ev.threadId && onOpen && (
                    <button type="button" className="link small" onClick={() => onOpen(ev.threadId!)}>Open</button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
