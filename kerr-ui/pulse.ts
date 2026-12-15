// The title bar's pulse line: a heart-monitor trace for each session that is working, in its model's colour, and a red
// one for each that needs you. Pure parts here; the canvas is PulseLine.tsx.
import type { Profile, Session } from "./client";
import { signatureColor } from "./model-signature";

export interface Trace { id: string; color: string; alert: boolean; period: number; phase: number }

/** One beat, x in [0, 1): flat, a small P wave, the sharp QRS spike, a rounded T wave, flat. Returns -1..1 (up is +). */
export function beat(x: number): number {
  const bump = (center: number, width: number) => Math.exp(-(((x - center) / width) ** 2));
  return 0.12 * bump(0.18, 0.035) - 0.18 * bump(0.27, 0.012) + 1 * bump(0.3, 0.012) - 0.32 * bump(0.33, 0.014) + 0.22 * bump(0.5, 0.055);
}

/** Working sessions get their model's colour; ones waiting on you are red and beat faster. Stable per thread. */
export function traces(sessions: readonly Session[], profiles: readonly Profile[]): Trace[] {
  return sessions
    .filter((s) => s.state === "running" || s.state === "needs-you")
    .map((s) => {
      const model = s.model?.model ?? profiles.find((p) => p.id === s.profileId)?.model ?? "";
      let hash = 0;
      for (const ch of s.threadId) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
      const alert = s.state === "needs-you";
      return { id: s.threadId, color: alert ? "#ff6b72" : signatureColor(model, 64), alert, period: alert ? 0.9 : 1.2 + (hash % 50) / 100, phase: (hash % 997) / 997 };
    });
}
