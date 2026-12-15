import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatMember, KerrEngineInstance, KerrEngines } from "../kerr/engines.ts";
import { createKerrChatsRoutes, isChatWait } from "./kerr-chats.ts";
import type { RouteContext } from "./table.ts";
import { patchSettings } from "../kerr/settings.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

/** Replies by step; every voter picks the answer from engine "a" when it can, else "b". */
const engine = (id: string, _access: "subscription" | "api" = "subscription", opts: { tie?: boolean; slow?: boolean } = {}): KerrEngineInstance => ({
  instanceId: id, driverKind: id, displayName: id.toUpperCase(), enabled: true, models: { default: "m", options: [{ id: "m", label: `${id} model` }] },
  generateText: async (prompt, o) => {
    if (opts.slow) await new Promise((_r, j) => o?.signal?.addEventListener("abort", () => j(new Error("aborted"))));
    o?.onUsage?.({ model: "m", input: 10, output: 5 });
    if (prompt.includes("Discussion round")) return `ok\nFINAL ANSWER:\nfinal ${id}\nSTATUS: agree`;
    if (prompt.includes("Pick the best one")) {
      const labelOf = (t: string) => [...prompt.matchAll(/Answer ([A-Z]):\n([^\n]*)/g)].find((x) => x[2] === t)?.[1];
      return (opts.tie ? labelOf(`final ${id === "a" ? "b" : "a"}`) : labelOf("final a") ?? labelOf("final b")) ?? "A";
    }
    return `answer ${id}`;
  },
});

function setup(list: KerrEngineInstance[], access: Record<string, "subscription" | "api"> = {}, warmed: ChatMember[][] = [], existing?: string) {
  const dir = existing ?? mkdtempSync(join(tmpdir(), "kerr-chats-route-"));
  if (!existing) roots.push(dir);
  const booked: string[] = [];
  const engines: KerrEngines = { instances: () => list, access: (id) => access[id] ?? "subscription", signedIn: () => true, book: (chat, inst) => booked.push(`${chat}:${inst}`) };
  const routes = createKerrChatsRoutes(dir, () => engines, async (members) => { warmed.push([...members]); return []; });
  const call = async (method: string, path: string, body?: unknown, admin = true) => {
    let status = 0; let out: Record<string, any> = {};
    const url = new URL(`http://x${path}`);
    await routes({ req: {}, res: {}, url, path: url.pathname, method, auth: { kind: "loopback", scopes: admin ? ["admin"] : [] },
      json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; }, readBody: async () => body } as unknown as RouteContext);
    return { status, body: out };
  };
  const settle = async (id: string) => {
    for (let i = 0; i < 200; i++) {
      const { body } = await call("GET", `/api/kerr/chats/${id}`);
      const q = body.chat.questions.at(-1);
      if (q && q.state !== "running") return body.chat;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("never settled");
  };
  return { call, settle, booked, dir };
}

