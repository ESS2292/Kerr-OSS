import { describe, expect, it } from "vitest";
import { MODE_OUTCOMES, orderedOutcomes } from "./mode-finder";

describe("find a room mode", () => {
  it("reaches all ten modes from an outcome, once each", () => {
    const modes = MODE_OUTCOMES.map((o) => o.mode);
    expect(new Set(modes)).toEqual(new Set(["consensus", "evidence", "debate", "research", "compare", "brainstorm", "boardroom", "premortem", "workshop", "forecast"]));
    expect(modes).toHaveLength(10);
  });
  it("puts the last used mode first and flags what a mode needs before Send", () => {
    expect(orderedOutcomes("premortem")[0]!.mode).toBe("premortem");
    expect(orderedOutcomes(null)[0]!.mode).toBe("consensus");
    expect(MODE_OUTCOMES.find((o) => o.mode === "evidence")!.needs).toMatch(/sources/);
  });
});
