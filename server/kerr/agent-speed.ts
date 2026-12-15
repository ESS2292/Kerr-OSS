import type { TurnTiming } from "../perf/turn-record.ts";

export interface AgentSpeed {
  /** Finished turns counted. */
  n: number;
  /** Median ms from the message arriving to the first output. */
  firstMs: number;
  /** Median ms from the message arriving to the end of the reply. */
  doneMs: number;
  /** Turns counted that ended in an error. */
  failed: number;
}

const WINDOW_MS = 3 * 24 * 60 * 60_000;
const PER_BOT = 12;

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};

export function agentSpeeds(turns: readonly TurnTiming[], now: number): Record<string, AgentSpeed> {
  const byBot = new Map<string, TurnTiming[]>();
  for (const turn of turns) {
    if (!turn.botId || now - turn.endedAt > WINDOW_MS || typeof turn.ms.total !== "number") continue;
    const list = byBot.get(turn.botId) ?? [];
    list.push(turn);
    byBot.set(turn.botId, list);
  }
  const out: Record<string, AgentSpeed> = {};
  for (const [botId, list] of byBot) {
    const latest = list.sort((a, b) => a.endedAt - b.endedAt).slice(-PER_BOT);
    const queue = (turn: TurnTiming) => turn.ms.queue ?? 0;
    out[botId] = {
      n: latest.length,
      firstMs: Math.round(median(latest.map((turn) => queue(turn) + (turn.ms.ttft ?? turn.ms.total!)))),
      doneMs: Math.round(median(latest.map((turn) => queue(turn) + turn.ms.total!))),
      failed: latest.filter((turn) => !turn.ok).length,
    };
  }
  return out;
}