describe("Chats routes", () => {
  it("rehearses without creating a room and rejects a stale preview before starting", async () => {
    const { call, settle, booked, dir } = setup([engine("a"), engine("b")]);
    const initial = (await call("GET", "/api/kerr/chats/rehearsal")).body;
    expect(initial.seats).toHaveLength(2);
    expect(initial.seats[0]?.payer).toBe("plan");
    expect((await call("GET", "/api/kerr/chats")).body.chats).toEqual([]);
    expect(booked).toEqual([]);
    patchSettings(dir, { billing: "allow-metered" });
    expect((await call("POST", "/api/kerr/chats/rehearsal", { text: "Fixture question", key: initial.key })).status).toBe(409);
    expect((await call("GET", "/api/kerr/chats")).body.chats).toEqual([]);
    const updated = (await call("GET", "/api/kerr/chats/rehearsal")).body;
    const started = await call("POST", "/api/kerr/chats/rehearsal", { text: "Fixture question", key: updated.key });
    expect(started.status).toBe(202);
    expect((await settle(started.body.chat.id)).questions[0]?.mode).toBe(updated.mode);
  });
  it("rechecks billing between rounds after a permitted API seat has answered", async () => {
    let calls = 0;
    let root = "";
    const paid = { ...engine("paid"), generateText: async () => {
      calls++;
      patchSettings(root, { billing: "subscriptions-only" });
      return "first answer";
    } };
    const { call, settle, dir } = setup([paid, engine("other")], { paid: "api" });
    root = dir;
    patchSettings(dir, { billing: "allow-metered" });
    const { chat } = (await call("POST", "/api/kerr/chats", {})).body;
    expect((await call("POST", `/api/kerr/chats/${chat.id}/ask`, { text: "Compare answers", mode: "consensus" })).status).toBe(202);
    await settle(chat.id);
    expect(calls).toBe(1);
  });
  it("creates a chat with every usable model, runs a question to a winner, and books usage", async () => {
    const { call, settle, booked } = setup([engine("a"), engine("b"), engine("c"), engine("paid")], { paid: "api" });
    expect((await call("GET", "/api/kerr/chats", undefined, false)).status).toBe(403);
    const members = (await call("GET", "/api/kerr/chats/members")).body.members;
    expect(members.map((m: { instanceId: string }) => m.instanceId)).toEqual(["a", "b", "c"]);
    const { chat } = (await call("POST", "/api/kerr/chats", {})).body;
    expect(chat.members).toHaveLength(3);
    expect((await call("POST", `/api/kerr/chats/${chat.id}/ask`, { text: "Best pizza?" })).status).toBe(202);
    const done = await settle(chat.id);
    expect(done.title).toBe("Best pizza?");
    expect(done.questions[0]).toMatchObject({ state: "done", outcome: { kind: "winner", memberKey: "a::m" } });
    expect(booked.length).toBeGreaterThan(0);
    expect((await call("GET", "/api/kerr/chats")).body.chats[0]).toMatchObject({ id: chat.id, running: false });
  });

  it("refuses a second question while one runs, and stops on request", async () => {
    const { call, settle } = setup([engine("a", "subscription", { slow: true }), engine("b", "subscription", { slow: true })]);
    const { chat } = (await call("POST", "/api/kerr/chats", {})).body;
    expect((await call("POST", `/api/kerr/chats/${chat.id}/ask`, { text: "One" })).status).toBe(202);
    expect((await call("POST", `/api/kerr/chats/${chat.id}/ask`, { text: "Two" })).body).toEqual({ error: "A question is still running" });
    await call("POST", `/api/kerr/chats/${chat.id}/stop`);
    expect((await settle(chat.id)).questions[0].state).toBe("stopped");
  });

  it("holds a GET with ?wait=<updatedAt> until the chat changes, so the page sees each post at once", async () => {
    const { call, settle } = setup([engine("a", "subscription", { slow: true }), engine("b", "subscription", { slow: true })]);
    const { chat } = (await call("POST", "/api/kerr/chats", {})).body;
    await call("POST", `/api/kerr/chats/${chat.id}/ask`, { text: "One" });
    const seen = (await call("GET", `/api/kerr/chats/${chat.id}`)).body.chat;
    expect((await call("GET", `/api/kerr/chats/${chat.id}?wait=1`)).body.chat.updatedAt).toBe(seen.updatedAt);
    let answered = false;
    const held = call("GET", `/api/kerr/chats/${chat.id}?wait=${seen.updatedAt}`).then((r) => { answered = true; return r; });
    await new Promise((r) => setTimeout(r, 60));
    expect(answered).toBe(false);
    await call("POST", `/api/kerr/chats/${chat.id}/stop`);
    const next = (await held).body.chat;
    expect(next.updatedAt).toBeGreaterThan(seen.updatedAt);
    await settle(chat.id);
    const done = (await call("GET", `/api/kerr/chats/${chat.id}`)).body.chat;
    expect((await call("GET", `/api/kerr/chats/${chat.id}?wait=${done.updatedAt}`)).body.chat.questions[0].state).toBe("stopped");
  });

  it("lets the person pick on a tie", async () => {
    const { call, settle } = setup([engine("a", "subscription", { tie: true }), engine("b", "subscription", { tie: true })]);
    const { chat } = (await call("POST", "/api/kerr/chats", {})).body;
    await call("POST", `/api/kerr/chats/${chat.id}/ask`, { text: "Tie?" });
    const tied = await settle(chat.id);
    expect(tied.questions[0].state).toBe("awaiting-pick");
    expect((await call("POST", `/api/kerr/chats/${chat.id}/pick`, { questionId: tied.questions[0].id, memberKey: "zzz::m" })).status).toBe(400);
    const picked = (await call("POST", `/api/kerr/chats/${chat.id}/pick`, { questionId: tied.questions[0].id, memberKey: "b::m" })).body.chat;
    expect(picked.questions[0]).toMatchObject({ state: "done", picked: "b::m" });
  });

  it("lets a member answer on another of its engine's models", async () => {
    const two = (id: string): KerrEngineInstance => ({ ...engine(id), models: { default: "m", options: [{ id: "m", label: `${id} model` }, { id: "m2", label: `${id} mini` }] } });
    const { call, settle } = setup([two("a"), two("b")]);
    const { chat } = (await call("POST", "/api/kerr/chats", {})).body;
    const switched = chat.members.map((x: { instanceId: string }) => (x.instanceId === "b" ? { ...x, model: "m2", label: "b mini" } : x));
    await call("PATCH", `/api/kerr/chats/${chat.id}`, { members: switched });
    await call("POST", `/api/kerr/chats/${chat.id}/ask`, { text: "Switched?" });
    const done = await settle(chat.id);
    expect(done.questions[0].out).toEqual([]);
    expect(done.questions[0].posts.some((p: { memberKey: string }) => p.memberKey === "b::m2")).toBe(true);
  });

  it("checks input, saves members as the default, and deletes", async () => {
    const { call } = setup([engine("a"), engine("b")]);
    const { chat } = (await call("POST", "/api/kerr/chats", {})).body;
    expect((await call("POST", `/api/kerr/chats/${chat.id}/ask`, { text: "  " })).status).toBe(400);
    const one = [chat.members[1]];
    expect((await call("PATCH", `/api/kerr/chats/${chat.id}`, { members: one, title: "Mine" })).body.chat).toMatchObject({ title: "Mine", members: one });
    expect((await call("POST", "/api/kerr/chats", {})).body.chat.members).toEqual(one);
    expect((await call("DELETE", `/api/kerr/chats/${chat.id}`)).status).toBe(200);
    expect((await call("GET", `/api/kerr/chats/${chat.id}`)).status).toBe(404);
  });
});

