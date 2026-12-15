import { describe, expect, it } from "vitest";
import { lastJson, newJob, parseSplit, parseVerdict, pickReviewer, step, type Action, type Coder, type Event, type Job } from "./crew-engine";

const crew: Coder[] = [
  { id: "claude", name: "Claude", model: "sonnet", engine: "claude" },
  { id: "gpt", name: "GPT", model: "gpt-5.5", engine: "codex" },
  { id: "qwen", name: "Qwen", model: "qwen2.5-coder", engine: "opencode" },
];
const base = () => newJob({ id: "j1", repo: "/repo", title: "Fix route", request: "End route must clear guidance.", reviewLevel: "split-and-final", lead: "claude", crew });
const split = (parts: object[]) => "Plan below.\n```json\n" + JSON.stringify({ size: parts.length > 1 ? "large" : "small", parts }) + "\n```";

/** Runs events in order and collects every action. */
function run(job: Job, events: Event[]): { job: Job; actions: Action[] } {
  let current = job;
  const actions: Action[] = [];
  for (const e of events) {
    const out = step(current, e);
    current = out.job;
    actions.push(...out.actions);
  }
  return { job: current, actions };
}
const kinds = (actions: Action[]) => actions.map((a) => (a.do === "createThread" ? `thread:${a.key}` : a.do === "send" ? `send:${a.thread}` : a.do === "makeWorktree" ? `wt:${a.partId}` : a.do === "commit" ? `commit:${a.partId}` : "merge"));

