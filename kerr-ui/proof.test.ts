import { describe, expect, it } from "vitest";
import { proofLabel, proofState, revisionOf, type Proof } from "./proof";

const file = (line: string) => ({ path: "src/a.ts", hunks: [{ id: "h1", header: "@@ -1 +1 @@", lines: ["-old", `+${line}`] }] });

describe("proof attached to a diff", () => {
  it("keeps a pass only for the revision it ran on; editing the hunk makes it stale", () => {
    const r3 = revisionOf(file("label = engine.confirmedMode"));
    const pass: Proof = { path: "src/a.ts", revision: r3, requirement: "Badge matches effective permission", command: "pnpm test", status: "passed", output: "ok", ranAt: 1, exitCode: 0 };
    expect(proofState(pass, r3)).toBe("passed");
    const r4 = revisionOf(file("label = engine.confirmedMode ?? 'ask'"));
    expect(r4).not.toBe(r3);
    expect(proofState(pass, r4)).toBe("stale");
    expect(proofLabel("stale", pass)).toMatch(/changed since/);
  });
  it("keeps failed and skipped apart from passed, and none when nothing ran", () => {
    const r = revisionOf(file("x"));
    expect(proofState({ path: "src/a.ts", revision: r, requirement: "", command: "", status: "skipped", output: "no fixture", ranAt: 1, exitCode: null }, r)).toBe("skipped");
    expect(proofState({ path: "src/a.ts", revision: r, requirement: "", command: "t", status: "failed", output: "1 failed", ranAt: 1, exitCode: 1 }, r)).toBe("failed");
    expect(proofState(undefined, r)).toBe("none");
  });
});
