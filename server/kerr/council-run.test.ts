import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatMember } from "./engines.ts";
import { memberKey, type Question } from "./council.ts";
import { MEMBER_TIMEOUT_MS, runQuestion, type CallFn } from "./council-run.ts";

const m = (id: string): ChatMember => ({ instanceId: id, model: `${id}-m`, label: id.toUpperCase(), engine: id, direct: true });
const [a, b, c, d] = [m("a"), m("b"), m("c"), m("d")];
const fresh = (): Question => ({ id: "q1", text: "Best pizza?", at: 0, state: "running", step: "answer", posts: [], votes: [], out: [] });
const stepOf = (prompt: string) =>
  prompt.includes("Discussion round 1") ? "discuss1" : prompt.includes("Discussion round 2") ? "discuss2"
    : prompt.includes("complete and standalone") ? "final" : prompt.includes("Pick the best one") ? "vote" : "answer";
const labelFor = (prompt: string, text: string) => [...prompt.matchAll(/Answer ([A-Z]):\n([^\n]*)/g)].find((x) => x[2] === text)?.[1] ?? "?";

/** Everyone agrees at once; everyone votes for a's final answer when it is on their ballot, else for c's. */
const script = (overrides: Partial<Record<string, (step: string, prompt: string) => Promise<string> | string>> = {}): CallFn => async (member, prompt) => {
  const step = stepOf(prompt);
  const own = overrides[member.instanceId];
  if (own) return own(step, prompt);
  if (step === "answer") return `${member.label} says margherita`;
  if (step.startsWith("discuss")) return `Fine.\nFINAL ANSWER:\nfinal from ${member.instanceId}\nSTATUS: agree`;
  if (step === "final") throw new Error("no separate final call any more");
  return labelFor(prompt, "final from a") !== "?" ? labelFor(prompt, "final from a") : labelFor(prompt, "final from c");
};

afterEach(() => vi.useRealTimers());

