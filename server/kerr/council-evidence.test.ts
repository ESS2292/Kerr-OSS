import { describe, expect, it } from "vitest";
import { isGrounded, parseGrounding, parseReview, readEvidence } from "./council-evidence.ts";
import { assignRoles, parsePositions, parseSynthesis, withoutVerdict } from "./council-debate.ts";
import { settledText, type Question } from "./council.ts";

const items = [{ id: "E1", text: "one" }, { id: "E2", text: "two" }];

describe("evidence input", () => {
  it("numbers evidence in order and keeps labels", () => {
    expect(readEvidence([{ text: " a ", label: " Test run " }, { text: "b" }])).toEqual({ items: [{ id: "E1", label: "Test run", text: "a" }, { id: "E2", text: "b" }] });
  });
  it("refuses missing, empty, oversized and malformed evidence", () => {
    expect(readEvidence(undefined)).toEqual({ error: "Evidence mode needs at least one piece of evidence" });
    expect(readEvidence([])).toHaveProperty("error");
    expect(readEvidence([{ text: "  " }])).toEqual({ error: "Evidence 1 is empty" });
    expect(readEvidence([{ text: "x".repeat(20_001) }])).toHaveProperty("error");
    expect(readEvidence(Array.from({ length: 21 }, () => ({ text: "x" })))).toHaveProperty("error");
    expect(readEvidence(Array.from({ length: 4 }, () => ({ text: "x".repeat(16_000) })))).toHaveProperty("error");
    expect(readEvidence([{ text: "x", label: 3 }])).toEqual({ error: "Evidence 1 has a label that is not text" });
  });
});

describe("reading an evidence answer", () => {
  it("separates the conclusion, cited claims and assumptions", () => {
    const g = parseGrounding("**CONCLUSION:** Ship it.\nCLAIMS:\n- Tests pass [E1, E2]\n1. Users want it [ASSUMPTION]\n* Fast enough [e2]\nEVIDENCE: sufficient", items);
    expect(g).toEqual({
      conclusion: "Ship it.",
      claims: [{ text: "Tests pass", refs: ["E1", "E2"] }, { text: "Users want it", refs: [] }, { text: "Fast enough", refs: ["E2"] }],
      invalidRefs: [], status: "sufficient",
    });
    expect(isGrounded(g)).toBe(true);
  });
  it("treats an answer outside the form, or one citing nothing real, as not grounded", () => {
    expect(isGrounded(parseGrounding("Just ship it.", items))).toBe(false);
    expect(parseGrounding("Just ship it.", items)).toMatchObject({ conclusion: "Just ship it.", claims: [], status: "unstated" });
    const fake = parseGrounding("CONCLUSION: x\nCLAIMS:\n- y [E9]", items);
    expect(fake.invalidRefs).toEqual(["E9"]);
    expect(isGrounded(fake)).toBe(false);
    expect(isGrounded(parseGrounding("CONCLUSION: x\nCLAIMS:\n- y [E1]\nEVIDENCE: contradictory", items))).toBe(false);
  });
  it("reads review ratings by label and ignores labels not on the ballot", () => {
    const ballot = { voter: "v", labels: { A: "a::m", B: "b::m" } };
    expect(parseReview("A: supported, cites E1 well\n**B** - not supported\nC: supported\nCONTRADICTIONS: E1 and E2 disagree on latency", ballot))
      .toEqual({ ratings: { "a::m": "supported", "b::m": "unsupported" }, contradictions: "E1 and E2 disagree on latency" });
    expect(parseReview("Answer A: partially supported\nCONTRADICTIONS: none", ballot)).toEqual({ ratings: { "a::m": "partly" } });
  });
});

describe("debate parts", () => {
  it("assigns two sides and a judge only when a third model is there", () => {
    expect(assignRoles(["a", "b"])).toEqual({ sides: { A: ["a"], B: ["b"] }, judge: null });
    expect(assignRoles(["a", "b", "c", "d"])).toEqual({ sides: { A: ["a", "c"], B: ["b"] }, judge: "d" });
  });
  it("reads two distinct positions or none", () => {
    expect(parsePositions("POSITION A: Yes.\n**POSITION B:** No.")).toEqual({ A: "Yes.", B: "No." });
    expect(parsePositions("POSITION A: Yes.\nPOSITION B: yes.")).toBeNull();
    expect(parsePositions("no idea")).toBeNull();
  });
  it("keeps a verdict only from an independent judge, and `none` is no verdict", () => {
    const text = "STRONGEST FOR A: a\nSTRONGEST FOR B: b\nAGREEMENT: c\nUNRESOLVED: d\nVERDICT: B";
    expect(parseSynthesis(text, true)).toEqual({ forA: "a", forB: "b", agree: "c", unresolved: "d", verdict: "B" });
    expect(parseSynthesis(text, false)).toEqual({ forA: "a", forB: "b", agree: "c", unresolved: "d" });
    expect(parseSynthesis(text.replace("VERDICT: B", "VERDICT: none"), true).verdict).toBeUndefined();
    expect(withoutVerdict("STRONGEST FOR A: a\nVERDICT: A wins\nUNRESOLVED: d")).toBe("STRONGEST FOR A: a\nUNRESOLVED: d");
  });
});

describe("what a settled question carries into the next one", () => {
  const base: Question = { id: "q", text: "t", at: 0, state: "done", step: "vote", posts: [], votes: [], out: [] };
  it("is the winning final for Consensus, the conclusion for Evidence and the synthesis for Debate", () => {
    expect(settledText({ ...base, posts: [{ id: "1", at: 0, memberKey: "a", step: "final", text: "fin" }], outcome: { kind: "winner", memberKey: "a", votes: 1, of: 1 } })).toBe("fin");
    expect(settledText({ ...base, mode: "evidence", posts: [{ id: "1", at: 0, memberKey: "a", step: "answer", text: "raw", grounding: { conclusion: "concl", claims: [], invalidRefs: [], status: "sufficient" } }], outcome: { kind: "grounded", memberKey: "a", support: null, reviews: 0 } })).toBe("concl");
    expect(settledText({ ...base, mode: "debate", posts: [{ id: "1", at: 0, memberKey: "c", step: "synthesis", text: "syn" }], outcome: { kind: "synthesis", memberKey: "c", independent: true } })).toBe("syn");
    expect(settledText({ ...base, mode: "evidence", outcome: { kind: "unresolved", reason: "insufficient" } })).toBeNull();
  });
});
