import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QuestionView } from "./ChatsTab";
import type { Chat, Question } from "./chats-client";

const chat: Chat = {
  id: "c1",
  title: "Decision",
  createdAt: 0,
  updatedAt: 0,
  members: [
    { instanceId: "a", model: "m", label: "Kimi", engine: "Kimi", direct: true },
    { instanceId: "b", model: "m", label: "Claude", engine: "Claude", direct: true },
  ],
  questions: [],
};

const running: Question = {
  id: "q1",
  text: "Choose a plan",
  at: 1_000,
  state: "running",
  step: "discuss1",
  mode: "consensus",
  out: [],
  votes: [],
  posts: [
    { id: "p1", at: 2_000, memberKey: "a::m", step: "answer", text: "INTERMEDIATE_ANSWER" },
    { id: "p2", at: 3_000, memberKey: "b::m", step: "discuss1", text: "SIDE_DISCUSSION" },
  ],
  liveDrafts: { "a::m": { step: "discuss1", text: "LIVE_DRAFT" } },
  stepProgress: { step: "discuss1", done: 1, total: 2 },
};

const done: Question = {
  ...running,
  state: "done",
  step: "vote",
  posts: [
    ...running.posts,
    { id: "p3", at: 32_000, memberKey: "a::m", step: "final", text: "FINAL_ANSWER" },
  ],
  liveDrafts: undefined,
  stepProgress: undefined,
  outcome: { kind: "winner", memberKey: "a::m", votes: 1, of: 2 },
};

const render = (q: Question) => renderToStaticMarkup(createElement(QuestionView, {
  q,
  chat,
  nameOf: (key: string) => (key === "a::m" ? "Kimi" : "Claude"),
  indexOf: () => 0,
  running: q.state === "running",
  onPick: () => {},
  onEscalate: () => {},
}));

describe("Chat thinking state", () => {
  it("keeps background posts and live drafts collapsed while running", () => {
    const html = render(running);
    expect(html).toContain("Thinking…");
    expect(html).toContain("Show live steps");
    expect(html).not.toContain("INTERMEDIATE_ANSWER");
    expect(html).not.toContain("SIDE_DISCUSSION");
    expect(html).not.toContain("LIVE_DRAFT");
  });

  it("keeps the final answer visible and the room log collapsed when done", () => {
    const html = render(done);
    expect(html).toContain("Thought for 31s");
    expect(html).toContain("FINAL_ANSWER");
    expect(html).toContain("See every seat&#x27;s replies");
    expect(html).not.toContain("SIDE_DISCUSSION");
  });

  it("keeps Quick Compare answers visible with a finished thinking row", () => {
    const compare: Question = {
      ...done,
      mode: "compare",
      posts: [
        { id: "c1", at: 2_000, memberKey: "a::m", step: "answer", text: "FINAL_ANSWER" },
        { id: "c2", at: 2_500, memberKey: "b::m", step: "answer", text: "INTERMEDIATE_ANSWER" },
        { id: "c3", at: 32_000, memberKey: "a::m", step: "final", text: "FINAL_ANSWER" },
      ],
      outcome: { kind: "compare", memberKeys: ["a::m", "b::m"] },
    };
    const html = render(compare);
    expect(html).toContain("Thought for 31s");
    expect(html).toContain("FINAL_ANSWER");
    expect(html).toContain("INTERMEDIATE_ANSWER");
    expect(html).not.toContain("SIDE_DISCUSSION");
  });
});
