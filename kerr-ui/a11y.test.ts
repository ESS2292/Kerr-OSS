import { describe, expect, it } from "vitest";
import { nextTabIndex } from "./a11y";

describe("tab keyboard navigation", () => {
  it("wraps in both directions", () => {
    expect(nextTabIndex(0, 4, "ArrowRight")).toBe(1);
    expect(nextTabIndex(3, 4, "ArrowRight")).toBe(0);
    expect(nextTabIndex(0, 4, "ArrowLeft")).toBe(3);
    expect(nextTabIndex(1, 4, "ArrowLeft")).toBe(0);
  });

  it("supports vertical tabs and Home/End", () => {
    expect(nextTabIndex(0, 4, "ArrowDown")).toBe(1);
    expect(nextTabIndex(1, 4, "ArrowUp")).toBe(0);
    expect(nextTabIndex(2, 4, "Home")).toBe(0);
    expect(nextTabIndex(2, 4, "End")).toBe(3);
  });

  it("ignores other keys and empty lists", () => {
    expect(nextTabIndex(0, 4, "Enter")).toBeNull();
    expect(nextTabIndex(0, 0, "ArrowRight")).toBeNull();
  });
});
