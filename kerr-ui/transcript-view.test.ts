import { describe, expect, it } from "vitest";
import type { Row } from "./client";
import { needsThinkingRow, shapeTranscript, toolsLabel, viewModeOrDefault, workedFor } from "./transcript-view";

const tool = (id: string, title: string, ok = true, done = true): Row => ({ kind: "tool", id, at: 0, tool: { id, title, summary: "", input: "", done, ok } });
const rows: Row[] = [
  { kind: "user", id: "u1", at: 0, text: "fix it" },
  { kind: "agent", id: "a1", at: 0, text: "Looking." },
  tool("t1", "Read RouteState.kt"),
  tool("t2", "Read Guidance.kt"),
  tool("t3", "Edit RouteState.kt", false),
  { kind: "agent", id: "a2", at: 0, text: "Fixed." },
  { kind: "turn", id: "turn1", at: 0, ok: true },
  { kind: "user", id: "u2", at: 0, text: "run tests" },
  tool("t4", "Run gradle test", true, false),
  { kind: "ask", id: "q1", at: 0, requestId: "r", tool: "bash", summary: "run", question: false, choices: [], allowSession: true },
];
const ids = (items: ReturnType<typeof shapeTranscript>) => items.map((i) => (i.kind === "row" ? `${i.row.id}${i.open ? "*" : ""}` : `[${i.tools.map((t) => t.id).join(",")}]`));

describe("transcript view modes", () => {
  it("defaults to Thinking and preserves an explicit choice", () => {
    expect(viewModeOrDefault(null)).toBe("summary");
    expect(viewModeOrDefault("normal")).toBe("normal");
    expect(viewModeOrDefault("verbose")).toBe("verbose");
  });
  it("asks for a standalone thinking row only when no tool group or output is visible", () => {
    const [user] = shapeTranscript([rows[0]!], "summary");
    const [tools] = shapeTranscript(rows.slice(2, 5), "summary");
    const agent = shapeTranscript([rows[0]!, rows[5]!], "summary").at(-1);
    expect(needsThinkingRow("summary", true, user)).toBe(true);
    expect(needsThinkingRow("summary", true, undefined)).toBe(true);
    expect(needsThinkingRow("summary", true, tools)).toBe(false);
    expect(needsThinkingRow("summary", true, agent)).toBe(false);
    expect(needsThinkingRow("summary", false, user)).toBe(false);
    expect(needsThinkingRow("normal", true, user)).toBe(false);
  });
  it("verbose shows everything with tool calls open", () => {
    expect(ids(shapeTranscript(rows, "verbose"))).toEqual(["u1", "a1", "t1*", "t2*", "t3*", "a2", "turn1", "u2", "t4*", "q1"]);
  });
  it("normal folds runs of tool calls, leaves a single call alone", () => {
    expect(ids(shapeTranscript(rows, "normal"))).toEqual(["u1", "a1", "[t1,t2,t3]", "a2", "turn1", "u2", "t4", "q1"]);
  });
  it("summary keeps the ask, what needs you and the final answer, with one tools line per turn", () => {
    expect(ids(shapeTranscript(rows, "summary"))).toEqual(["u1", "[t1,t2,t3]", "a2", "u2", "q1", "[t4]"]);
  });
  it("counts failed and running calls in a group", () => {
    const [g] = shapeTranscript(rows.slice(2, 5), "normal");
    expect(g).toMatchObject({ kind: "tools", failed: 1, running: 0 });
  });
  it("times a run from its first call to the row after it", () => {
    const timed: Row[] = [
      { kind: "tool", id: "x1", at: 1_000, tool: { id: "x1", title: "Read a", summary: "", input: "", done: true, ok: true } },
      { kind: "tool", id: "x2", at: 60_000, tool: { id: "x2", title: "Edit a", summary: "", input: "", done: true, ok: true } },
      { kind: "agent", id: "y", at: 195_000, text: "Done." },
    ];
    expect(shapeTranscript(timed, "normal")[0]).toMatchObject({ kind: "tools", seconds: 194 });
    expect([workedFor(194, false), workedFor(42, false), workedFor(0, false), workedFor(5, true), workedFor(120, false)])
      .toEqual(["Thought for 3m 14s", "Thought for 42s", "Thought", "Thinking…", "Thought for 2m"]);
  });
  it("labels a run by verb", () => {
    expect(toolsLabel(rows.slice(2, 5) as never)).toBe("Read 2 · Edit");
  });
});
