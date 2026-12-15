import { describe, expect, it } from "vitest";
import type { Row, Session } from "./client";
import {
  benchScores, briefing, budgetCheck, checkFailurePrompt, contextLevel, effortOf, emptyQueue, expandCommand, handoffChecklist, handoffNote, inboxCounts, interventions,
  nextBenchPair, nextReview, nextStartTime, nextStep, partitionQueue, queueToStart, routeModel, stepPrompt, turnChangedFiles, unrepairedEdits, validCommandName, wasInterrupted,
  type Bench, type QueueItem,
} from "./ops";
import type { CatalogModel } from "./switch-preview";

const tool = (id: string, title: string, ok: boolean, summary = ""): Row => ({ kind: "tool", id, at: 1, tool: { title, summary, input: "", done: true, ok } as never });
const user = (id: string, text: string): Row => ({ kind: "user", id, at: 1, text });
const turn = (id: string): Row => ({ kind: "turn", id, at: 1, ok: true });

describe("checks and edits", () => {
  it("only checks turns that changed files", () => {
    expect(turnChangedFiles([user("u", "x"), tool("t", "Read a.ts", true), turn("e")].slice(0, 2))).toBe(false);
    expect(turnChangedFiles([turn("old"), user("u", "x"), tool("t", "Edit a.ts", true)])).toBe(true);
  });
  it("tells the agent which checks failed with the end of their output", () => {
    const p = checkFailurePrompt([{ label: "Tests", command: "pnpm test", ok: false, output: "x".repeat(3000) + "FAILED", timedOut: false }, { label: "Lint", command: "pnpm lint", ok: true, output: "", timedOut: false }]);
    expect(p).toContain("Tests: `pnpm test`");
    expect(p).toContain("FAILED");
    expect(p).not.toContain("Lint");
  });
  it("finds failed edits that were never redone", () => {
    const rows = [user("u", "x"), tool("1", "Edit", false, "a.ts"), tool("2", "Edit", true, "a.ts"), tool("3", "Edit", false, "b.ts")];
    expect(unrepairedEdits(rows)).toEqual(["b.ts"]);
  });
  it("spots a session cut off mid-turn", () => {
    expect(wasInterrupted([user("u", "x"), tool("t", "Bash", true)])).toBe(true);
    expect(wasInterrupted([user("u", "x"), turn("e")])).toBe(false);
    expect(wasInterrupted([])).toBe(false);
  });
});

describe("context, handoff and steps", () => {
  it("rates how full the context is", () => {
    expect(contextLevel({ contextTokens: 90, contextWindow: 100 })?.tone).toBe("full");
    expect(contextLevel({ contextTokens: 10, contextWindow: 100 })?.tone).toBe("ok");
    expect(contextLevel({ contextTokens: null, contextWindow: 100 })).toBeNull();
  });
  it("writes a handoff with the asks, plan and files", () => {
    const note = handoffNote([user("u", "add login"), { kind: "agent", id: "a", at: 1, text: "Done with step one" }], [{ content: "Form", status: "completed" }, { content: "API", status: "pending" }], ["a.ts"]);
    expect(note).toContain("- add login");
    expect(note).toContain("[x] Form");
    expect(note).toContain("a.ts");
    expect(note).toContain("Done with step one");
  });
  it("runs a plan one step at a time", () => {
    const todos = [{ content: "A", status: "completed" as const }, { content: "B", status: "pending" as const }];
    expect(nextStep(todos)?.index).toBe(1);
    expect(stepPrompt(todos, 1)).toContain("step 2 of 2 only: B");
    expect(nextStep([{ content: "A", status: "completed" }])).toBeNull();
  });
});

describe("queue", () => {
  const item = (id: string, status: QueueItem["status"]): QueueItem => ({ id, title: id, prompt: id, cwd: null, profileId: "p", status });
  it("starts waiting items up to the parallel limit", () => {
    const q = { ...emptyQueue(), running: true, parallel: 2, items: [item("a", "running"), item("b", "waiting"), item("c", "waiting")] };
    expect(queueToStart(q).map((i) => i.id)).toEqual(["b"]);
    expect(queueToStart({ ...q, running: false })).toEqual([]);
  });
  it("schedules a start time today or tomorrow", () => {
    const now = new Date(2026, 11, 4, 22, 0);
    expect(new Date(nextStartTime("23:30", now)!).getDate()).toBe(4);
    expect(new Date(nextStartTime("06:00", now)!).getDate()).toBe(5);
    expect(nextStartTime("25:00", now)).toBeNull();
  });
  it("groups the background inbox into review, active and failed", () => {
    const items = [item("a", "waiting"), item("b", "running"), item("c", "done"), item("d", "needs-you"), item("e", "failed")];
    const groups = partitionQueue(items);
    expect(groups.ready.map((i) => i.id)).toEqual(["c", "d"]);
    expect(groups.active.map((i) => i.id)).toEqual(["a", "b"]);
    expect(groups.history.map((i) => i.id)).toEqual(["e"]);
    expect(nextReview(items)?.id).toBe("c");
    expect(inboxCounts(items)).toEqual({ ready: 2, active: 2, failed: 1 });
  });
  it("lists what a model handoff carries", () => {
    expect(handoffChecklist("engine")).toEqual(["Thread and tool history", "Current plan", "Changed files", "Written handoff"]);
    expect(handoffChecklist("same")).toEqual(["Same conversation", "Same model settings"]);
  });
});

