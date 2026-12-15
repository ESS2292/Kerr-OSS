import { describe, expect, it } from "vitest";
import { turnFooter, replyBefore } from "./turn-footer";
import type { Row } from "./client";

describe("turn footer", () => {
  const turns = [{ turnId: "a1", model: "claude-sonnet-5", seconds: 4.2, output: 210, tokensPerSecond: 50 }];
  it("names model, duration and speed for a turn the ledger knows", () => {
    expect(turnFooter("turn-a1", turns)).toBe("claude-sonnet-5 · 4.2 s · 50 tok/s");
    expect(turnFooter("turn-a1", [{ ...turns[0]!, seconds: 75, tokensPerSecond: null }])).toBe("claude-sonnet-5 · 1 min 15 s");
    expect(turnFooter("turn-zz", turns)).toBeNull();
  });
  it("finds the reply a turn ended with", () => {
    const rows: Row[] = [
      { kind: "agent", id: "1", at: 1, text: "first" },
      { kind: "turn", id: "turn-x", at: 2, ok: true },
      { kind: "user", id: "3", at: 3, text: "q" },
      { kind: "agent", id: "4", at: 4, text: "part one" },
      { kind: "tool", id: "5", at: 5, tool: { id: "5", title: "Read", summary: "", input: "{}", done: true, ok: true } },
      { kind: "agent", id: "6", at: 6, text: "part two" },
      { kind: "turn", id: "turn-y", at: 7, ok: true },
    ];
    expect(replyBefore(rows, "turn-y")).toBe("part one\n\npart two");
    expect(replyBefore(rows, "turn-x")).toBe("first");
    expect(replyBefore(rows, "nope")).toBe("");
  });
});
