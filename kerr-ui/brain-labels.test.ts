import { describe, expect, it } from "vitest";
import { outsidePlacement } from "./brain-labels";

const W = 1000, H = 800, C = { x: 500, y: 400 }, box = { w: 120, h: 36 };
const place = (x: number, y: number) => outsidePlacement(x, y, C.x, C.y, box.w, box.h, W, H);

describe("outsidePlacement", () => {
  it("puts a label on the top dot wholly above it", () => {
    const p = place(500, 150);
    expect(p.y + box.h).toBeLessThanOrEqual(150);
    expect(p.x).toBe(500 - box.w / 2);
  });
  it("puts a label on the right dot wholly to its right", () => {
    const p = place(850, 400);
    expect(p.x).toBeGreaterThanOrEqual(850);
    expect(p.y).toBe(400 - box.h / 2);
  });
  it("puts a label on the left dot wholly to its left", () => {
    expect(place(150, 400).x + box.w).toBeLessThanOrEqual(150);
  });
  it("puts a label on the bottom dot wholly below it", () => {
    expect(place(500, 650).y).toBeGreaterThanOrEqual(650);
  });
  it("keeps a label inside the view", () => {
    const p = place(990, 10);
    expect(p.x + box.w).toBeLessThanOrEqual(W);
    expect(p.y).toBeGreaterThanOrEqual(0);
  });
});