describe("router", () => {
  const m = (model: string, extra: Partial<CatalogModel> = {}): CatalogModel => ({ instanceId: "i", model, engine: "E", label: model, local: false, signedIn: true, available: true, access: "subscription", effortLevels: [], ...extra } as CatalogModel);
  const models = [m("claude-opus-5-5"), m("gpt-5-mini"), m("ollama::qwen2.5-coder:7b", { local: true }), m("sonnet-api", { access: "api" })];
  it("judges how big a job is", () => {
    expect(effortOf("fix the typo in the README")).toBe("light");
    expect(effortOf("refactor the auth layer across the codebase")).toBe("heavy");
    expect(effortOf("add a settings toggle for dark mode")).toBe("normal");
  });
  it("gives big jobs the strongest model and small ones a lighter one, never a pay-per-use one by default", () => {
    expect(routeModel("refactor the whole app", models)?.pick.model).toBe("claude-opus-5-5");
    expect(routeModel("fix a typo", models)?.pick.model).toBe("gpt-5-mini");
    expect(routeModel("refactor", [m("sonnet-api", { access: "api" })])).toBeNull();
    expect(routeModel("refactor the whole app", models, { outOfQuota: (x) => x.model === "claude-opus-5-5" })?.pick.model).not.toBe("claude-opus-5-5");
  });
});

describe("budget, briefing, commands, bench", () => {
  it("stops at a cap", () => {
    expect(budgetCheck({ perSession: 2, perDay: null }, { session: 2.5, day: 3 }).ok).toBe(false);
    expect(budgetCheck({ perSession: null, perDay: 10 }, { session: 2.5, day: 3 }).ok).toBe(true);
  });
  it("briefs what finished, what is stuck, and what is next", () => {
    const s = (threadId: string, state: Session["state"]) => ({ threadId, title: threadId.toUpperCase(), state } as Session);
    const b = briefing([s("a", "idle"), s("b", "needs-you"), s("c", "idle")], [{ threadId: "a", ok: true, at: 10 }, { threadId: "c", ok: false, at: 10 }, { threadId: "z", ok: true, at: 1 }], { ...emptyQueue(), items: [{ id: "q", title: "q", prompt: "q", cwd: null, profileId: "p", status: "waiting" }] }, 5);
    expect(b.done.map((d) => d.title)).toEqual(["A"]);
    expect(b.stuck.map((d) => `${d.title}:${d.why}`)).toEqual(["B:waiting on you", "C:failed"]);
    expect(b.next.length).toBe(3);
  });
  it("expands your own commands", () => {
    const cmds = [{ name: "ship", prompt: "Ship it." }];
    expect(expandCommand("/ship", cmds)).toBe("Ship it.");
    expect(expandCommand("/ship only the API", cmds)).toBe("Ship it.\n\nAlso: only the API");
    expect(expandCommand("/nope", cmds)).toBeNull();
    expect(validCommandName("fix-tests")).toBe(true);
    expect(validCommandName("Fix Tests")).toBe(false);
  });
  it("counts interventions and scores a bench run", () => {
    expect(interventions([user("a", "go"), { kind: "ask", id: "k", at: 1, requestId: "r", tool: "Bash", summary: "", question: false, choices: [], allowSession: false }, user("b", "more")])).toBe(2);
    const bench: Bench = { tasks: [{ id: "t1", title: "T1", prompt: "p", cwd: "C:/r", check: "npm test" }, { id: "t2", title: "T2", prompt: "p", cwd: "C:/r", check: "" }], configs: [{ id: "c1", label: "Kerr + Opus", profileId: "p", model: null }], runs: [] };
    const run = { id: "r", at: 0, label: "x", results: [{ taskId: "t1", configId: "c1", startedAt: 0, endedAt: 120_000, passed: true, interventions: 1, tokens: 100, cost: 0.5 }] };
    expect(nextBenchPair(bench, run)?.task.id).toBe("t2");
    const [score] = benchScores(run, bench.configs);
    expect(score).toMatchObject({ passed: 1, passRate: 1, avgMinutes: 2, interventions: 1, tokens: 100, cost: 0.5 });
  });
});
