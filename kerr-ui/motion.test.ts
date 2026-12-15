import { describe, expect, it } from "vitest";
import { elasticMidpoint, type PillBox } from "./motion";

describe("elastic liquid-pill geometry", () => {
  it("stretches the leading right edge to target first when moving left to right", () => {
    const from: PillBox = { l: 10, t: 4, w: 60, h: 28 };
    const to: PillBox = { l: 150, t: 4, w: 70, h: 28 };
    const mid = elasticMidpoint(from, to, 0.85);
    // Leading right edge reaches destination right edge (220) while left edge lags behind destination
    expect(mid.l + mid.w).toBeCloseTo(220, 1);
    expect(mid.l).toBeGreaterThan(from.l);
    expect(mid.l).toBeLessThan(to.l);
    expect(mid.w).toBeGreaterThan(to.w);
    expect(mid.t).toBe(4);
    expect(mid.h).toBe(28);
  });

  it("stretches the leading left edge first when moving right to left", () => {
    const from: PillBox = { l: 150, t: 4, w: 70, h: 28 };
    const to: PillBox = { l: 10, t: 4, w: 60, h: 28 };
    const mid = elasticMidpoint(from, to, 0.85);
    expect(mid.l).toBeCloseTo(10, 1);
    expect(mid.l + mid.w).toBeGreaterThan(to.l + to.w);
    expect(mid.l + mid.w).toBeLessThan(from.l + from.w);
  });

  it("stretches vertically for sidebar navigation rows", () => {
    const from: PillBox = { l: 8, t: 10, w: 180, h: 32 };
    const to: PillBox = { l: 8, t: 130, w: 180, h: 32 };
    const mid = elasticMidpoint(from, to, 0.85);
    expect(mid.t + mid.h).toBeCloseTo(162, 1);
    expect(mid.t).toBeGreaterThan(from.t);
    expect(mid.t).toBeLessThan(to.t);
    expect(mid.h).toBeGreaterThan(to.h);
    expect(mid.l).toBe(8);
    expect(mid.w).toBe(180);
  });
});
