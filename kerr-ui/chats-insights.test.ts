import { describe, expect, it } from "vitest";
import type { Chat, Question } from "./chats-client";
import { agreementOf, decisionsOf, lanesOf, missionCard, quoteDraft, settledAnswer, sortMission, sourcesOf, stancesOf } from "./chats-insights";

const A = { instanceId: "a", model: "m1", label: "Claude", engine: "x", direct: true };
const B = { instanceId: "b", model: "m2", label: "GPT", engine: "x", direct: true };
const kA = "a::m1";
const kB = "b::m2";
const q = (over: Partial<Question>): Question => ({ id: "q1", text: "Which?", at: 1, state: "done", step: "final", posts: [], votes: [], out: [], ...over });
const chat = (questions: Question[]): Chat => ({ id: "c1", title: "T", createdAt: 0, updatedAt: 5, members: [A, B], questions });

describe("lanesOf", () => {
  it("shows a live draft while a seat writes and its final answer once done", () => {
    const lanes = lanesOf(q({
      state: "running", step: "final",
      posts: [{ id: "p1", at: 2, memberKey: kA, step: "answer", text: "first" }, { id: "p2", at: 3, memberKey: kA, step: "final", text: "done A" }],
      liveDrafts: { [kB]: { step: "final", text: "typing B" } },
    }), [A, B]);
    expect(lanes.find((l) => l.key === kA)).toMatchObject({ status: "done", text: "done A" });
    expect(lanes.find((l) => l.key === kB)).toMatchObject({ status: "writing", text: "typing B" });
  });
  it("marks a seat that only failed", () => {
    const lanes = lanesOf(q({ posts: [{ id: "p", at: 2, memberKey: kB, step: "answer", text: "", failed: "timeout" }] }), [A, B]);
    expect(lanes.find((l) => l.key === kB)).toMatchObject({ status: "failed", failed: "timeout" });
    expect(lanes.find((l) => l.key === kA)?.status).toBe("out");
  });
});

describe("agreement and stances", () => {
  it("reads a vote as the share backing the winner", () => {
    const question = q({
      outcome: { kind: "winner", memberKey: kA, votes: 1, of: 2 },
      posts: [{ id: "p1", at: 2, memberKey: kA, step: "final", text: "a" }, { id: "p2", at: 2, memberKey: kB, step: "final", text: "b" }],
      votes: [{ voter: kA, label: "x", why: "", for: kA }, { voter: kB, label: "y", why: "", for: kA }],
    });
    expect(agreementOf(question)).toMatchObject({ value: 0.5, tone: "split" });
    expect(stancesOf(question, (k) => k).every((s) => s.stance === "agrees")).toBe(true);
  });
  it("counts running seats in while the room works", () => {
    expect(agreementOf(q({ state: "running", stepProgress: { step: "answer", done: 1, total: 4 } }))).toMatchObject({ value: 0.25, tone: "forming" });
  });
});

describe("decisions, sources and the settled answer", () => {
  it("lists each question's state and dedupes sources by url", () => {
    const src = { id: "W1", title: "t", url: "https://x.test", domain: "x.test", snippet: "" };
    const c = chat([
      q({ id: "q1", outcome: { kind: "single", memberKey: kA }, posts: [{ id: "p", at: 2, memberKey: kA, step: "answer", text: "yes" }], sources: [src] }),
      q({ id: "q2", state: "awaiting-pick", outcome: { kind: "tie", memberKeys: [kA, kB], votes: 1 }, sources: [src] }),
    ]);
    expect(decisionsOf(c).map((d) => d.state)).toEqual(["decided", "open"]);
    expect(sourcesOf(c)).toHaveLength(1);
    expect(settledAnswer(c.questions[0]!)).toEqual({ key: kA, text: "yes" });
  });
});

describe("mission", () => {
  it("puts chats that need you first", () => {
    const done = missionCard({ ...chat([q({ outcome: { kind: "single", memberKey: kA } })]), id: "d", updatedAt: 9 });
    const needs = missionCard({ ...chat([q({ state: "awaiting-pick" })]), id: "n", updatedAt: 1 });
    const empty = missionCard({ ...chat([]), id: "e" });
    expect(sortMission([done, empty, needs]).map((c) => c.state)).toEqual(["needs-you", "done", "empty"]);
  });
});

it("quotes a selection above the draft", () => {
  expect(quoteDraft("line one\nline two", "why?")).toBe("> line one\n> line two\n\nwhy?");
});

describe("mentions, artifacts and unread", async () => {
  const { parseMentions, artifactsOf, isUnread, votesFor } = await import("./chats-insights");
  const seats = [{ key: kA, names: ["Claude", "Claude Opus 5.5"] }, { key: kB, names: ["OpenAI", "GPT 6.2"] }];
  it("routes a question to the seats named up front", () => {
    expect(parseMentions("@claude @openai why?", seats)).toEqual({ text: "why?", only: [kA, kB] });
    expect(parseMentions("@nobody why?", seats)).toEqual({ text: "@nobody why?", only: null });
    expect(parseMentions("email me@x.com", seats).only).toBeNull();
  });
  it("lists specs and settled answers as artifacts", () => {
    const c = chat([
      q({ id: "q1", text: "Turn this decision into a build spec.\n\nQuestion: x", outcome: { kind: "single", memberKey: kA }, posts: [{ id: "p", at: 2, memberKey: kA, step: "answer", text: "spec" }] }),
      q({ id: "q2", text: "no answer" }),
    ]);
    expect(artifactsOf(c)).toEqual([{ id: "q1", title: "Build spec", kind: "spec" }]);
  });
  it("counts unread only for chats seen before", () => {
    expect(isUnread({ id: "a", updatedAt: 5 }, { a: 3 })).toBe(true);
    expect(isUnread({ id: "b", updatedAt: 5 }, {})).toBe(false);
  });
  it("falls back to the winner's total on ballots that name no pick", () => {
    expect(votesFor(q({ outcome: { kind: "winner", memberKey: kA, votes: 3, of: 4 }, votes: [{ voter: kB, label: "A", why: "" }] }), kA)).toBe(3);
  });
  it("counts votes per seat", () => {
    expect(votesFor(q({ votes: [{ voter: kA, label: "x", why: "", for: kB }, { voter: kB, label: "y", why: "", for: kB }] }), kB)).toBe(2);
  });
});
