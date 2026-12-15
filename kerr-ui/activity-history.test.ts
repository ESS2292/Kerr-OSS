import { describe, expect, it } from "vitest";
import type { Session } from "./client";
import { addSample, DAY, heat, sampleAt, sampleOf, type Sample } from "./activity-history";

const s = (profileId: string, state: Session["state"]) => ({ profileId, state } as unknown as Session);

describe("activity history", () => {
  it("samples who works and who needs you", () => {
    expect(sampleOf([s("a", "running"), s("a", "running"), s("b", "needs-you"), s("c", "idle")], 5)).toEqual({ t: 5, run: { a: 2 }, need: ["b"] });
  });

  it("keeps one sample a minute for a day", () => {
    const now = 10 * DAY;
    let list = addSample([], { t: now - DAY - 1, run: {}, need: [] });
    list = addSample(list, { t: now - 60_000, run: {}, need: [] });
    list = addSample(list, { t: now - 30_000, run: {}, need: [] });
    list = addSample(list, { t: now, run: {}, need: [] });
    expect(list.map((x) => x.t)).toEqual([now - 60_000, now]);
    expect(addSample(list, { t: now + 60_000, run: {}, need: [] })[0]!.t).toBe(now - 60_000);
  });

  it("bins the day into heat and finds the moment nearest a time", () => {
    const now = 10 * DAY;
    const list: Sample[] = [{ t: now - 1000, run: { a: 2, b: 1 }, need: ["c"] }, { t: now - DAY / 2, run: { a: 1 }, need: [] }];
    const h = heat(list, now, 4);
    expect(h.map((b) => b.level)).toEqual([0, 0, 1, 3]);
    expect(h[3]!.alert).toBe(true);
    expect(sampleAt(list, now - 5 * 60_000)?.run).toEqual({ a: 2, b: 1 });
    expect(sampleAt(list, now - DAY / 4)).toBeNull();
  });
});
