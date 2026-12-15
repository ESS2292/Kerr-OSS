import { describe, expect, it } from "vitest";
import type { Part } from "./crew-engine";
import { partStop, trunkStop } from "./crew-map";

const part = (state: Part["state"], rounds = 0) => ({ id: "p", title: "p", detail: "", writer: "w", reviewer: "r", state, rounds }) as Part;

describe("crew map", () => {
  it("puts each part's train at its station", () => {
    expect(partStop(part("waiting"), { state: "working" })).toEqual({ stop: 0, failed: false });
    expect(partStop(part("writing"), { state: "working" })).toEqual({ stop: 1, failed: false });
    expect(partStop(part("revising", 1), { state: "working" })).toEqual({ stop: 1, failed: false });
    expect(partStop(part("reviewing"), { state: "working" })).toEqual({ stop: 2, failed: false });
    expect(partStop(part("approved"), { state: "working" })).toEqual({ stop: 3, failed: false });
    expect(partStop(part("failed", 1), { state: "needs-you" })).toEqual({ stop: 2, failed: true });
  });

  it("runs approved parts on with the job past the merge", () => {
    expect(partStop(part("approved"), { state: "merging" }).stop).toBe(4);
    expect(partStop(part("approved"), { state: "done" }).stop).toBe(6);
    expect(trunkStop({ state: "working" })).toBeNull();
    expect(trunkStop({ state: "final-review" })).toBe(5);
  });
});
