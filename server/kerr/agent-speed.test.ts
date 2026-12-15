import { describe, expect, it } from "vitest";
import type { TurnTiming } from "../perf/turn-record.ts";
import { agentSpeeds } from "./agent-speed.ts";

const NOW = 1_800_000_000_000;
const turn = (botId: string | null, ms: TurnTiming["ms"], over: Partial<TurnTiming> = {}): TurnTiming => ({
  turnId: null, threadId: null, botId, engine: "claudeAgent", startedAt: NOW - 60_000, endedAt: NOW - 30_000, ok: true, stop: "ok",
  ms, retries: 0, backoffMs: 0, tools: [], ...over,
});

describe("agentSpeeds", () => {
  it("takes each bot's median wait to first words and to the end, queue included", () => {
    const speeds = agentSpeeds([
      turn("fast", { queue: 100, ttft: 900, total: 2_000 }),
      turn("fast", { queue: 100, ttft: 1_900, total: 4_000 }),
      turn("fast", { queue: 100, ttft: 2_900, total: 6_000 }),
      turn("slow", { total: 90_000 }),
    ], NOW);
    expect(speeds.fast).toEqual({ n: 3, firstMs: 2_000, doneMs: 4_100, failed: 0 });
    expect(speeds.slow).toEqual({ n: 1, firstMs: 90_000, doneMs: 90_000, failed: 0 });
  });

  it("counts failed turns, and skips old and unowned ones", () => {
    expect(agentSpeeds([turn("a", { total: 95_000 }, { ok: false })], NOW).a).toEqual({ n: 1, firstMs: 95_000, doneMs: 95_000, failed: 1 });
    expect(agentSpeeds([
      turn("a", { total: 1_000 }, { endedAt: NOW - 4 * 24 * 60 * 60_000 }),
      turn(null, { total: 1_000 }),
    ], NOW)).toEqual({});
  });
});
