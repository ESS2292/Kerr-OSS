// The Kerr Orb: every agent's avatar, a glowing orb in the agent's colour that echoes the Brain. It shows the agent's
// state: a slow breath when idle, a slow swirl while it thinks, rippling rings while it writes, and a held breath with a red ring when it waits on you. "running" is a working agent whose kind of work is not known. One component with a `kind`, so
// more looks can come later; the orb is the only one for now.
import type { CSSProperties } from "react";
import type { MascotStandIn } from "@/components/Avatar";
import type { MausColor } from "../shared/wire";
import type { AgentLook } from "./client";

export type AgentMood = "idle" | "running" | "thinking" | "writing" | "needs-you";
export type AgentLookKind = "orb";

/** MausBot's agent colours, held here so the first screen does not load MausBot's mascot library to draw an orb. */
export const ORB_COLORS = {
  green: "#009957",
  blue: "#377FE6",
  red: "#D94B52",
  orange: "#E78531",
  purple: "#8057C8",
  cyan: "#0EA5C6",
  pink: "#D84F8B",
  yellow: "#D8A729",
  teal: "#01A492",
  coral: "#E5634E",
  silver: "#A8ADB4",
  chrome: "#B3BAC4",
} satisfies Record<MausColor, string>;

const FALLBACK = ORB_COLORS.blue;

export function orbColor(color: string | undefined): string {
  return (color && (ORB_COLORS as Record<string, string>)[color]) || FALLBACK;
}

const THINKING = new Set(["thinking", "searching", "radar"]);
const WRITING = new Set(["working", "orbit"]);
const WAITING = new Set(["curious", "listening", "confused"]);

/** MausBot components pass a mascot face; the orb turns it into one of its three states. */
export function moodFromFace(state: string | undefined): AgentMood {
  if (state && THINKING.has(state)) return "thinking";
  if (state && WRITING.has(state)) return "writing";
  if (state && WAITING.has(state)) return "needs-you";
  return "idle";
}

export function AgentOrb({ look, size = 36, mood = "idle" }: { look: { color: AgentLook["color"] | (string & {}); name?: string }; size?: number; mood?: AgentMood; kind?: AgentLookKind }) {
  const style = { width: size, height: size, "--orb": orbColor(look.color) } as CSSProperties;
  return <span className={`kerr-orb ${mood}`} style={style} role="img" aria-label={look.name || "Agent"}><span className="kerr-orb-core" /><span className="kerr-orb-fx" /></span>;
}

/** Installed into MausBot's avatar so its reused screens show orbs too. */
export const orbStandIn: MascotStandIn = ({ bot, size, label, state }) => (
  <AgentOrb look={{ color: bot.color, name: label ?? bot.name }} size={size} mood={moodFromFace(state)} />
);