describe("warming the room's local models", () => {
  it("warms the chat's members while the person types", async () => {
    const warmed: ChatMember[][] = [];
    const local = { ...engine("qwen"), models: { default: "ollama::qwen2.5-coder:7b-16k", options: [{ id: "ollama::qwen2.5-coder:7b-16k", label: "Qwen local" }] } };
    const { call } = setup([local], {}, warmed);
    const made = await call("POST", "/api/kerr/chats", {});
    const res = await call("POST", `/api/kerr/chats/${made.body.chat.id}/warm`);
    expect(res.status).toBe(202);
    expect(warmed.flat().map((m) => m.model)).toEqual(["ollama::qwen2.5-coder:7b-16k"]);
  });
});

describe("one seat per LLM family", () => {
  const model = (id: string, models: string[], driverKind = id): KerrEngineInstance => ({ ...engine(id), driverKind, models: { default: models[0]!, options: models.map((m) => ({ id: m, label: m })) } });

  it("a new room takes Emilio's seats, each on its highest usable model, never a per-token engine", async () => {
    const { call } = setup([
      model("claude", ["claude-sonnet-5", "claude-fable-5-2"], "claudeAgent"), model("claudeApi", ["claude-fable-5-2"], "claudeAgent"),
      model("codex", ["gpt-6.2-sol", "gpt-6.2-astra"]), model("cursor", ["auto", "gemini-4-carbon"], "cursorAgent"),
      model("githubCopilot", ["auto"], "copilotAgent"),
    ], { claudeApi: "api" });
    const made = await call("POST", "/api/kerr/chats", {});
    expect(made.body.chat.members.map((m: ChatMember) => `${m.instanceId} ${m.model}`)).toEqual(["codex gpt-6.2-astra", "claude claude-fable-5-2", "githubCopilot auto", "cursor gemini-4-carbon"]);
  });

  it("a saved room stays as picked, but a seat whose engine cannot answer now gets that seat's default", async () => {
    const { call } = setup([model("claude", ["claude-fable-5-2"], "claudeAgent"), model("cursor", ["claude-opus-5"], "cursorAgent"), model("codex", ["gpt-6.2-astra"])]);
    const made = await call("POST", "/api/kerr/chats", {});
    await call("PATCH", `/api/kerr/chats/${made.body.chat.id}`, { members: [
      { instanceId: "gone", model: "gpt-6.2-sol", label: "x", engine: "Gone", direct: true },
      { instanceId: "cursor", model: "claude-opus-5", label: "x", engine: "Cursor", direct: true },
    ] });
    const next = await call("POST", "/api/kerr/chats", {});
    expect(next.body.chat.members.map((m: ChatMember) => `${m.instanceId} ${m.model}`)).toEqual(["codex gpt-6.2-astra", "cursor claude-opus-5"]);
  });

  it("lists the seats to choose from, highest first, with Connect for Z.ai when it is missing", async () => {
    const { call } = setup([model("claude", ["claude-sonnet-5", "claude-fable-5-2"], "claudeAgent"), model("codex", ["gpt-6.2-astra"])]);
    const res = await call("GET", "/api/kerr/chats/members");
    expect(res.body.families.map((f: { id: string; options: { model: string }[]; connect?: string }) => `${f.id} ${f.options[0]?.model ?? f.connect}`)).toEqual(["chatgpt gpt-6.2-astra", "claude claude-fable-5-2", "glm zai"]);
  });

  it("adding a second model for a seat replaces the first", async () => {
    const { call } = setup([model("claude", ["claude-sonnet-5", "claude-fable-5-2"], "claudeAgent"), model("droid", ["claude-opus-5"], "droidAgent"), model("codex", ["gpt-6.2-astra"])]);
    const made = await call("POST", "/api/kerr/chats", {});
    const id = made.body.chat.id;
    const members = [...made.body.chat.members, { instanceId: "droid", model: "claude-opus-5", label: "claude-opus-5", engine: "DROID", direct: true }];
    const res = await call("PATCH", `/api/kerr/chats/${id}`, { members });
    expect(res.body.chat.members.map((m: ChatMember) => m.model)).toEqual(["gpt-6.2-astra", "claude-opus-5"]);
  });

  it("marks only a held chat GET as a long poll, so workspace maintenance does not wait on it", () => {
    const u = (p: string) => new URL(`http://x${p}`);
    expect(isChatWait("GET", u("/api/kerr/chats/c1?wait=123"))).toBe(true);
    expect(isChatWait("GET", u("/api/kerr/chats/c1"))).toBe(false);
    expect(isChatWait("POST", u("/api/kerr/chats/c1?wait=123"))).toBe(false);
    expect(isChatWait("GET", u("/api/kerr/chats/c1/ask?wait=123"))).toBe(false);
  });
});

