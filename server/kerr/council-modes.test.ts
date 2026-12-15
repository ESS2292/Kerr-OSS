import { describe, expect, it } from "vitest";
import type { ChatMember } from "./engines.ts";
import { memberKey, type Question } from "./council.ts";
import { runQuestion, type CallFn } from "./council-run.ts";

const m = (id: string): ChatMember => ({ instanceId: id, model: `${id}-m`, label: id.toUpperCase(), engine: id, direct: true });
const [a, b, c] = [m("a"), m("b"), m("c")];
const evidence = [{ id: "E1", label: "Load test", text: "p95 latency was 840 ms with the cache off and 210 ms with it on." }, { id: "E2", text: "The cache costs 2 GB of RAM." }];
const q = (extra: Partial<Question> = {}): Question => ({ id: "q1", text: "Should we turn the cache on?", at: 0, state: "running", step: "answer", posts: [], votes: [], out: [], ...extra });
const kind = (prompt: string) =>
  prompt.includes("CONCLUSION: <") ? "evidence-answer" : prompt.includes("Check each one against the evidence") ? "review"
    : prompt.includes("Name the two strongest opposing positions") ? "frame" : prompt.includes("This is the opening statement") ? "opening"
      : prompt.includes("This is your rebuttal") ? "rebuttal" : prompt.includes("STRONGEST FOR A: <") ? "synthesis"
        : prompt.includes("Discussion round") ? "discuss" : prompt.includes("Pick the best one") ? "vote" : "answer";
const labelsIn = (prompt: string) => [...prompt.matchAll(/^Answer ([A-Z]):\n(.*)$/gm)].map((x) => ({ label: x[1]!, first: x[2]! }));
const run = (members: ChatMember[], question: Question, call: CallFn, extra: Partial<Parameters<typeof runQuestion>[0]> = {}) =>
  runQuestion({ members, history: [], question, call, save: () => undefined, signal: new AbortController().signal, rng: () => 0.3, ...extra });
const hang = (o: { signal: AbortSignal }) => new Promise<string>((_, reject) => o.signal.addEventListener("abort", () => reject(new Error("aborted"))));

const CITED = "CONCLUSION: Turn it on: it cuts p95 latency by about 75%.\nCLAIMS:\n- p95 falls from 840 ms to 210 ms [E1]\n- 2 GB of RAM is affordable on our hosts [ASSUMPTION]\nEVIDENCE: sufficient";
const UNCITED = "CONCLUSION: Leave it off, caches cause bugs.\nCLAIMS:\n- Caches cause stale data\nEVIDENCE: sufficient";

