// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { framePacer } from "./frame-pace";

describe("framePacer", () => {
  it("draws at most once per budget", () => {
    const p = framePacer(30);
    expect(p.due(1000)).toBe(true);
    expect(p.due(1010)).toBe(false);
    expect(p.due(1034)).toBe(true);
    p.dispose();
  });
});
