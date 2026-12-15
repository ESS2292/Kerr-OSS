import { describe, expect, it } from "vitest";
import type { Chat } from "./chats.ts";
import { sidePrompt } from "./chats-side.ts";

const A = { instanceId: "a", model: "m", label: "Claude Opus", engine: "x", direct: true, seatName: "Claude" };
const chat: Chat = {
  id: "c", title: "t", createdAt: 0, updatedAt: 0, members: [A],
  questions: [{ id: "q1", text: "Which stack?", at: 1, state: "done", step: "answer", votes: [], out: [],
    posts: [{ id: "p", at: 2, memberKey: "a::m", step: "answer", text: "Use Postgres." }], outcome: { kind: "single", memberKey: "a::m" } }],
  side: [{ id: "s1", at: 3, memberKey: "a::m", text: "why?", reply: "It is boring tech." }],
};

describe("sidePrompt", () => {
  it("carries the room's answer and this seat's own side thread", () => {
    const p = sidePrompt(chat, "a::m", "and Redis?");
    expect(p).toContain("You are Claude");
    expect(p).toContain("Room's answer: Use Postgres.");
    expect(p).toContain("You said: It is boring tech.");
    expect(p).toContain("Their side question: and Redis?");
  });
});
