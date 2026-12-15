import { describe, expect, it } from "vitest";
import { relaxOrgLabels, type OrgLabelInput } from "./org-labels";

function overlaps(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): boolean {
  return Math.abs(a.x - b.x) < (a.width + b.width) / 2 - 1 && Math.abs(a.y - b.y) < (a.height + b.height) / 2 - 1;
}

describe("relaxOrgLabels", () => {
  it("separates clustered agent labels without overlaps and clamps inside viewport", () => {
    const clustered: OrgLabelInput[] = Array.from({ length: 12 }, (_, i) => ({
      id: `a-${i}`,
      anchorX: 480 + (i % 4) * 18,
      anchorY: 280 + Math.floor(i / 4) * 14,
      preferredX: 480 + (i % 4) * 18,
      preferredY: 280 + Math.floor(i / 4) * 14,
      width: 112,
      height: 36,
    }));

    const placed = relaxOrgLabels(clustered, 980, 600, { padding: 14, gap: 6, iterations: 16 });
    expect(placed).toHaveLength(12);

    let overlapCount = 0;
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i]!;
      expect(p.x - p.width / 2).toBeGreaterThanOrEqual(13);
      expect(p.x + p.width / 2).toBeLessThanOrEqual(980 - 13);
      expect(p.y - p.height / 2).toBeGreaterThanOrEqual(13);
      expect(p.y + p.height / 2).toBeLessThanOrEqual(600 - 13);
      for (let j = i + 1; j < placed.length; j++) {
        if (overlaps(p, placed[j]!)) overlapCount++;
      }
    }
    expect(overlapCount).toBe(0);
    expect(placed.some((p) => p.displaced)).toBe(true);
  });

  it("keeps pinned floor badges anchored while moving neighboring agent labels", () => {
    const inputs: OrgLabelInput[] = [
      { id: "floor-1", anchorX: 120, anchorY: 260, preferredX: 120, preferredY: 260, width: 110, height: 24, pinned: true },
      { id: "agent-1", anchorX: 130, anchorY: 262, preferredX: 130, preferredY: 262, width: 110, height: 34 },
    ];
    const placed = relaxOrgLabels(inputs, 960, 580, { padding: 12, gap: 6, iterations: 12 });
    const floor = placed.find((p) => p.id === "floor-1")!;
    const agent = placed.find((p) => p.id === "agent-1")!;
    expect(floor.x).toBe(120);
    expect(floor.y).toBe(260);
    expect(overlaps(floor, agent)).toBe(false);
  });
});
