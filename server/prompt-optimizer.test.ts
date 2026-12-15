import { describe, expect, it } from "vitest";
import {
  buildOptimizerPrompt,
  normalizeOptimizerReply,
  optimizerRewriteIsSafe,
  optimizerReferences,
  OPTIMIZER_CONTEXT_CHARS,
} from "./prompt-optimizer.ts";

describe("prompt optimizer", () => {
  it("builds a bounded rewrite request with the draft and recent context", () => {
    const draft = "fix the auth thing and make tests pass";
    const context = ["old context that should fall out", "recent answer"];
    const built = buildOptimizerPrompt(draft, context, "abc123");
    expect(built.system).toMatch(/do not add requirements/i);
    expect(built.prompt).toContain(draft);
    expect(built.prompt).toContain("recent answer");
    expect(built.prompt).toContain("draft-abc123");
    expect(built.prompt.length).toBeLessThan(OPTIMIZER_CONTEXT_CHARS + 2_000);
  });

  it("strips a model wrapper but keeps the user's own XML structure", () => {
    expect(normalizeOptimizerReply("<rewrite>Fix the tests.</rewrite>", "fix tests")).toBe("Fix the tests.");
    expect(normalizeOptimizerReply('"Fix the tests."', "fix tests")).toBe("Fix the tests.");
    const xml = "<task>keep this</task>";
    expect(normalizeOptimizerReply(`<rewrite>${xml}</rewrite>`, xml)).toBe(xml);
  });

  it("requires @file and paste references to survive unchanged", () => {
    const before = "Review @src/auth.ts and @src/auth.test.ts\n[Pasted text #1 · 12 lines]";
    expect(optimizerReferences(before)).toEqual(["@src/auth.test.ts", "@src/auth.ts", "[Pasted text #1 · 12 lines]"]);
    expect(optimizerRewriteIsSafe(before, "Review @src/auth.ts and @src/auth.test.ts carefully\n[Pasted text #1 · 12 lines]")).toBe(true);
    expect(optimizerRewriteIsSafe(before, "Review @src/auth.ts carefully\n[Pasted text #1 · 12 lines]")).toBe(false);
    expect(optimizerRewriteIsSafe(before, "Review @src/auth.ts and @src/auth.test.ts carefully")).toBe(false);
    expect(optimizerRewriteIsSafe(before, "")).toBe(false);
  });
});