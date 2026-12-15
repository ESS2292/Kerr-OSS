import { describe, expect, it } from "vitest";
import { chatMarkdown } from "./chat-share";
import type { Chat } from "./chats-client";

const chat: Chat = {
  id: "c1", title: "Pick a database", createdAt: 0, updatedAt: 0,
  members: [{ instanceId: "a", model: "m1", label: "Claude", engine: "Claude Code", direct: false }, { instanceId: "b", model: "m2", label: "GPT", engine: "Codex", direct: false }],
  questions: [{
    id: "q1", text: "Postgres or SQLite?", at: 0, state: "done", step: "vote",
    posts: [
      { id: "p1", at: 0, memberKey: "a::m1", step: "answer", text: "Postgres." },
      { id: "p2", at: 0, memberKey: "b::m2", step: "answer", text: "SQLite to start." },
      { id: "p3", at: 0, memberKey: "b::m2", step: "answer", text: "", failed: "Too slow" },
    ],
    votes: [{ voter: "b::m2", label: "A", why: "It scales." }], out: [],
    outcome: { kind: "winner", memberKey: "a::m1", votes: 1, of: 2 },
  }],
};
const names: Record<string, string> = { "a::m1": "Claude", "b::m2": "GPT" };

describe("sharing a whole chat as Markdown", () => {
  it("keeps every question, each seat's reasoning, the votes and the result, and drops failed posts", () => {
    const md = chatMarkdown(chat, (k) => names[k] ?? k, new Date(2026, 11, 9));
    expect(md).toContain("# Pick a database");
    expect(md).toContain("## 1. Postgres or SQLite?");
    expect(md).toContain("**Winner:** Claude (1 of 2 votes)");
    expect(md).toContain("### GPT, Answer\n\nSQLite to start.");
    expect(md).toContain("- GPT: It scales.");
    expect(md).not.toContain("Too slow");
  });
});