describe("Evidence mode", () => {
  it("answers from the evidence, cross-checks, and rejects an unsupported majority instead of voting", async () => {
    const prompts: string[] = [];
    const call: CallFn = async (member, prompt) => {
      prompts.push(kind(prompt));
      if (kind(prompt) === "evidence-answer") {
        expect(prompt).toContain("[E1] Load test");
        expect(prompt).toContain("[E2]");
        return member.instanceId === "c" ? CITED : UNCITED;
      }
      // a and b endorse each other's shared answer and pan c's; c pans theirs. Only c's ratings may count.
      return labelsIn(prompt).map((l) => `${l.label}: ${l.first.includes("Leave it off") ? (member.instanceId === "c" ? "unsupported" : "supported") : "unsupported"} - reason`).join("\n") + "\nCONTRADICTIONS: none";
    };
    const out = await run([a, b, c], q({ mode: "evidence", evidence }), call);
    expect(prompts).not.toContain("vote");
    expect(prompts).not.toContain("discuss");
    expect(prompts.filter((p) => p === "evidence-answer")).toHaveLength(3);
    // Only c's answer is grounded, so only c reviews.
    expect(out.posts.filter((p) => p.step === "review").map((p) => p.memberKey)).toEqual([memberKey(c)]);
    expect(out.votes).toEqual([]);
    expect(out.outcome).toEqual({ kind: "grounded", memberKey: memberKey(c), support: null, reviews: 0 });
    expect(out.state).toBe("done");
    expect(out.report).toMatchObject({ references: ["E1"], unsupported: [memberKey(a), memberKey(b)] });
    expect(out.report!.unresolved).toContain("C assumes: 2 GB of RAM is affordable on our hosts");
  });

  it("says the evidence is insufficient rather than forcing a conclusion", async () => {
    const call: CallFn = async (member, prompt) => kind(prompt) === "evidence-answer"
      ? member.instanceId === "a" ? CITED : "CONCLUSION: The evidence does not say what the hosts can spare.\nCLAIMS:\n- RAM cost is 2 GB [E2]\nEVIDENCE: insufficient"
      : labelsIn(prompt).map((l) => `${l.label}: partly`).join("\n");
    const out = await run([a, b, c], q({ mode: "evidence", evidence }), call);
    expect(out.outcome).toEqual({ kind: "unresolved", reason: "insufficient" });
    expect(out.report!.reported).toEqual({ insufficient: 2, contradictory: 0, of: 3 });
    expect(out.report!.unresolved).toContain("B found the evidence insufficient");
  });

  it("does not let a citation to evidence that does not exist count as support", async () => {
    const fake = CITED.replace("[E1]", "[E7]");
    const out = await run([a, b], q({ mode: "evidence", evidence }), async () => fake);
    expect(out.outcome).toEqual({ kind: "unresolved", reason: "unsupported" });
    expect(out.report!.unresolved.some((u) => u.includes("cited E7"))).toBe(true);
  });

  it("sits out a failed member and cuts a slow reviewer off after the grace time", async () => {
    const call: CallFn = async (member, prompt, o) => {
      if (kind(prompt) === "evidence-answer") { if (member.instanceId === "c") throw new Error("signed out"); return CITED; }
      if (member.instanceId === "b") return hang(o);
      return labelsIn(prompt).map((l) => `${l.label}: supported`).join("\n");
    };
    const out = await run([a, b, c], q({ mode: "evidence", evidence }), call, { graceMs: 20 });
    expect(out.out).toEqual([memberKey(c)]);
    expect(out.posts.find((p) => p.step === "review" && p.memberKey === memberKey(b))?.failed).toMatch(/Too slow/);
    // b was rated supported by a; a has no counted rating, so b ranks first.
    expect(out.outcome).toMatchObject({ kind: "grounded", memberKey: memberKey(b), support: 1, reviews: 1 });
  });

  it("offers the person a pick when two grounded answers are equally supported", async () => {
    const out = await run([a, b], q({ mode: "evidence", evidence }), async (_m, prompt) => kind(prompt) === "evidence-answer" ? CITED : "A: supported");
    expect(out.outcome).toEqual({ kind: "tie", memberKeys: [memberKey(a), memberKey(b)], votes: 0, basis: "evidence" });
    expect(out.state).toBe("awaiting-pick");
  });
});

const debateCall = (log: { kind: string; who: string; prompt: string }[], overrides: Partial<Record<string, (prompt: string, o: { signal: AbortSignal }) => Promise<string> | string>> = {}): CallFn => async (member, prompt, o) => {
  const k = kind(prompt);
  log.push({ kind: k, who: member.instanceId, prompt });
  const own = overrides[`${member.instanceId}:${k}`];
  if (own) return own(prompt, o);
  switch (k) {
    case "frame": return "POSITION A: Turn the cache on now.\nPOSITION B: Keep it off until RAM is upgraded.";
    case "opening": return `${member.label} opening for ${/debating side ([AB])/.exec(prompt)![1]}`;
    case "rebuttal": return "STRONGEST OPPOSING ARGUMENT: theirs\nRESPONSE: ours\nWHAT STILL STANDS: ours";
    case "synthesis": return "STRONGEST FOR A: speed\nSTRONGEST FOR B: memory\nAGREEMENT: both want stability\nUNRESOLVED: real RAM headroom\nVERDICT: A, narrowly";
    default: throw new Error(`Debate asked a ${k} prompt`);
  }
};

