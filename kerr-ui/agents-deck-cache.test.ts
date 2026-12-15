import { describe, expect, it } from "vitest";
import { rememberTurnAverage, rememberedTurnAverage, type TurnAverageCache } from "./AgentsDeck";

describe("agent stats turn cache", () => {
  it("misses, then remembers an average for 30 seconds", () => {
    const cache: TurnAverageCache = new Map();
    expect(rememberedTurnAverage(cache, "a\nb", 1_000)).toBeUndefined();
    rememberTurnAverage(cache, "a\nb", 18, 1_000);
    expect(rememberedTurnAverage(cache, "a\nb", 1_000 + 29_999)).toBe(18);
    expect(rememberedTurnAverage(cache, "a\nb", 1_000 + 30_000)).toBeUndefined();
  });

  it("keeps a cached empty average so a quiet agent is not fetched again", () => {
    const cache: TurnAverageCache = new Map();
    rememberTurnAverage(cache, "", null, 5_000);
    expect(rememberedTurnAverage(cache, "", 5_100)).toBeNull();
  });
});
