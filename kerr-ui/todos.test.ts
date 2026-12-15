import { describe, expect, it } from "vitest";
import { latestTodos, type Row } from "./client";

const tool = (id: string, title: string, input: string): Row => ({ kind: "tool", id, at: 0, tool: { id, title, summary: "", input, done: true, ok: true } });

describe("latestTodos", () => {
  it("reads Claude's TodoWrite and Codex's update_plan, newest first, skipping cut-off previews", () => {
    const rows: Row[] = [
      tool("1", "TodoWrite", JSON.stringify({ todos: [{ content: "old", status: "completed" }] })),
      tool("2", "update_plan", JSON.stringify({ plan: [{ step: "Write tests", status: "completed" }, { step: "Implement", status: "in_progress" }, { step: "Ship" }] })),
      tool("3", "TodoWrite", '{"todos":[{"content":"cut'),
      tool("4", "Bash", "{}"),
    ];
    expect(latestTodos(rows)).toEqual([
      { content: "Write tests", status: "completed" },
      { content: "Implement", status: "in_progress" },
      { content: "Ship", status: "pending" },
    ]);
  });
  it("is null with no to-do list", () => {
    expect(latestTodos([tool("1", "Read", "{}")])).toBeNull();
  });
});