describe("Debate mode", () => {
  it("frames two positions, runs opposing openings and rebuttals, and ends with a neutral summary, no vote", async () => {
    const log: { kind: string; who: string; prompt: string }[] = [];
    const out = await run([a, b], q({ mode: "debate" }), debateCall(log));
    expect(log.map((x) => x.kind)).toEqual(["frame", "opening", "opening", "rebuttal", "rebuttal", "synthesis"]);
    expect(out.debate).toMatchObject({ positions: { A: "Turn the cache on now.", B: "Keep it off until RAM is upgraded." }, framed: true, sides: { A: [memberKey(a)], B: [memberKey(b)] }, judge: null });
    expect(out.posts.filter((p) => p.step === "opening").map((p) => [p.side, p.text])).toEqual([["A", "A opening for A"], ["B", "B opening for B"]]);
    // Each rebuttal answers the other side's opening.
    expect(log.find((x) => x.kind === "rebuttal" && x.who === "a")!.prompt).toContain("B opening for B");
    expect(log.find((x) => x.kind === "rebuttal" && x.who === "a")!.prompt).not.toContain("A opening for A");
    // A debater wrote the summary: no independent verdict, and the verdict line it added anyway is dropped.
    expect(out.outcome).toEqual({ kind: "synthesis", memberKey: memberKey(a), independent: false });
    expect(log.at(-1)!.prompt).toContain("do not pick a winner");
    expect(out.debate!.synthesis).toEqual({ forA: "speed", forB: "memory", agree: "both want stability", unresolved: "real RAM headroom" });
    expect(out.posts.at(-1)!.text).not.toMatch(/VERDICT/);
    expect(out.votes).toEqual([]);
    expect(out.state).toBe("done");
  });

  it("gives a third model the judge's seat, out of both sides, and keeps its verdict", async () => {
    const log: { kind: string; who: string; prompt: string }[] = [];
    const out = await run([a, b, c], q({ mode: "debate" }), debateCall(log));
    expect(out.debate).toMatchObject({ sides: { A: [memberKey(a)], B: [memberKey(b)] }, judge: memberKey(c) });
    expect(log.filter((x) => x.kind === "opening").map((x) => x.who)).toEqual(["a", "b"]);
    expect(log.find((x) => x.kind === "frame")!.who).toBe("c");
    expect(out.outcome).toEqual({ kind: "synthesis", memberKey: memberKey(c), independent: true });
    expect(out.debate!.synthesis!.verdict).toBe("A, narrowly");
  });

  it("uses plain for and against positions when the framing fails", async () => {
    const out = await run([a, b], q({ mode: "debate" }), debateCall([], { "a:frame": () => "I'd rather not." }));
    expect(out.debate).toMatchObject({ framed: false, positions: { A: expect.stringMatching(/^Yes/), B: expect.stringMatching(/^No/) } });
    expect(out.outcome?.kind).toBe("synthesis");
  });

  it("stops as incomplete when one side never opens, instead of summarising one side", async () => {
    const out = await run([a, b], q({ mode: "debate" }), debateCall([], { "b:opening": () => { throw new Error("quota"); } }));
    expect(out.outcome).toEqual({ kind: "incomplete", reason: expect.stringContaining("Side B made no opening") });
    expect(out.posts.some((p) => p.step === "rebuttal" || p.step === "synthesis")).toBe(false);
  });

  it("falls back to a debater's non-independent summary when the judge fails", async () => {
    const out = await run([a, b, c], q({ mode: "debate" }), debateCall([], { "c:synthesis": () => { throw new Error("rate limited"); } }));
    expect(out.outcome).toEqual({ kind: "synthesis", memberKey: memberKey(a), independent: false });
    expect(out.debate!.synthesis!.verdict).toBeUndefined();
    expect(out.posts.filter((p) => p.step === "synthesis").map((p) => Boolean(p.failed))).toEqual([true, false]);
  });

  it("refuses to run with fewer than two usable models rather than becoming a vote", async () => {
    const out = await run([a, b], q({ mode: "debate", out: [memberKey(b)] }), debateCall([]));
    expect(out.outcome).toEqual({ kind: "incomplete", reason: "Debate needs at least 2 models that can answer; 1 could." });
    expect(out.posts).toEqual([]);
  });

  it("stops mid-debate on the stop signal and pins nothing", async () => {
    const stop = new AbortController();
    const call = debateCall([], { "a:opening": (_p, o) => { setTimeout(() => stop.abort(), 5); return hang(o); } });
    const out = await run([a, b], q({ mode: "debate" }), call, { signal: stop.signal });
    expect(out.state).toBe("stopped");
    expect(out.outcome).toBeUndefined();
    expect(out.posts.some((p) => p.step === "rebuttal")).toBe(false);
  });
});

describe("Consensus mode", () => {
  const consensusCall: CallFn = async (member, prompt) => {
    const k = kind(prompt);
    if (k === "answer") return `${member.label} says on`;
    if (k === "discuss") return `Fine.\nFINAL ANSWER:\nfinal ${member.instanceId}\nSTATUS: agree`;
    if (k === "vote") return [...prompt.matchAll(/Answer ([A-Z]):\n(.*)/g)].find((x) => x[2] === "final a")?.[1] ?? "A";
    throw new Error(`Consensus asked a ${k} prompt`);
  };
  it("answers, discusses and votes the same with or without a stored mode", async () => {
    for (const question of [q(), q({ mode: "consensus" })]) {
      const out = await run([a, b, c], question, consensusCall);
      expect(out.posts.map((p) => p.step)).toEqual(["answer", "answer", "answer", "discuss1", "discuss1", "discuss1", "final", "final", "final"]);
      expect(out.votes).toHaveLength(3);
      expect(out.outcome).toMatchObject({ kind: "winner", memberKey: memberKey(a) });
      expect(out.debate).toBeUndefined();
      expect(out.report).toBeUndefined();
    }
  });
});
