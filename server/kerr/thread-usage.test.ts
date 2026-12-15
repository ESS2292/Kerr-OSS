import { describe, expect, it } from "vitest";
import type { UsageRow } from "../usage-ledger.ts";
import { summarizeThread, threadEvidence } from "./thread-usage.ts";

const row = (o: Partial<UsageRow>): UsageRow => ({ at: "2026-11-30T10:00:00.000Z", botId: "b", botName: "Coder", threadId: "t1", instanceId: "claude", driverKind: "claude", model: "sonnet", input: 0, output: 0, costUsd: 0, trigger: { kind: "user" } as UsageRow["trigger"], ...o });

describe("one session's usage from the ledger", () => {
  it("adds up tokens, cost and tool calls for the thread only", () => {
    const out = summarizeThread([
      row({ input: 1000, output: 200, cachedInput: 300, cacheWrite: 50, reasoning: 40, costUsd: 0.02, tools: 3, toolErrors: 1, turnId: "a", startedAt: "2026-11-30T10:00:00.000Z", endedAt: "2026-11-30T10:00:04.000Z" }),
      row({ at: "2026-11-30T10:05:00.000Z", input: 500, output: 100, costUsd: null, model: "opus", turnId: "b", startedAt: "2026-11-30T10:05:00.000Z", endedAt: "2026-11-30T10:05:02.000Z" }),
      row({ threadId: "other", input: 9999 }),
    ], "t1");
    expect(out).toMatchObject({ input: 1500, output: 300, cachedInput: 300, cacheWrite: 50, reasoning: 40, cost: 0.02, unpriced: 1, tools: 3, toolErrors: 1, models: ["sonnet", "opus"], first: "2026-11-30T10:00:00.000Z", last: "2026-11-30T10:05:00.000Z" });
    expect(out.turns).toEqual([
      { turnId: "a", model: "sonnet", seconds: 4, output: 200, tokensPerSecond: 50 },
      { turnId: "b", model: "opus", seconds: 2, output: 100, tokensPerSecond: 50 },
    ]);
  });
  it("is empty for a thread with no rows", () => {
    expect(summarizeThread([], "t1")).toMatchObject({ input: 0, output: 0, cost: 0, models: [], turns: [], first: null, last: null });
  });
  it("keeps estimate, reported and unknown amounts distinct without exposing other sessions", () => {
    const evidence = threadEvidence([
      row({ threadId: "hidden", costUsd: 999 }),
      row({ turnId: "run-a", billing: "metered", costUsd: 0.04, costSource: "estimated" }),
      row({ turnId: "run-b", billing: "subscription", costUsd: null }),
      row({ turnId: "run-c", costUsd: 0.02 }),
    ], "t1");
    expect(evidence.map(item => [item.turnId, item.costSource, item.costUsd, item.billing])).toEqual([
      ["run-c", "reported", 0.02, null], ["run-b", null, null, "subscription"], ["run-a", "estimated", 0.04, "metered"],
    ]);
  });
});
