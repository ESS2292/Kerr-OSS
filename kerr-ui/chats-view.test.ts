import { describe, expect, it } from "vitest";
import { badge, chatTitle, rows, tug, waitingOn } from "./chats-view";
import type { Question } from "./chats-client";

const q: Question = {
  id: "q1", text: "Best pizza?", at: 1, state: "done", step: "vote", out: ["c::m"], votes: [{ voter: "a::m", label: "A", why: "" }],
  posts: [
    { id: "p1", at: 2, memberKey: "a::m", step: "answer", text: "Margherita" },
    { id: "p2", at: 3, memberKey: "c::m", step: "answer", text: "", failed: "Took over 120 s" },
    { id: "p3", at: 4, memberKey: "b::m", step: "answer", text: "Pepperoni" },
    { id: "p4", at: 5, memberKey: "a::m", step: "discuss1", text: "ok\nSTATUS: agree", status: "agree" },
    { id: "p5", at: 6, memberKey: "a::m", step: "final", text: "Margherita, final" },
  ],
  outcome: { kind: "winner", memberKey: "a::m", votes: 1, of: 1 },
};

describe("Chats view", () => {
  it("adds a time to each chat title", () => {
    const at = new Date(2026, 0, 2, 14, 5).getTime();
    const expected = new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    expect(chatTitle("Best pizza?", at)).toBe(`Best pizza? · ${expected}`);
  });

  it("lays the question out as channel rows in time order, with a divider before the finals", () => {
    const out = rows(q);
    expect(out.map((r) => r.kind === "post" ? `${r.step}:${r.memberKey}` : r.kind === "divider" ? `--${r.text}` : r.kind)).toEqual([
      "question", "answer:a::m", "answer:c::m", "answer:b::m", "discuss1:a::m", "--discussion done · 1 round", "final:a::m",
    ]);
    const failed = out.find((r) => r.kind === "post" && r.memberKey === "c::m");
    expect(failed).toMatchObject({ failed: "Took over 120 s" });
  });

  it("strips the STATUS line from discussion posts", () => {
    const post = rows(q).find((r) => r.kind === "post" && r.step === "discuss1");
    expect(post && post.kind === "post" ? post.text : "").toBe("ok");
  });

  it("makes stable monogram badges", () => {
    expect(badge("Claude Opus 5.5").text).toBe("CO");
    expect(badge("qwen").text).toBe("Q");
    expect(badge("Claude Opus 5.5").hue).toBe(badge("Claude Opus 5.5").hue);
    const hues = [0, 1, 2, 3, 4, 5].map((i) => badge("x", i).hue);
    for (let i = 0; i < hues.length; i++) for (let j = i + 1; j < hues.length; j++) {
      const gap = Math.abs(hues[i]! - hues[j]!);
      expect(Math.min(gap, 360 - gap)).toBeGreaterThanOrEqual(25);
    }
  });
});

describe("Chats view, by mode", () => {
  const members = ["a", "b", "c"].map((id) => ({ instanceId: id, model: "m", label: id, engine: id, direct: true }));
  it("labels every Evidence and Debate stage with a divider, and keeps each post's side", () => {
    const debate: Question = {
      id: "q2", text: "Cache?", at: 1, state: "done", step: "synthesis", out: [], votes: [], mode: "debate",
      posts: [
        { id: "p1", at: 2, memberKey: "c::m", step: "frame", text: "POSITION A: on\nPOSITION B: off" },
        { id: "p2", at: 3, memberKey: "a::m", step: "opening", side: "A", text: "on!" },
        { id: "p3", at: 4, memberKey: "b::m", step: "opening", side: "B", text: "off!" },
        { id: "p4", at: 5, memberKey: "a::m", step: "rebuttal", side: "A", text: "r" },
        { id: "p5", at: 6, memberKey: "c::m", step: "synthesis", text: "s" },
      ],
    };
    expect(rows(debate).map((r) => r.kind === "post" ? `${r.step}${r.side ?? ""}` : r.kind === "divider" ? `--${r.text}` : r.kind))
      .toEqual(["question", "--positions", "frame", "--opening statements", "openingA", "openingB", "--rebuttals", "rebuttalA", "--synthesis", "synthesis"]);
    const evidence: Question = { ...debate, mode: "evidence", posts: [
      { id: "p1", at: 2, memberKey: "a::m", step: "answer", text: "x" },
      { id: "p2", at: 3, memberKey: "a::m", step: "review", text: "A: supported" },
    ] };
    expect(rows(evidence).filter((r) => r.kind === "divider").map((r) => r.kind === "divider" && r.text)).toEqual(["answers from the evidence", "cross-check of citations"]);
  });

  it("shows only the models a step is waiting on", () => {
    const base: Question = { id: "q", text: "t", at: 0, state: "running", step: "opening", out: [], votes: [], posts: [], mode: "debate",
      debate: { positions: { A: "on", B: "off" }, framed: true, sides: { A: ["a::m"], B: ["b::m"] }, judge: "c::m" } };
    expect(waitingOn(base, members)).toEqual(["a::m", "b::m"]);
    expect(waitingOn({ ...base, step: "frame" }, members)).toEqual(["c::m"]);
    expect(waitingOn({ ...base, step: "synthesis" }, members)).toEqual(["c::m"]);
    expect(waitingOn({ ...base, step: "synthesis", posts: [{ id: "1", at: 0, memberKey: "a::m", step: "opening", text: "o" }, { id: "2", at: 0, memberKey: "c::m", step: "synthesis", text: "", failed: "x" }] }, members)).toEqual(["a::m"]);
    const g = { conclusion: "c", claims: [{ text: "x", refs: ["E1"] }], invalidRefs: [], status: "sufficient" as const };
    const review: Question = { ...base, mode: "evidence", debate: undefined, step: "review", posts: [
      { id: "1", at: 0, memberKey: "a::m", step: "answer", text: "", grounding: g },
      { id: "2", at: 0, memberKey: "b::m", step: "answer", text: "", grounding: { ...g, claims: [{ text: "x", refs: [] }] } },
    ] };
    expect(waitingOn(review, members)).toEqual(["a::m"]);
    expect(waitingOn({ ...base, state: "done" }, members)).toEqual([]);
  });
});

describe("debate tug of war", () => {
  const post = (side: "A" | "B", step: "opening" | "rebuttal" | "synthesis", i: number) => ({ id: `p${i}`, at: i, memberKey: `m${side}`, step, text: "x", side });
  it("leans toward the side that just argued and settles at the synthesis", () => {
    expect(tug({ posts: [], state: "running" })).toBe(0);
    const a = tug({ posts: [post("A", "opening", 1)], state: "running" });
    expect(a).toBeLessThan(0);
    const b = tug({ posts: [post("A", "opening", 1), post("B", "opening", 2), post("B", "rebuttal", 3)], state: "running" });
    expect(b).toBeGreaterThan(0);
    expect(Math.abs(b)).toBeLessThanOrEqual(0.85);
    expect(tug({ posts: [post("A", "opening", 1), post("B", "synthesis", 2)], state: "done" })).toBe(0);
  });
});