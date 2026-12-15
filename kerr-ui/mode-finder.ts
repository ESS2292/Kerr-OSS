// Find a room mode by the outcome you want, before reading ten protocol cards. Each outcome maps to an existing mode;
// a mode that needs something before Send says so up front.
import type { Mode } from "./chats-client";

export type ModeOutcome = { id: string; want: string; mode: Mode; needs?: string };

export const MODE_OUTCOMES: readonly ModeOutcome[] = [
  { id: "best", want: "One best answer", mode: "consensus" },
  { id: "quick", want: "Quick side-by-side takes", mode: "compare" },
  { id: "sources", want: "An answer from my sources", mode: "evidence", needs: "Add the sources you want cited before you send." },
  { id: "web", want: "Current facts from the web", mode: "research" },
  { id: "sides", want: "Both sides argued", mode: "debate" },
  { id: "ideas", want: "Fresh ideas, ranked", mode: "brainstorm" },
  { id: "draft", want: "A polished piece of writing", mode: "workshop" },
  { id: "decide", want: "A decision with trade-offs", mode: "boardroom" },
  { id: "risks", want: "What could go wrong", mode: "premortem" },
  { id: "number", want: "A probability or number", mode: "forecast", needs: "Ask for a number or a percentage." },
];

const LAST = "kerr.chats.lastMode";
export function lastMode(): Mode | null {
  try { const m = localStorage.getItem(LAST); return MODE_OUTCOMES.some((o) => o.mode === m) ? (m as Mode) : null; } catch { return null; }
}
export function rememberMode(mode: Mode): void { try { localStorage.setItem(LAST, mode); } catch { /* this view only */ } }

/** The outcomes in the order to show: the last mode used first, the rest as listed. */
export function orderedOutcomes(last: Mode | null): ModeOutcome[] {
  if (!last) return [...MODE_OUTCOMES];
  return [...MODE_OUTCOMES].sort((a, b) => Number(b.mode === last) - Number(a.mode === last));
}