/** Answers every mode's prompts: a cites the evidence and the others do not; debaters and judges answer in form. */
const modal = (id: string, opts: { slow?: boolean } = {}): KerrEngineInstance => ({
  ...engine(id),
  generateText: async (prompt, o) => {
    if (opts.slow) await new Promise((_r, j) => o?.signal?.addEventListener("abort", () => j(new Error("aborted"))));
    if (prompt.includes("CONCLUSION: <")) return id === "a" ? "CONCLUSION: On.\nCLAIMS:\n- Faster [E1]\nEVIDENCE: sufficient" : "CONCLUSION: Off.\nCLAIMS:\n- Risky\nEVIDENCE: sufficient";
    if (prompt.includes("Check each one against the evidence")) return "A: supported\nB: supported\nCONTRADICTIONS: none";
    if (prompt.includes("Name the two strongest opposing positions")) return "POSITION A: On.\nPOSITION B: Off.";
    if (prompt.includes("This is the opening statement")) return `${id} opens`;
    if (prompt.includes("This is your rebuttal")) return `STRONGEST OPPOSING ARGUMENT: x\nRESPONSE: ${id}\nWHAT STILL STANDS: y`;
    if (prompt.includes("STRONGEST FOR A: <")) return "STRONGEST FOR A: speed\nSTRONGEST FOR B: memory\nAGREEMENT: stability\nUNRESOLVED: headroom\nVERDICT: none";
    return engine(id).generateText!(prompt, o);
  },
});

