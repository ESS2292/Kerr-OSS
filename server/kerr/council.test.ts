import { describe, expect, it } from "vitest";
import type { ChatMember } from "./engines.ts";
import { quoteLimit, answerPrompt, ballotFor, discussPrompt, splitDiscussion, memberKey, nextStep, parseStatus, parseVote, POST_LIMIT, tally, votePrompt, type Post, type Question, type Vote } from "./council.ts";

const m = (id: string): ChatMember => ({ instanceId: id, model: `${id}-m`, label: id.toUpperCase(), engine: id, direct: true });
const [a, b, c] = [m("a"), m("b"), m("c")];
const ka = memberKey(a), kb = memberKey(b), kc = memberKey(c);
const post = (memberKeyValue: string, step: Post["step"], text: string, extra: Partial<Post> = {}): Post => ({ id: `${memberKeyValue}-${step}`, at: 1, memberKey: memberKeyValue, step, text, ...extra });
const fixed = () => 0.1;

describe("council", () => {
  it("keys members by engine and model", () => expect(ka).toBe("a::a-m"));

  it("gives each voter a ballot without its own answer, labelled A, B…", () => {
    const finals = [post(ka, "final", "x"), post(kb, "final", "y"), post(kc, "final", "z")];
    const ballot = ballotFor(ka, finals, fixed);
    expect(Object.keys(ballot.labels)).toEqual(["A", "B"]);
    expect(Object.values(ballot.labels)).not.toContain(ka);
    expect(ballotFor(ka, finals, fixed)).toEqual(ballot);
  });

  it("reads loose vote replies and refuses labels that are not on the ballot", () => {
    expect(parseVote("I'd go with b.", ["A", "B"]).label).toBe("B");
    expect(parseVote("Answer: B", ["A", "B"]).label).toBe("B");
    expect(parseVote("B) because clearer", ["A", "B"])).toEqual({ label: "B", why: "because clearer" });
    expect(parseVote("C", ["A", "B"]).label).toBeNull();
    expect(parseVote("no idea", ["A", "B"]).label).toBeNull();
  });

  it("reads the last STATUS line and treats a missing one as revise", () => {
    expect(parseStatus("ok\nSTATUS: revise\nmore\nSTATUS: agree")).toBe("agree");
    expect(parseStatus("status:   AGREE")).toBe("agree");
    expect(parseStatus("I agree with all")).toBe("revise");
  });

  it("tallies votes, abstentions, ties, single and none", () => {
    const finals = [post(ka, "final", "x"), post(kb, "final", "y"), post(kc, "final", "z")];
    const ballots = [{ voter: kb, labels: { A: ka, B: kc } }, { voter: kc, labels: { A: ka, B: kb } }, { voter: ka, labels: { A: kb, B: kc } }];
    const votes: Vote[] = [{ voter: kb, label: "A", why: "" }, { voter: kc, label: "A", why: "" }, { voter: ka, label: null, why: "" }];
    expect(tally(votes, ballots, finals)).toEqual({ kind: "winner", memberKey: ka, votes: 2, of: 2 });
    const tie: Vote[] = [{ voter: kb, label: "A", why: "" }, { voter: kc, label: "B", why: "" }, { voter: ka, label: null, why: "" }];
    expect(tally(tie, ballots, finals)).toEqual({ kind: "tie", memberKeys: [ka, kb], votes: 1 });
    expect(tally([], [], [post(ka, "final", "x")])).toEqual({ kind: "single", memberKey: ka });
    expect(tally([], [], [])).toEqual({ kind: "none" });
  });

  it("counts one vote per model family and leaves the verdict open without a quorum", () => {
    const kd = "d::claude-sonnet";
    const family = (key: string) => (key === kd || key === kb ? "claude" : key);
    const finals = [post(ka, "final", "x"), post(kb, "final", "y"), post(kc, "final", "z"), post(kd, "final", "w")];
    const ballots = [kb, kc, kd, ka].map((voter) => ({ voter, labels: { A: ka, B: kc } }));
    const twoClaudes: Vote[] = [{ voter: kb, label: "A", why: "" }, { voter: kd, label: "A", why: "" }, { voter: kc, label: "A", why: "" }];
    expect(tally(twoClaudes, ballots, finals, family)).toEqual({ kind: "winner", memberKey: ka, votes: 2, of: 2, families: 3, counted: 2, quorum: 2, sameFamily: [kd] });
    const thin: Vote[] = [{ voter: kb, label: "A", why: "" }, { voter: kd, label: "A", why: "" }, { voter: kc, label: null, why: "timed out" }];
    expect(tally(thin, ballots, finals, family)).toMatchObject({ kind: "no-quorum", memberKeys: [ka], votes: 1, counted: 1, quorum: 2, sameFamily: [kd] });
  });

  it("stops the discussion early when everyone agrees, and never runs more than 2 rounds", () => {
    const q = (posts: Post[], step: Post["step"], out: string[] = []): Question => ({ id: "q", text: "?", at: 0, state: "running", step, posts, votes: [], out });
    const all = [ka, kb, kc];
    expect(nextStep(q([], "answer"), all)).toBe("discuss1");
    expect(nextStep(q([post(ka, "discuss1", "", { status: "agree" }), post(kb, "discuss1", "", { status: "agree" })], "discuss1", [kc]), all)).toBe("final");
    expect(nextStep(q([post(ka, "discuss1", "", { status: "agree" }), post(kb, "discuss1", "", { status: "revise" }), post(kc, "discuss1", "", { status: "agree" })], "discuss1"), all)).toBe("discuss2");
    expect(nextStep(q([], "discuss2"), all)).toBe("final");
    expect(nextStep(q([], "final"), all)).toBe("vote");
    expect(nextStep(q([], "vote"), all)).toBe("tally");
  });

  it("builds prompts: limits quoted posts, keeps earlier answers but not earlier discussion, and hides authors in the vote", () => {
    const long = "x".repeat(POST_LIMIT + 500);
    const d = discussPrompt("Q?", [post(kb, "answer", long)], [a, b], a, 1);
    expect(d).toContain("x".repeat(POST_LIMIT));
    expect(d).not.toContain("x".repeat(POST_LIMIT + 1));
    const ans = answerPrompt([{ q: "Earlier?", a: "Earlier answer" }], "Now?", [a, b], a);
    expect(ans).toContain("Earlier answer");
    expect(ans).toContain("You are A, one of 2 models");
    expect(d).toContain("FINAL ANSWER:");
    expect(splitDiscussion("I agree with B.\nFINAL ANSWER:\nUse a pizza stone.\n\nSTATUS: agree")).toEqual({ note: "I agree with B.", final: "Use a pizza stone." });
    expect(splitDiscussion("**Final answer:** Bake hot.\nSTATUS: revise")).toEqual({ note: "", final: "Bake hot." });
    expect(splitDiscussion("No section here.\nSTATUS: agree")).toEqual({ note: "No section here.", final: "No section here." });
    const finals = [post(kb, "final", "fb"), post(kc, "final", "fc")];
    const v = votePrompt("Q?", ballotFor(ka, finals, fixed), finals);
    expect(v).not.toContain("B::");
    expect(v).not.toMatch(/\b(B|C)\b-m/);
    expect(v).toContain("fb");
  });
});

