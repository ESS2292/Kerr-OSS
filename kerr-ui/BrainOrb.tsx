// The Brain, shrunk to an orb in the corner of every other tab: each agent is a node on its ring, lit while it works and
// red while it needs you. Click the core for the full Brain; click a node to open that agent's work.
import type { CSSProperties } from "react";
import { signatureColor } from "./model-signature";
import type { BrainNode } from "./brain-nodes";
import type { Session } from "./client";
import { agentMood } from "./liveliness";
import { displayName } from "./agents-view";

export function BrainOrb({ nodes, sessions, streaming, onBrain, onPick, docked = false }: { nodes: BrainNode[]; sessions: Session[]; streaming: string; onBrain: () => void; onPick: (profileId: string) => void; docked?: boolean }) {
  const live = new Set(streaming ? streaming.split("\n") : []);
  const running = nodes.reduce((n, x) => n + x.running, 0);
  const alert = nodes.some((x) => x.needsYou);
  const label = alert ? "An agent needs you" : running ? `${running} running` : "All quiet";
  return (
    <div className={`brain-orb${docked ? " docked" : ""}${running ? " busy" : ""}${alert ? " alert" : ""}`} role="group" aria-label="Brain">
      <span className="orb-ring" aria-hidden />
      {nodes.slice(0, 12).map((node, index, list) => {
        const angle = (index / list.length) * 360 - 90;
        const state = node.needsYou ? "Needs you" : node.running ? `${node.running} running` : "Ready";
        const cls = `orb-node${node.needsYou ? " alert" : node.running ? ` live ${agentMood(node.profile.id, sessions, live)}` : ""}`;
        const style = { transform: `rotate(${angle}deg) translateX(31px) rotate(${-angle}deg)`, "--node": signatureColor(node.profile.model, 66) } as CSSProperties;
        if (docked) return <span key={node.profile.id} className={cls} style={style} aria-hidden />;
        return (
          <button
            key={node.profile.id}
            className={cls}
            style={style}
            onClick={() => onPick(node.profile.id)}
            title={`${displayName(node.profile.name)} · ${state}`}
            aria-label={`${displayName(node.profile.name)}, ${state}`}
          />
        );
      })}
      <button className="orb-core" onClick={onBrain} title={`Open the Brain · ${label}`} aria-label={`Open the Brain. ${label}`} />
      {!docked && <span className="orb-tip" aria-hidden><strong>Brain</strong>{label}</span>}
    </div>
  );
}
