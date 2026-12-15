import { describe, expect, it } from "vitest";
import { mergePrompt } from "./manager.ts";
import type { BurstChild } from "./store.ts";

const child = (title: string, result: string): BurstChild => ({
  burstId: "b1",
  seq: 0,
  title,
  item: title,
  status: "done",
  attempts: 1,
  restarts: 0,
  result,
});

describe("burst validation gate prompt", () => {
  it("explicitly reports passed, failed, and skipped verification states", () => {
    const passed = mergePrompt(
      { task: "Ship feature" },
      [child("Part A", "done")],
      [],
      0,
      { ok: true, status: "passed", command: "tsc --noEmit", durationMs: 420, errorCount: 0, errors: [] },
    );
    expect(passed).toContain("[Validation gate PASSED: tsc --noEmit (420ms)]");

    const failed = mergePrompt(
      { task: "Ship feature" },
      [child("Part A", "done")],
      [],
      0,
      { ok: false, status: "failed", command: "tsc --noEmit", durationMs: 510, errorCount: 1, errors: ["a.ts(1,1): error TS2322"] },
    );
    expect(failed).toContain("[Validation gate FAILED: tsc --noEmit (1 error)]");
    expect(failed).toContain("Do NOT claim success");

    const skipped = mergePrompt(
      { task: "Ship feature" },
      [child("Part A", "done")],
      [],
      0,
      { ok: false, status: "skipped", command: "", durationMs: 0, errorCount: 0, errors: [], skipped: "No supported verifier found in folder." },
    );
    expect(skipped).toContain("[Validation gate SKIPPED:");
    expect(skipped).toContain("Do NOT claim the build was verified");
  });
});
