import { describe, expect, it } from "vitest";
import { QualityGovernor } from "./brain-quality";

describe("QualityGovernor", () => {
  const run = (ms: number, frames: number, g: QualityGovernor) => { for (let i = 0; i < frames; i++) g.sample(ms); };

  it("keeps full quality while frames are fast", () => {
    const seen: number[] = [];
    const g = new QualityGovernor((l) => seen.push(l));
    run(16, 600, g);
    expect(g.level).toBe(2);
    expect(seen).toEqual([]);
  });

  it("steps down one level after a slow window, then to no post-processing", () => {
    const seen: number[] = [];
    const g = new QualityGovernor((l) => seen.push(l));
    run(40, 120, g);
    expect(g.level).toBe(1);
    run(40, 120, g);
    expect(seen).toEqual([1, 0]);
    run(40, 300, g);
    expect(g.level).toBe(0);
  });

  it("never climbs back up, so the scene does not flicker between levels", () => {
    const g = new QualityGovernor(() => {});
    run(40, 120, g);
    run(8, 2000, g);
    expect(g.level).toBe(1);
  });

  it("keeps full quality in a window capped at 30 fps when drawing is cheap", () => {
    const g = new QualityGovernor(() => {});
    for (let i = 0; i < 600; i++) g.sample(33.3, 4);
    expect(g.level).toBe(2);
  });

  it("steps down when frames are slow and drawing is heavy", () => {
    const g = new QualityGovernor(() => {});
    for (let i = 0; i < 90; i++) g.sample(40, 22);
    expect(g.level).toBe(1);
  });

  it("ignores single long frames such as tab switches", () => {
    const g = new QualityGovernor(() => {});
    for (let i = 0; i < 600; i++) g.sample(i % 50 === 0 ? 400 : 16);
    expect(g.level).toBe(2);
  });
});
