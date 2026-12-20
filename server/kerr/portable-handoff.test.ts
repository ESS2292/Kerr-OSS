import { describe, expect, it } from "vitest";
import { buildPortableHandoff, resolveHandoffTokenCap } from "./portable-handoff.ts";

describe("portable context handoff", () => {
  it("resolves token cap from explicit arg or KERR_CONTEXT_HANDOFF_TOKEN_CAP env", () => {
    expect(resolveHandoffTokenCap(undefined, {})).toBe(16_000);
    expect(resolveHandoffTokenCap(undefined, { KERR_CONTEXT_HANDOFF_TOKEN_CAP: "4096" })).toBe(4096);
    expect(resolveHandoffTokenCap(2048, { KERR_CONTEXT_HANDOFF_TOKEN_CAP: "9999" })).toBe(2048);
  });

  it("preserves original user goal, newest turns, and intact nextUserPrompt while stripping reasoning and raw tool dumps", () => {
    const turns = [
      { role: "user" as const, text: "Original goal: migrate auth to PKCE" },
      { role: "tool" as const, text: "HUGE RAW TOOL PAYLOAD ".repeat(200) }, // omitted since no commandSummary
      { role: "tool" as const, text: "raw", commandSummary: "pnpm test passed (42/42)" },
      ...Array.from({ length: 18 }, (_, i) => ({
        role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
        text: `<thinking>internal secret chain ${i}</thinking>Turn ${i}: ${"detail ".repeat(80)}`,
      })),
    ];

    const nextPrompt = "CRITICAL NEW INSTRUCTION: Now add PKCE code_verifier tests and do not touch login.ts.";
    const res = buildPortableHandoff({
      fromProvider: "claude",
      toProvider: "codex",
      toModel: "gpt-5.4",
      turns,
      nextUserPrompt: nextPrompt,
      tokenCap: 900,
    });

    expect(res.finalPrompt.endsWith(nextPrompt)).toBe(true);
    expect(res.summaryBlock).toContain("Original goal: migrate auth to PKCE");
    expect(res.summaryBlock).toContain("from claude -> codex (gpt-5.4)");
    expect(res.summaryBlock).not.toContain("internal secret chain");
    expect(res.summaryBlock).not.toContain("HUGE RAW TOOL PAYLOAD");
    expect(res.omittedTurns).toBeGreaterThan(0);
    expect(res.summaryBlock).toContain("omitted to fit 900-token handoff budget");
  });

  it("never truncates nextUserPrompt even if it exceeds tokenCap", () => {
    const hugePrompt = "Z".repeat(5000);
    const res = buildPortableHandoff({
      toProvider: "gemini",
      turns: [{ role: "user", text: "Earlier" }],
      nextUserPrompt: hugePrompt,
      tokenCap: 512,
    });
    expect(res.finalPrompt.endsWith(hugePrompt)).toBe(true);
  });
});
