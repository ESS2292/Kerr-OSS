import { describe, expect, it } from "vitest";
import type { FileChange } from "./diff-view";
import { churn, constellation, groupOf } from "./constellation-layout";

const file = (path: string, add: number, del = 0, status: FileChange["status"] = "modified"): FileChange =>
  ({ path, status, binary: false, hunks: [{ id: path, header: "@@", lines: [...Array.from({ length: add }, () => "+x"), ...Array.from({ length: del }, () => "-y"), " z"] }] });

describe("constellation", () => {
  it("counts churn and groups by the first folders", () => {
    expect(churn(file("a.ts", 3, 2))).toEqual({ added: 3, removed: 2 });
    expect(groupOf("README.md")).toBe(".");
    expect(groupOf("src/app.ts")).toBe("src");
    expect(groupOf("src/lib/deep/x.ts")).toBe("src/lib");
  });

  it("draws the same sky for the same change, inside the frame, biggest change brightest", () => {
    const files = [file("src/a.ts", 40, 10), file("src/b.ts", 1), file("server/x.ts", 5), file("README.md", 2, 0, "added")];
    const sky = constellation(files);
    expect(sky).toEqual(constellation([...files].reverse()));
    expect(sky.map((g) => g.name)).toEqual([".", "server", "src"]);
    const stars = sky.flatMap((g) => g.stars);
    expect(stars).toHaveLength(4);
    for (const s of stars) { expect(s.x).toBeGreaterThanOrEqual(4); expect(s.x).toBeLessThanOrEqual(96); expect(s.y).toBeGreaterThanOrEqual(4); expect(s.y).toBeLessThanOrEqual(96); }
    const big = stars.find((s) => s.path === "src/a.ts")!;
    expect(big.glow).toBe(1);
    expect(stars.every((s) => s === big || s.r < big.r)).toBe(true);
  });
});