describe("prompt size scales with the room", () => {
  it("quotes each answer in full for a small room and shorter for a big one, so 10 seats still fit a 16k local model", () => {
    expect(quoteLimit(3)).toBe(8000);
    expect(quoteLimit(10)).toBe(2400);
    expect(quoteLimit(30)).toBe(1500);
  });
  it("cuts quoted answers in a big room's discussion and vote", () => {
    const members = Array.from({ length: 10 }, (_, i) => ({ instanceId: `e${i}`, model: "m", label: `M${i}`, engine: "e", direct: true }));
    const posts = members.map((m, i) => ({ id: `p${i}`, at: 0, memberKey: `${m.instanceId}::m`, step: "answer" as const, text: "x".repeat(6000) }));
    const prompt = discussPrompt("Q?", posts, members, members[0]!, 1);
    expect(prompt.length).toBeLessThan(30_000);
  });
  it("asks for the answer first and no padding", () => {
    expect(answerPrompt([], "Q?", [a], a)).toMatch(/Lead with the answer/);
  });
});
import { runCouncil, type CouncilAsk, type CouncilModel, type CouncilPreset } from "./council.ts";

describe("Council Model", () => {
  const referenceA: CouncilModel = { instanceId: "claude", model: "claude-sonnet" };
  const referenceB: CouncilModel = { instanceId: "google", model: "gemini-pro" };
  const aggregator: CouncilModel = { instanceId: "openai", model: "gpt-5" };
  const preset: CouncilPreset = { id: "review", name: "Review", references: [referenceA, referenceB], aggregator };

  it("runs references in parallel and synthesizes their non-empty answers", async () => {
    const calls: Array<{ model: CouncilModel; prompt: string; role: string }> = [];
    const ask: CouncilAsk = async (model, prompt, role) => {
      calls.push({ model, prompt, role });
      if (role === "aggregator") {
        expect(prompt).toContain("Reference answers:");
        expect(prompt).toContain("Answer from claude");
        expect(prompt).toContain("Answer from google");
        return "synthesized answer";
      }
      return `Answer from ${model.instanceId}`;
    };

    const result = await runCouncil(preset, "Review this change", ask);
    expect(result).toEqual({
      answer: "synthesized answer",
      references: ["Answer from claude", "Answer from google"],
      failed: 0,
    });
    expect(calls.filter((call) => call.role === "reference")).toHaveLength(2);
    expect(calls.at(-1)).toMatchObject({ model: aggregator, role: "aggregator" });
  });

  it("keeps going when one reference fails", async () => {
    const ask: CouncilAsk = async (model, _prompt, role) => {
      if (role === "reference" && model.instanceId === "claude") throw new Error("offline");
      return role === "aggregator" ? "aggregate" : "usable answer";
    };
    const result = await runCouncil(preset, "Question", ask);
    expect(result.answer).toBe("aggregate");
    expect(result.references).toEqual(["usable answer"]);
    expect(result.failed).toBe(1);
  });

  it("calls the aggregator with no reference section when every reference fails", async () => {
    let synthesis = "";
    const ask: CouncilAsk = async (model, prompt, role) => {
      if (role === "reference") {
        if (model.instanceId === "claude") throw new Error("offline");
        return "   ";
      }
      synthesis = prompt;
      return "answer without references";
    };
    const result = await runCouncil(preset, "Question", ask);
    expect(result).toEqual({ answer: "answer without references", references: [], failed: 2 });
    expect(synthesis).not.toMatch(/reference/i);
    expect(synthesis).toContain("Question:");
  });

  it("caps the question and each reference answer at 12000 characters", async () => {
    const long = "x".repeat(20_000);
    const referencePrompts: string[] = [];
    let synthesis = "";
    const ask: CouncilAsk = async (_model, prompt, role) => {
      if (role === "reference") {
        referencePrompts.push(prompt);
        return long;
      }
      synthesis = prompt;
      return "done";
    };
    const result = await runCouncil(preset, long, ask);
    expect(referencePrompts.every((prompt) => prompt.length === 12_000)).toBe(true);
    expect(result.references.every((answer) => answer.length === 12_000)).toBe(true);
    expect(synthesis).toContain("x".repeat(12_000));
    expect(synthesis).not.toContain("x".repeat(12_001));
  });

  it("handles an empty prompt without throwing", async () => {
    const ask: CouncilAsk = async (_model, prompt, role) => role === "aggregator" ? `answer:${prompt.includes("Question:")}` : "reference";
    const result = await runCouncil(preset, "", ask);
    expect(result.answer).toBe("answer:true");
    expect(result.failed).toBe(0);
  });
});
