import { describe, expect, it } from "vitest";
import type { Row, Session } from "./client";
import { agentMood, isRiskyAsk, itemIndexAt, latestStep, recoveredFailures, streamingKey, transcriptMarks } from "./liveliness";
import { shapeTranscript } from "./transcript-view";

const s = (threadId: string, profileId: string, state: Session["state"]): Session => ({ threadId, profileId, title: "Fix the build", state } as unknown as Session);
const tool = (id: string, at: number, title: string, ok = true, done = true): Row => ({ kind: "tool", id, at, tool: { id, title, summary: "src/a.ts", input: "{}", done, ok } });

describe("liveliness", () => {
  it("reads an agent's mood: needs you, writing, thinking, idle", () => {
    const sessions = [s("t1", "a", "running"), s("t2", "b", "running"), s("t3", "c", "needs-you"), s("t4", "c", "running"), s("t5", "d", "idle")];
    const streaming = new Set(["t2"]);
    expect(agentMood("a", sessions, streaming)).toBe("thinking");
    expect(agentMood("b", sessions, streaming)).toBe("writing");
    expect(agentMood("c", sessions, streaming)).toBe("needs-you");
    expect(agentMood("d", sessions, streaming)).toBe("idle");
    expect(streamingKey({ b: "x", a: "y", c: "" })).toBe("a\nb");
  });

  it("names a working session's latest step", () => {
    expect(latestStep(s("t", "a", "running"), [tool("1", 1, "Edit")], false)).toBe("Edit src/a.ts");
    expect(latestStep(s("t", "a", "running"), undefined, false)).toBe("Working on Fix the build");
    expect(latestStep(s("t", "a", "running"), [tool("1", 1, "Edit")], true)).toBe("Writing a reply");
  });

  it("marks a failure recovered when the same tool later succeeds", () => {
    const rows = [tool("1", 1, "Bash", false), tool("2", 2, "Read"), tool("3", 3, "Bash"), tool("4", 4, "Edit", false)];
    expect([...recoveredFailures(rows)]).toEqual(["1"]);
  });

  it("asks for a hold only on approvals that destroy or publish", () => {
    expect(isRiskyAsk("Bash", "rm -rf dist")).toBe(true);
    expect(isRiskyAsk("Bash", "git push origin main")).toBe(true);
    expect(isRiskyAsk("Bash", "git reset --hard HEAD~1")).toBe(true);
    expect(isRiskyAsk("Edit", "src/app.ts")).toBe(false);
    expect(isRiskyAsk("Bash", "pnpm test")).toBe(false);
  });

  it("finds a transcript's notable moments and the item at a checkpoint", () => {
    const rows: Row[] = [{ kind: "user", id: "u", at: 1, text: "go" }, tool("1", 2, "Edit"), tool("2", 3, "Bash", false), { kind: "agent", id: "a", at: 9, text: "done" }];
    const items = shapeTranscript(rows, "normal");
    expect(transcriptMarks(items)).toEqual([{ index: 0, kind: "you" }, { index: 1, kind: "fail" }]);
    expect(itemIndexAt(items, 5)).toBe(2);
    expect(itemIndexAt(items, 99)).toBe(2);
  });
});
