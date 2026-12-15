// An agent's orb colour: its department's hue, nudged a little per agent so teammates read as one family without being
// identical. The roster, the org chart and the Brain's nodes all draw from this, so an agent looks the same everywhere.
import type { CSSProperties } from "react";
import { agentHue } from "./agent-groups";

/** General is Kerr's own red; other departments take a hue from a short, well-spaced set, stable by name. */
const PALETTE = [212, 150, 38, 272, 172, 325, 240, 18, 195] as const;

const hash = (text: string, seed: number): number => {
  let h = seed;
  for (const ch of text) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  return h;
};

export function departmentHue(department: string): number {
  if (!department || department === "General") return 356;
  return PALETTE[hash(department, 7) % PALETTE.length]!;
}

/** CSS variables for one agent's orb: hue, saturation and where its highlight sits. With a model, the hue is the model
 *  family's, so agents on different models look different even inside one department. */
export function orbVars(name: string, department: string, model?: string): CSSProperties {
  const h = hash(name, 11);
  const family = model !== undefined ? agentHue({ name, model }) : null;
  const hue = family ? family.h : (departmentHue(department) + (h % 31) - 15 + 360) % 360;
  const saturation = family ? Math.max(0.08, family.s / 86) : 1;
  return { "--orb-h": String(hue), "--orb-s": saturation.toFixed(2), "--orb-x": `${28 + ((h >>> 5) % 14)}%`, "--orb-y": `${22 + ((h >>> 9) % 12)}%` } as CSSProperties;
}
