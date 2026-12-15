import { describe, expect, it } from "vitest";
import { finalReview } from "./crew-review";
import type { Job } from "./crew-engine";

const job = (extra: Partial<Job> = {}): Job => ({
  id: "j", repo: "/r", title: "T", request: "", reviewLevel: "split-and-final", lead: "a", maxRounds: 3, createdAt: 0, log: [], state: "final-review",
  crew: [{ id: "a", name: "Claude", model: "opus", engine: "claude" }, { id: "b", name: "Codex", model: "gpt-6", engine: "codex" }],
  parts: [{ id: "p1", title: "Focus fix", detail: "", writer: "a", reviewer: "b", state: "approved", rounds: 0, commit: "abc123def456" }, { id: "p2", title: "Copy", detail: "", writer: "a", reviewer: "a", state: "approved", rounds: 0 }],
  ...extra,
});

describe("crew final review", () => {
  it("names writer, reviewer and the tested commit, and flags a self-review as not independent", () => {
    const r = finalReview(job({ verification: [{ stage: "merge", ok: true, code: 0, timedOut: false, durationMs: 10, commit: "fff000" }] }));
    expect(r.rows[0]).toMatchObject({ writer: "Claude", reviewer: "Codex", independent: true, commit: "abc123def456" });
    expect(r.rows[1]!.independent).toBe(false);
    expect(r.testedCommit).toBe("fff000");
    expect(r.blocked).toBeNull();
  });
  it("holds approval on a failed check, or on a required check that never passed", () => {
    expect(finalReview(job({ verification: [{ stage: "merge", ok: false, code: 1, timedOut: false, durationMs: 10 }] })).blocked).toMatch(/failed/);
    expect(finalReview(job({ verificationCommand: "pnpm test", verification: [] })).blocked).toMatch(/not passed/);
  });
  it("blocks approval when offered tree differs from tested tree and surfaces overlapping files", () => {
    const r = finalReview(job({
      testedTreeHash: "111111111111",
      mergeTreeHash: "222222222222",
      mergeOverlaps: [{ file: "src/shared.ts", owners: ["kerr/a", "kerr/b"] }],
    }));
    expect(r.treeMatches).toBe(false);
    expect(r.blocked).toMatch(/changed after verification/i);
    expect(r.overlaps).toEqual([{ file: "src/shared.ts", owners: ["kerr/a", "kerr/b"] }]);
  });
});