describe("council runner", () => {
  it("runs answer, one discussion round (everyone agreed), finals and the vote, saving as it goes", async () => {
    const saves: Question[] = [];
    const out = await runQuestion({ members: [a, b, c], history: [], question: fresh(), call: script(), save: (q) => saves.push(structuredClone(q)), signal: new AbortController().signal, rng: () => 0.3 });
    expect(out.posts.map((p) => p.step)).toEqual(["answer", "answer", "answer", "discuss1", "discuss1", "discuss1", "final", "final", "final"]);
    expect(out.outcome).toEqual({ kind: "winner", memberKey: memberKey(a), votes: 2, of: 3, families: 3, counted: 3, quorum: 2, sameFamily: [] });
    expect(out.state).toBe("done");
    expect(saves.length).toBeGreaterThanOrEqual(out.posts.length);
  });

  it("takes each final answer from the member's last discussion reply, with no separate call", async () => {
    const steps: string[] = [];
    const base = script();
    const call: CallFn = async (mm, p, o) => { steps.push(stepOf(p)); return base(mm, p, o); };
    const out = await runQuestion({ members: [a, b, c], history: [], question: fresh(), call, save: () => undefined, signal: new AbortController().signal, rng: () => 0.3 });
    expect(steps.filter((s) => s === "final")).toHaveLength(0);
    expect(steps).toHaveLength(9);
    expect(out.posts.filter((p) => p.step === "final").map((p) => p.text)).toEqual(["final from a", "final from b", "final from c"]);
    expect(out.posts.filter((p) => p.step === "discuss1").map((p) => p.text)).toEqual(["Fine.", "Fine.", "Fine."]);
  });

  it("skips the second round when it would push the answer past 2 minutes", async () => {
    let clock = 0;
    const slow = (ms: number, text: (id: string) => string): CallFn => async (mm) => { clock += ms / 3; return text(mm.instanceId); };
    const reply = (step: string, id: string) => step === "answer" ? `${id} answer` : `note\nFINAL ANSWER:\nfinal from ${id}\nSTATUS: revise`;
    const run = (ms: number) => {
      clock = 0;
      const call: CallFn = async (mm, p, o) => { const step = stepOf(p); if (step === "vote") return script()(mm, p, o); return slow(ms, (id) => reply(step, id))(mm, p, o); };
      return runQuestion({ members: [a, b, c], history: [], question: fresh(), call, save: () => undefined, signal: new AbortController().signal, now: () => clock });
    };
    const slowRun = await run(45_000);
    expect(slowRun.posts.some((p) => p.step === "discuss2")).toBe(false);
    expect(slowRun.shortened).toBe(true);
    expect(slowRun.posts.filter((p) => p.step === "final")).toHaveLength(3);
    const fastRun = await run(10_000);
    expect(fastRun.posts.filter((p) => p.step === "discuss2")).toHaveLength(3);
    expect(fastRun.shortened).toBeUndefined();
  });

  it("does not wait for the last discussion reply past the grace time; that member's answer stands as its final", async () => {
    const hang = (o: { signal: AbortSignal }) => new Promise<string>((_, reject) => o.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    const base = script();
    const call: CallFn = async (mm, p, o) => (mm.instanceId === "c" && stepOf(p) === "discuss1" ? hang(o) : base(mm, p, o));
    const out = await runQuestion({ members: [a, b, c], history: [], question: fresh(), call, save: () => undefined, signal: new AbortController().signal, rng: () => 0.3, graceMs: 20 });
    expect(out.posts.filter((p) => p.step === "discuss1").map((p) => p.memberKey)).toEqual([memberKey(a), memberKey(b)]);
    expect(out.posts.find((p) => p.step === "final" && p.memberKey === memberKey(c))?.text).toBe("C says margherita");
    expect(out.out).toEqual([]);
    expect(out.state).toBe("done");
  });

  it("starts the grace time at the first discussion reply, so two slow members do not hold the round", async () => {
    const hang = (o: { signal: AbortSignal }) => new Promise<string>((_, reject) => o.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    const base = script();
    const call: CallFn = async (mm, p, o) => (mm.instanceId !== "a" && stepOf(p) === "discuss1" ? hang(o) : base(mm, p, o));
    const out = await runQuestion({ members: [a, b, c], history: [], question: fresh(), call, save: () => undefined, signal: new AbortController().signal, rng: () => 0.3, graceMs: 20 });
    expect(out.posts.filter((p) => p.step === "discuss1").map((p) => p.memberKey)).toEqual([memberKey(a)]);
    expect(out.posts.filter((p) => p.step === "final")).toHaveLength(3);
    expect(out.out).toEqual([]);
  });

  it("keeps a member whose discussion reply fails: its latest final answer stands and it still votes", async () => {
    const base = script();
    const call: CallFn = async (mm, p, o) => { if (mm.instanceId === "b" && stepOf(p) === "discuss1") throw new Error("slow"); return base(mm, p, o); };
    const out = await runQuestion({ members: [a, b, c], history: [], question: fresh(), call, save: () => undefined, signal: new AbortController().signal, rng: () => 0.3 });
    expect(out.out).toEqual([]);
    expect(out.posts.find((p) => p.step === "final" && p.memberKey === memberKey(b))?.text).toBe("B says margherita");
    expect(out.votes.some((v) => v.voter === memberKey(b))).toBe(true);
  });

  it("skips the discussion when the answers alone used up the time for it; first answers stand", async () => {
    let clock = 0;
    const base = script();
    const call: CallFn = async (mm, p, o) => { if (stepOf(p) === "answer") clock += 30_000; return base(mm, p, o); };
    const out = await runQuestion({ members: [a, b, c], history: [], question: fresh(), call, save: () => undefined, signal: new AbortController().signal, rng: () => 0.3, now: () => clock });
    expect(out.posts.some((p) => p.step.startsWith("discuss"))).toBe(false);
    expect(out.shortened).toBe(true);
    expect(out.posts.filter((p) => p.step === "final").map((p) => p.text)).toEqual(["A says margherita", "B says margherita", "C says margherita"]);
    expect(out.votes.length).toBeGreaterThan(0);
  });

  it("ends a discussion round at the time budget, before the grace runs out", async () => {
    const hang = (o: { signal: AbortSignal }) => new Promise<string>((_, reject) => o.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    const base = script();
    const call: CallFn = async (mm, p, o) => (mm.instanceId !== "a" && stepOf(p) === "discuss1" ? hang(o) : base(mm, p, o));
    const t0 = Date.now();
    const out = await runQuestion({ members: [a, b, c], history: [], question: fresh(), call, save: () => undefined, signal: new AbortController().signal, rng: () => 0.3, graceMs: 10_000, targetMs: 300, voteReserveMs: 100, minRoundMs: 10 });
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(out.posts.filter((p) => p.step === "discuss1").map((p) => p.memberKey)).toEqual([memberKey(a)]);
    expect(out.out).toEqual([]);
  });

  it("ends the vote at the time budget; a voter still thinking is counted as no vote", async () => {
    const hang = (o: { signal: AbortSignal }) => new Promise<string>((_, reject) => o.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    const base = script();
    const call: CallFn = async (mm, p, o) => (mm.instanceId !== "a" && stepOf(p) === "vote" ? hang(o) : base(mm, p, o));
    const t0 = Date.now();
    const out = await runQuestion({ members: [a, b, c], history: [], question: fresh(), call, save: () => undefined, signal: new AbortController().signal, rng: () => 0.3, graceMs: 10_000, targetMs: 300, voteReserveMs: 100, minRoundMs: 10, minVoteMs: 50 });
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(out.votes.map((v) => v.voter)).toEqual([memberKey(a)]);
    expect(out.state).not.toBe("running");
  });

  it("settles the vote as soon as the remaining votes cannot change the winner", async () => {
    const hang = (o: { signal: AbortSignal }) => new Promise<string>((_, reject) => o.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    const base = script();
    const call: CallFn = async (mm, p, o) => (mm.instanceId === "a" && stepOf(p) === "vote" ? hang(o) : base(mm, p, o));
    const out = await runQuestion({ members: [a, b, c], history: [], question: fresh(), call, save: () => undefined, signal: new AbortController().signal, rng: () => 0.3 });
    expect(out.outcome).toMatchObject({ kind: "winner", memberKey: memberKey(a), votes: 2, of: 2, counted: 2, sameFamily: [] });
    expect(out.votes.map((v) => v.voter).sort()).toEqual([memberKey(b), memberKey(c)]);
  });

  it("sits out a member that fails, and never asks it again", async () => {
    const calls: string[] = [];
    const call = script({ b: () => { throw new Error("boom"); } });
    const out = await runQuestion({ members: [a, b, c, d], history: [], question: fresh(), call: async (mm, p) => { calls.push(mm.instanceId); return call(mm, p, { signal: new AbortController().signal, timeoutMs: 1 }); }, save: () => undefined, signal: new AbortController().signal });
    expect(out.out).toEqual([memberKey(b)]);
    expect(out.posts.find((p) => p.memberKey === memberKey(b))?.failed).toBe("boom");
    expect(calls.filter((x) => x === "b")).toHaveLength(1);
    expect(out.outcome?.kind).toBe("winner");
  });

  it("marks a member that takes over 120 s and an empty reply as not answering", async () => {
    vi.useFakeTimers();
    const run = runQuestion({ members: [a, b, c], history: [], question: fresh(), call: script({ b: () => new Promise<string>(() => undefined), c: () => "  " }), save: () => undefined, signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(MEMBER_TIMEOUT_MS + 10);
    const out = await run;
    expect(out.posts.find((p) => p.memberKey === memberKey(b))?.failed).toBe("Took over 120 s");
    expect(out.posts.find((p) => p.memberKey === memberKey(c))?.failed).toBe("Empty reply");
    expect(out.outcome).toEqual({ kind: "single", memberKey: memberKey(a) });
    expect(out.state).toBe("done");
  });

  it("leaves a tie for the person to pick", async () => {
    const call = script({ a: (s, p) => (s === "vote" ? labelFor(p, "final from b") : script()(a, p, { signal: new AbortController().signal, timeoutMs: 1 })),
      b: (s, p) => (s === "vote" ? labelFor(p, "final from a") : script()(b, p, { signal: new AbortController().signal, timeoutMs: 1 })) });
    const out = await runQuestion({ members: [a, b], history: [], question: fresh(), call, save: () => undefined, signal: new AbortController().signal });
    expect(out.outcome).toMatchObject({ kind: "tie", memberKeys: [memberKey(a), memberKey(b)], votes: 1, sameFamily: [] });
    expect(out.state).toBe("awaiting-pick");
  });

  it("stops mid-discussion and pins nothing", async () => {
    const stop = new AbortController();
    const call = script({ a: (s) => { if (s === "discuss1") stop.abort(); return s === "answer" ? "x" : "y\nSTATUS: revise"; } });
    const out = await runQuestion({ members: [a, b], history: [], question: fresh(), call, save: () => undefined, signal: stop.signal });
    expect(out.state).toBe("stopped");
    expect(out.outcome).toBeUndefined();
    expect(out.posts.some((p) => p.step === "answer")).toBe(true);
  });

  it("never shows a voter its own answer", async () => {
    const seen: Record<string, string> = {};
    const base = script();
    const call: CallFn = async (mm, p, o) => { if (stepOf(p) === "vote") seen[mm.instanceId] = p; return base(mm, p, o); };
    await runQuestion({ members: [a, b, c], history: [], question: fresh(), call, save: () => undefined, signal: new AbortController().signal });
    for (const id of ["a", "b", "c"]) expect(seen[id]).not.toContain(`final from ${id}`);
  });
});