describe("parsing", () => {
  it("finds the last JSON in a reply, with or without a code block", () => {
    expect(lastJson('x ```json\n{"a":1}\n``` y ```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(lastJson('Done. {"verdict":"approve","notes":""}')).toEqual({ verdict: "approve", notes: "" });
    expect(lastJson("no json here")).toBeNull();
    expect(lastJson("{invalid}")).toBeNull();
    expect(lastJson("{unfinished")).toBeNull();
    expect(lastJson('prefix {"parts":[{"title":"A"}]}')).toEqual({ parts: [{ title: "A" }] });
  });
  it("fixes a missing or same reviewer, preferring another engine", () => {
    expect(pickReviewer(crew, "claude")).toBe("gpt");
    expect(pickReviewer(crew, "claude", "claude")).toBe("gpt");
    expect(pickReviewer(crew, "gpt", "qwen")).toBe("qwen");
  });
  it("parses a split, falling back to the lead for an unknown writer", () => {
    const out = parseSplit(split([{ title: "State fix", detail: "d", writer: "ghost", reviewer: "claude" }]), base());
    expect(out).toEqual({ ok: true, parts: [{ id: "p1", title: "State fix", detail: "d", writer: "claude", reviewer: "gpt", state: "waiting", rounds: 0 }] });
    expect(parseSplit("I think we should...", base())).toEqual({ ok: false, reason: "The lead did not return a split in the expected JSON." });
  });
  it("parses a verdict", () => {
    expect(parseVerdict('```json\n{"verdict":"changes","notes":"rename x"}\n```')).toEqual({ verdict: "changes", notes: "rename x" });
    expect(parseVerdict("looks good")).toBeNull();
  });
});

describe("a crew job", () => {
  it("plans, waits for split approval, writes in parallel, reviews across coders, merges, and asks for final review", () => {
    let { job, actions } = run(base(), [{ type: "start" }]);
    expect(kinds(actions)).toEqual(["thread:lead"]);
    ({ job } = run(job, [{ type: "threadMade", key: "lead", thread: "L" }]));
    ({ job, actions } = run(job, [{ type: "turnDone", thread: "L", ok: true, reply: split([
      { title: "State fix", detail: "a", writer: "claude", reviewer: "gpt" },
      { title: "Tests", detail: "b", writer: "gpt", reviewer: "claude" },
    ]) }]));
    expect(job.state).toBe("split-approval");
    expect(actions).toEqual([]);

    ({ job, actions } = run(job, [{ type: "approveSplit", changes: { p2: { writer: "qwen" } } }]));
    expect(job.parts.map((p) => [p.writer, p.reviewer])).toEqual([["claude", "gpt"], ["qwen", "claude"]]);
    expect(kinds(actions)).toEqual(["wt:p1", "wt:p2"]);

    ({ job, actions } = run(job, [
      { type: "worktreeMade", partId: "p1", path: "/wt/1", branch: "kerr/job-j1-1" },
      { type: "worktreeMade", partId: "p2", path: "/wt/2", branch: "kerr/job-j1-2" },
    ]));
    expect(kinds(actions)).toEqual(["thread:write:p1", "thread:write:p2"]);
    ({ job } = run(job, [{ type: "threadMade", key: "write:p1", thread: "W1" }, { type: "threadMade", key: "write:p2", thread: "W2" }]));

    // p2 finishes first; its reviewer (claude) is still writing p1, so the review waits.
    ({ job, actions } = run(job, [{ type: "turnDone", thread: "W2", ok: true, reply: "done" }]));
    expect(kinds(actions)).toEqual(["commit:p2"]);
    ({ job, actions } = run(job, [{ type: "committed", partId: "p2", ok: true }]));
    expect(actions).toEqual([]);
    expect(job.parts[1]).toMatchObject({ state: "reviewing", reviewerThread: "pending-reviewer" });

    // p1 finishes: committing it frees claude, whose queued review of p2 starts; gpt starts reviewing p1.
    ({ job, actions } = run(job, [{ type: "turnDone", thread: "W1", ok: true, reply: "done" }, { type: "committed", partId: "p1", ok: true }]));
    expect(kinds(actions)).toEqual(["commit:p1", "thread:review:p1", "thread:review:p2"]);
    ({ job } = run(job, [{ type: "threadMade", key: "review:p1", thread: "R1" }, { type: "threadMade", key: "review:p2", thread: "R2" }]));

    // p1 gets changes once, then passes.
    ({ job, actions } = run(job, [{ type: "turnDone", thread: "R1", ok: true, reply: '{"verdict":"changes","notes":"handle null"}' }]));
    expect(actions).toEqual([expect.objectContaining({ do: "send", thread: "W1", message: expect.stringContaining("handle null") })]);
    expect(job.parts[0]).toMatchObject({ state: "revising", rounds: 1 });
    ({ job, actions } = run(job, [{ type: "turnDone", thread: "R2", ok: true, reply: '{"verdict":"approve","notes":""}' }]));
    expect(actions).toEqual([]);
    ({ job, actions } = run(job, [{ type: "turnDone", thread: "W1", ok: true, reply: "fixed" }, { type: "committed", partId: "p1", ok: true }]));
    expect(kinds(actions)).toEqual(["commit:p1", "send:R1"]);
    ({ job, actions } = run(job, [{ type: "turnDone", thread: "R1", ok: true, reply: '{"verdict":"approve","notes":""}' }]));
    expect(job.state).toBe("merging");
    expect(actions).toEqual([{ do: "merge", branches: ["kerr/job-j1-1", "kerr/job-j1-2"], title: "job-j1" }]);

    ({ job, actions } = run(job, [{ type: "merged", ok: true, path: "/wt/job", branch: "kerr/job-j1" }]));
    expect(job.state).toBe("final-review");
    expect(kinds(actions)).toEqual(["thread:final"]);
    ({ job } = run(job, [{ type: "approveFinal" }]));
    expect(job.state).toBe("done");
  });

  it("runs each part on the model picked for it, and the lead on its own pick (any bot, any model)", () => {
    const local = { instanceId: "opencodeGo", model: "ollama::qwen2.5-coder:7b" };
    const gpt = { instanceId: "chatgpt", model: "gpt-5.5" };
    let { job, actions } = run({ ...base(), leadModel: gpt }, [{ type: "start" }]);
    expect(actions[0]).toMatchObject({ do: "createThread", key: "lead", model: gpt });
    ({ job, actions } = run(job, [{ type: "threadMade", key: "lead", thread: "L" }, { type: "turnDone", thread: "L", ok: true, reply: split([{ title: "A", detail: "", writer: "claude", reviewer: "gpt" }]) },
      { type: "approveSplit", changes: { p1: { writerModel: local, reviewerModel: gpt } } }, { type: "worktreeMade", partId: "p1", path: "/w", branch: "b" }]));
    expect(actions.find((a) => a.do === "createThread" && a.key === "write:p1")).toMatchObject({ bot: "claude", model: local });
    ({ actions } = run(job, [{ type: "threadMade", key: "write:p1", thread: "W" }, { type: "turnDone", thread: "W", ok: true, reply: "" }, { type: "committed", partId: "p1", ok: true }]));
    expect(actions.find((a) => a.do === "createThread" && a.key === "review:p1")).toMatchObject({ bot: "gpt", model: gpt });
  });

  it("hands-off starts work right after the split and finishes without final review", () => {
    const j = { ...base(), reviewLevel: "hands-off" as const };
    let { job, actions } = run(j, [{ type: "start" }, { type: "threadMade", key: "lead", thread: "L" }, { type: "turnDone", thread: "L", ok: true, reply: split([{ title: "One", detail: "", writer: "qwen", reviewer: "gpt" }]) }]);
    expect(job.state).toBe("working");
    expect(kinds(actions)).toEqual(["thread:lead", "wt:p1"]);
    ({ job } = run(job, [
      { type: "worktreeMade", partId: "p1", path: "/w", branch: "b1" }, { type: "threadMade", key: "write:p1", thread: "W" },
      { type: "turnDone", thread: "W", ok: true, reply: "" }, { type: "committed", partId: "p1", ok: true },
      { type: "threadMade", key: "review:p1", thread: "R" }, { type: "turnDone", thread: "R", ok: true, reply: '{"verdict":"approve"}' },
      { type: "merged", ok: true, path: "/m", branch: "kerr/job-j1" },
    ]));
    expect(job.state).toBe("done");
  });

  it("gives one coder one part at a time", () => {
    let { job, actions } = run(base(), [{ type: "start" }, { type: "threadMade", key: "lead", thread: "L" }, { type: "turnDone", thread: "L", ok: true, reply: split([
      { title: "A", detail: "", writer: "qwen", reviewer: "gpt" }, { title: "B", detail: "", writer: "qwen", reviewer: "gpt" },
    ]) }, { type: "approveSplit" }]);
    expect(kinds(actions)).toEqual(["thread:lead", "wt:p1"]);
    ({ job, actions } = run(job, [{ type: "worktreeMade", partId: "p1", path: "/w1", branch: "b1" }, { type: "threadMade", key: "write:p1", thread: "W1" }, { type: "turnDone", thread: "W1", ok: true, reply: "" }, { type: "committed", partId: "p1", ok: true }]));
    expect(kinds(actions)).toEqual(["thread:write:p1", "commit:p1", "thread:review:p1", "wt:p2"]);
  });

  it("stops for the person on a bad split, a failed turn, too many rounds, an empty part, or a conflict", () => {
    const planned = run(base(), [{ type: "start" }, { type: "threadMade", key: "lead", thread: "L" }]).job;
    expect(step(planned, { type: "turnDone", thread: "L", ok: true, reply: "no json" }).job).toMatchObject({ state: "needs-you", blocker: "The lead did not return a split in the expected JSON." });

    const working = run(planned, [{ type: "turnDone", thread: "L", ok: true, reply: split([{ title: "A", detail: "", writer: "qwen", reviewer: "gpt" }]) }, { type: "approveSplit" },
      { type: "worktreeMade", partId: "p1", path: "/w", branch: "b" }, { type: "threadMade", key: "write:p1", thread: "W" }]).job;
    expect(step(working, { type: "turnDone", thread: "W", ok: false, reply: "" }).job.state).toBe("needs-you");
    expect(step(working, { type: "committed", partId: "p1", ok: false, empty: true }).job).toMatchObject({ state: "needs-you", blocker: 'Qwen changed nothing for "A".' });

    let { job } = run(working, [{ type: "turnDone", thread: "W", ok: true, reply: "" }, { type: "committed", partId: "p1", ok: true }, { type: "threadMade", key: "review:p1", thread: "R" }]);
    for (let round = 0; round < 2; round++) {
      ({ job } = run(job, [{ type: "turnDone", thread: "R", ok: true, reply: '{"verdict":"changes","notes":"x"}' }, { type: "turnDone", thread: "W", ok: true, reply: "" }, { type: "committed", partId: "p1", ok: true }]));
    }
    ({ job } = run(job, [{ type: "turnDone", thread: "R", ok: true, reply: '{"verdict":"changes","notes":"still x"}' }]));
    expect(job).toMatchObject({ state: "needs-you", blocker: '"A" still has review notes after 2 rounds.' });

    const merging = { ...job, state: "merging" as const };
    expect(step(merging, { type: "merged", ok: false, conflict: "src/a.ts" }).job.blocker).toBe('Merging stopped on a conflict in "src/a.ts".');
  });

  it("stops for the person when Kerr cannot carry out a step", () => {
    expect(step(base(), { type: "actionFailed", reason: "network down" }).job).toMatchObject({ state: "needs-you", blocker: "Kerr could not carry out a step: network down" });
  });

  it("retries a failed split and ignores events after cancel", () => {
    const failed = run(base(), [{ type: "start" }, { type: "threadMade", key: "lead", thread: "L" }, { type: "turnDone", thread: "L", ok: false, reply: "" }]).job;
    const retried = step(failed, { type: "retry" });
    expect(retried.job.state).toBe("planning");
    expect(kinds(retried.actions)).toEqual(["thread:lead"]);
    const cancelled = step(failed, { type: "cancel" }).job;
    expect(step(cancelled, { type: "retry" }).job.state).toBe("cancelled");
  });
});


describe("dependency-aware crew plans", () => {
  it("refuses cycles and missing prerequisites", () => {
    expect(parseSplit(split([{title:"A",dependsOn:["p2"]},{title:"B",dependsOn:["p1"]}]),base()).ok).toBe(false);
    expect(parseSplit(split([{title:"A",dependsOn:["p99"]}]),base()).ok).toBe(false);
  });
  it("does not start a dependent part before the prerequisite is approved", () => {
    const out = run(base(), [{type:"start"},{type:"threadMade",key:"lead",thread:"L"},{type:"turnDone",thread:"L",ok:true,reply:split([{title:"API",writer:"claude",reviewer:"gpt"},{title:"UI",writer:"qwen",reviewer:"gpt",dependsOn:["p1"],acceptance:["renders API data"]}])},{type:"approveSplit"}]);
    expect(kinds(out.actions)).toEqual(["thread:lead","wt:p1"]);
    expect(out.job.parts[1]?.state).toBe("waiting");
    const next = run(out.job,[{type:"worktreeMade",partId:"p1",path:"/w1",branch:"kerr/a"},{type:"threadMade",key:"write:p1",thread:"W"},{type:"turnDone",thread:"W",reply:"API added",ok:true},{type:"committed",partId:"p1",ok:true},{type:"threadMade",key:"review:p1",thread:"R"},{type:"turnDone",thread:"R",reply:'{"verdict":"approve"}',ok:true}]);
    expect(kinds(next.actions)).toContain("wt:p2");
    expect(next.job.parts[0]?.episode?.summary).toBe("API added");
  });
});
