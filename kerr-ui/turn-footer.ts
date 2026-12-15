// The line under each finished turn, as in Claude Code and OpenCode: model, how long it took, output speed; plus the
// reply to copy.
import type { Row } from "./client";

type TurnUsage = { turnId: string; model: string; seconds: number; tokensPerSecond: number | null };

const duration = (s: number) => (s < 0.1 ? "<0.1 s" : s < 60 ? `${Math.round(s * 10) / 10} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);

export function turnFooter(rowId: string, turns: readonly TurnUsage[]): string | null {
  const turn = turns.find((t) => `turn-${t.turnId}` === rowId);
  if (!turn) return null;
  return [turn.model, duration(turn.seconds), turn.tokensPerSecond ? `${turn.tokensPerSecond} tok/s` : null].filter(Boolean).join(" · ");
}

/** The agent's text in the turn that ends at `rowId` (since the previous user message or turn end). */
export function replyBefore(rows: readonly Row[], rowId: string): string {
  const end = rows.findIndex((r) => r.id === rowId);
  if (end < 0) return "";
  const parts: string[] = [];
  for (let i = end - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.kind === "user" || r.kind === "turn") break;
    if (r.kind === "agent") parts.unshift(r.text.trim());
  }
  return parts.filter(Boolean).join("\n\n");
}