describe("Chats modes", () => {
  it("runs Evidence and Debate, saves each mode with its question, and reads them back unchanged after a reload", async () => {
    const list = [modal("a"), modal("b"), modal("c")];
    const { call, settle, dir } = setup(list);
    const { chat } = (await call("POST", "/api/kerr/chats", {})).body;
    expect((await call("POST", `/api/kerr/chats/${chat.id}/ask`, { text: "Cache?", mode: "evidence", evidence: [{ label: "Bench", text: "p95 840 ms off, 210 ms on" }] })).status).toBe(202);
    let done = await settle(chat.id);
    expect(done.questions[0]).toMatchObject({ mode: "evidence", evidence: [{ id: "E1", label: "Bench", text: "p95 840 ms off, 210 ms on" }], outcome: { kind: "grounded", memberKey: "a::m" }, report: { references: ["E1"], unsupported: ["b::m", "c::m"] } });
    expect(done.questions[0].posts.map((p: { step: string }) => p.step)).not.toContain("vote");
    expect((await call("POST", `/api/kerr/chats/${chat.id}/ask`, { text: "Cache, argued?", mode: "debate" })).status).toBe(202);
    done = await settle(chat.id);
    expect(done.questions[1]).toMatchObject({ mode: "debate", outcome: { kind: "synthesis", memberKey: "c::m", independent: true }, debate: { judge: "c::m", positions: { A: "On.", B: "Off." } } });
    expect(done.questions[1].debate.synthesis.verdict).toBeUndefined();
    // The debate prompt carried the evidence question's grounded conclusion forward, as Consensus carries its winner.
    expect(done.questions[1].posts.filter((p: { step: string }) => p.step === "opening")).toHaveLength(2);

    const again = setup(list, {}, [], dir);
    const reloaded = (await again.call("GET", `/api/kerr/chats/${chat.id}`)).body.chat;
    expect(reloaded.questions).toEqual(done.questions);
  });

  it("runs a question with no mode exactly as before and stores no mode on it", async () => {
    const { call, settle } = setup([modal("a"), modal("b"), modal("c")]);
    const { chat } = (await call("POST", "/api/kerr/chats", {})).body;
    await call("POST", `/api/kerr/chats/${chat.id}/ask`, { text: "Best pizza?" });
    const q = (await settle(chat.id)).questions[0];
    expect("mode" in q).toBe(false);
    expect(q.outcome).toMatchObject({ kind: "winner", memberKey: "a::m" });
    expect(q.votes.length).toBeGreaterThan(0);
  });

  it("refuses an unknown mode, evidence outside Evidence mode, and Evidence mode without evidence, starting nothing", async () => {
    const { call } = setup([modal("a"), modal("b")]);
    const { chat } = (await call("POST", "/api/kerr/chats", {})).body;
    const ask = (body: unknown) => call("POST", `/api/kerr/chats/${chat.id}/ask`, body);
    expect((await ask({ text: "x", mode: "vote" })).body).toEqual({ error: "mode must be consensus, evidence or debate" });
    expect((await ask({ text: "x", mode: "debate", evidence: [{ text: "e" }] })).body).toEqual({ error: "Evidence goes with Evidence mode" });
    expect((await ask({ text: "x", evidence: [{ text: "e" }] })).status).toBe(400);
    expect((await ask({ text: "x", mode: "evidence" })).body).toEqual({ error: "Evidence mode needs at least one piece of evidence" });
    expect((await ask({ text: "x", mode: "evidence", evidence: [{ text: "" }] })).body).toEqual({ error: "Evidence 1 is empty" });
    expect((await call("GET", `/api/kerr/chats/${chat.id}`)).body.chat.questions).toEqual([]);
  });

  it("explains why Debate cannot start with fewer than two usable models, and does not switch modes", async () => {
    const { call } = setup([modal("a"), modal("paid")], { paid: "api" });
    const members = [{ instanceId: "a", model: "m", label: "a model", engine: "A", direct: true }, { instanceId: "paid", model: "m", label: "paid model", engine: "PAID", direct: true }];
    const { chat } = (await call("POST", "/api/kerr/chats", { members })).body;
    const res = await call("POST", `/api/kerr/chats/${chat.id}/ask`, { text: "x", mode: "debate" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/^Debate needs at least 2 models that can answer now; this room has 1\. Not answering now: paid model \(/);
    expect((await call("GET", `/api/kerr/chats/${chat.id}`)).body.chat.questions).toEqual([]);
  });

  it("stops an Evidence run on request and marks the question stopped", async () => {
    const { call, settle } = setup([modal("a", { slow: true }), modal("b", { slow: true })]);
    const { chat } = (await call("POST", "/api/kerr/chats", {})).body;
    await call("POST", `/api/kerr/chats/${chat.id}/ask`, { text: "x", mode: "evidence", evidence: [{ text: "e" }] });
    await call("POST", `/api/kerr/chats/${chat.id}/stop`);
    const q = (await settle(chat.id)).questions[0];
    expect(q).toMatchObject({ state: "stopped", mode: "evidence" });
    expect(q.outcome).toBeUndefined();
  });
});

describe("General department 1:1 seats", () => {
  it("builds distinct seats for every non-Chief General agent (including two Claude seats and API free-router) and supports syncGeneral", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-chats-general-"));
    roots.push(dir);
    const list: KerrEngineInstance[] = [
      { ...engine("claude"), driverKind: "claudeAgent", displayName: "Claude", models: { default: "claude-opus-5-5", options: [{ id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" }, { id: "claude-opus-5-5", label: "Claude Opus 5.5" }] } },
      { ...engine("openaiCompat"), driverKind: "openai-compat", displayName: "Other (OpenAI-compatible)", models: { default: "openrouter/free", options: [{ id: "openrouter/free", label: "Free Models Router (free)" }] } },
      { ...engine("grokBuild"), driverKind: "grokBuild", displayName: "Grok Build", models: { default: "grok-4.7", options: [{ id: "grok-4.7", label: "Grok 4.7" }] } },
    ];
    const engines: KerrEngines = {
      instances: () => list,
      access: (id) => (id === "openaiCompat" ? "api" : "subscription"),
      signedIn: () => true,
      book: () => undefined,
      generalBots: () => [
        { id: "b-zen", name: "ZEN", section: "General", modelSelection: { instanceId: "claude", model: "claude-sonnet-5-5" } },
        { id: "b-free", name: "FREE MODEL ROUTER", section: "", modelSelection: { instanceId: "openaiCompat", model: "openrouter/free" } },
        { id: "b-claude", name: "CLAUDE", section: "General", modelSelection: { instanceId: "claude", model: "claude-opus-5-5" } },
        { id: "b-spacex", name: "SPACEX", section: "General", modelSelection: { instanceId: "grokBuild", model: "grok-4.7" } },
        { id: "b-chief", name: "Kerr", section: "General", chiefOfStaff: true, modelSelection: { instanceId: "claude", model: "claude-opus-5-5" } },
        { id: "b-other", name: "Ops Bot", section: "Ops", modelSelection: { instanceId: "grokBuild", model: "grok-4.7" } },
      ],
    };
    const routes = createKerrChatsRoutes(dir, () => engines);
    const call = async (method: string, path: string, body?: unknown) => {
      let status = 0; let out: Record<string, any> = {};
      const url = new URL(`http://x${path}`);
      await routes({ req: {}, res: {}, url, path: url.pathname, method, auth: { kind: "loopback", scopes: ["admin"] },
        json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; }, readBody: async () => body } as unknown as RouteContext);
      return { status, body: out };
    };

    const restricted = (await call("GET", "/api/kerr/chats/members")).body;
    expect(restricted.room.some((m: ChatMember) => m.instanceId === "openaiCompat")).toBe(false);
    expect(restricted.members.some((m: ChatMember) => m.instanceId === "openaiCompat")).toBe(false);
    patchSettings(dir, { billing: "allow-metered" });
    const meta = await call("GET", "/api/kerr/chats/members");
    expect(meta.body.room.map((m: ChatMember) => `${m.seatName}:${m.model}`)).toEqual([
      "ZEN:claude-sonnet-5-5",
      "FREE MODEL ROUTER:openrouter/free",
      "CLAUDE:claude-opus-5-5",
      "SPACEX:grok-4.7",
    ]);

    const created = await call("POST", "/api/kerr/chats", {});
    expect(created.body.chat.members.map((m: ChatMember) => `${m.seatName}:${m.model}`)).toEqual([
      "ZEN:claude-sonnet-5-5",
      "FREE MODEL ROUTER:openrouter/free",
      "CLAUDE:claude-opus-5-5",
      "SPACEX:grok-4.7",
    ]);

    // Custom trim saves a 1-seat override; syncGeneral restores all 4 and resets defaults for new chats.
    await call("PATCH", `/api/kerr/chats/${created.body.chat.id}`, { members: [created.body.chat.members[0]] });
    expect((await call("POST", "/api/kerr/chats", {})).body.chat.members).toHaveLength(1);
    const synced = await call("PATCH", `/api/kerr/chats/${created.body.chat.id}`, { syncGeneral: true });
    expect(synced.body.chat.members).toHaveLength(4);
    expect((await call("POST", "/api/kerr/chats", {})).body.chat.members).toHaveLength(4);
    patchSettings(dir, { billing: "subscriptions-only" });
    const refused = await call("POST", `/api/kerr/chats/${created.body.chat.id}/ask`, { text: "Review this" });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/billing|pay-per-token/i);
    expect((await call("GET", `/api/kerr/chats/${created.body.chat.id}`)).body.chat.questions).toHaveLength(0);
  });
});
