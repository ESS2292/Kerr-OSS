import { describe, expect, it } from "vitest";
import { estimateLine, estimateRun, payerOf } from "./run-estimate";

const seat = (engine: string, model: string, direct = false) => ({ engine, model, direct });
const four = [seat("Claude Code", "claude-opus-5-5"), seat("Codex", "gpt-6.2"), seat("Gemini", "gemini-4"), seat("OpenCode", "ollama::qwen2.5-coder:7b")];

describe("the cost preview before a Chats question", () => {
  it("counts one call per seat for Quick Compare and up to four for Discuss + Vote", () => {
    expect(estimateRun("compare", four).calls).toBe(4);
    const consensus = estimateRun("consensus", four);
    expect(consensus.calls).toBe(16);
    expect(consensus.upTo).toBe(true);
    expect(consensus.tokens).toBeGreaterThan(estimateRun("compare", four).tokens * 3);
  });

  it("says who pays: a local model is free, a direct API key is pay-per-token, the rest use a plan", () => {
    expect(payerOf(seat("OpenCode", "ollama::llama3")).kind).toBe("local");
    expect(payerOf(seat("OpenAI", "gpt-6", true)).kind).toBe("metered");
    expect(payerOf(seat("Claude Code", "claude-opus-5-5")).name).toBe("your Claude Code plan");
  });

  it("reads as one plain line, pay-per-token first", () => {
    const line = estimateLine(estimateRun("compare", [{ ...seat("Claude Code", "claude", true), payer: "plan" }, { ...seat("OpenAI", "gpt"), payer: "metered" }]));
    expect(line).toBe("~2 model calls · ~3k tokens · about 25 s · OpenAI pay-per-token, your Claude Code plan");
  });
  it("marks a saved seat with no current catalog billing as unconfirmed", () => {
    expect(estimateLine(estimateRun("compare", [seat("Saved engine", "m")]))).toContain("Saved engine billing unconfirmed");
  });
});
