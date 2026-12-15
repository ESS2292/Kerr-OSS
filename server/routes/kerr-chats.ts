// Chats: the room answers each question in its mode (Consensus, Evidence or Debate). Admin scope; the person's own
// engines and subscriptions answer. While a question runs the page long-polls (GET ?wait=<updatedAt>), so each post
// shows the moment it is saved instead of on the next poll tick.
import { DATA_DIR } from "../config.ts";
import { deleteChat, listChats, newChat, readChat, readDefaultMembers, resetDefaultMembers, saveChat, saveDefaultMembers, type Chat } from "../kerr/chats.ts";
import { ask as askMember } from "../kerr/council-ask.ts";
import { sidePrompt } from "../kerr/chats-side.ts";
import { memberKey, MODES, settledText, type EvidenceItem, type LiveDraft, type Mode, type Question, type StepProgress } from "../kerr/council.ts";
import { readEvidence } from "../kerr/council-evidence.ts";
import { MIN_DEBATERS } from "../kerr/council-debate.ts";
import { runQuestion } from "../kerr/council-run.ts";
import { billingRefusal, candidatesFromMembers, generalRoomSeats, kerrEngines, roomCandidates, textCall, usableMembers, type ChatMember, type KerrEngines, type TextCallUsage } from "../kerr/engines.ts";
import { defaultRoom, oneSeatEach, seatChoices, seatOf } from "../kerr/seats.ts";
import { readSettings } from "../kerr/settings.ts";
import { warmLocalModels } from "../kerr/local-warm.ts";
import { rewarmCloudApis } from "../kerr/connection-warm.ts";
import { callAiMemoryTool, detectAiMemory, readAiMemorySettings } from "../kerr/ai-memory.ts";
import { PASS, type RouteHandler } from "./pass.ts";

const MEMORY_RECALL_TIMEOUT_MS = 350;
const MEMORY_FAIL_COOLDOWN_MS = 60_000;
let memoryUnreachableUntil = 0;

async function recallChatsMemory(dataDir: string, query: string): Promise<{ context: string; count: number } | null> {
  try {
    if (Date.now() < memoryUnreachableUntil) return null;
    if (!readAiMemorySettings(dataDir).autoBriefing) return null;
    const detection = detectAiMemory();
    if (!detection.installed) return null;
    const res = await callAiMemoryTool(detection, "memory_query", { query: query.slice(0, 220), limit: 3 }, { timeoutMs: MEMORY_RECALL_TIMEOUT_MS });
    if (!res.ok) {
      if (res.error && /abort|timeout|fetch|connect|ECONNREFUSED/i.test(res.error)) {
        memoryUnreachableUntil = Date.now() + MEMORY_FAIL_COOLDOWN_MS;
      }
      return null;
    }
    const raw = typeof res.text === "string" && res.text.trim()
      ? res.text.trim()
      : res.data !== undefined ? JSON.stringify(res.data) : "";
    if (!raw || raw === "[]" || raw === "{}" || /no (?:matching|relevant) (?:pages|results|notes)/i.test(raw)) return null;
    const lines = raw.split(/\r?\n/).filter((l) => l.trim());
    const count = Math.max(1, Math.min(3, lines.filter((l) => /^[-*#]|"path"|"title"/.test(l.trim())).length || 1));
    return { context: raw.slice(0, 900), count };
  } catch {
    memoryUnreachableUntil = Date.now() + MEMORY_FAIL_COOLDOWN_MS;
    return null;
  }
}

const MAX_QUESTION = 20_000;
const MAX_WAIT_MS = 25_000;

function isMember(value: unknown): value is ChatMember {
  const m = value as ChatMember;
  return Boolean(m) && typeof m.instanceId === "string" && typeof m.model === "string" && typeof m.label === "string" && typeof m.engine === "string" && typeof m.direct === "boolean";
}

/** A chat GET held open until the chat changes. It is a long poll, so workspace maintenance must not wait on it. */
export function isChatWait(method: string, url: URL): boolean {
  return method === "GET" && /^\/api\/kerr\/chats\/[^/]+$/.test(url.pathname) && url.searchParams.has("wait");
}

export function createKerrChatsRoutes(dir: string, engines: () => KerrEngines | null, warm: (members: readonly ChatMember[]) => Promise<string[]> = warmLocalModels): RouteHandler {
  const runs = new Map<string, AbortController>();
  const liveChats = new Map<string, Chat>();
  const liveMeta = new Map<string, { drafts: Map<string, LiveDraft>; progress: StepProgress | null; deltaTimer?: ReturnType<typeof setTimeout> }>();
  const readLive = (id: string): Chat | null => {
    const liveChat = liveChats.get(id);
    if (!liveChat) return null;
    const snap = structuredClone(liveChat);
    const meta = liveMeta.get(id);
    const lastQ = snap.questions.at(-1);
    if (meta && lastQ && lastQ.state === "running") {
      if (meta.drafts.size) {
        const drafts: Record<string, LiveDraft> = {};
        for (const [k, v] of meta.drafts) drafts[k] = { ...v };
        lastQ.liveDrafts = drafts;
      }
      if (meta.progress) lastQ.stepProgress = { ...meta.progress };
    }
    return snap;
  };
  const pendingSaves = new Map<string, ReturnType<typeof setTimeout>>();
  const flushSave = (chat: Chat) => {
    const t = pendingSaves.get(chat.id);
    if (t !== undefined) { clearTimeout(t); pendingSaves.delete(chat.id); }
    saveChat(dir, chat);
  };
  const scheduleSave = (chat: Chat) => {
    if (pendingSaves.has(chat.id)) return;
    pendingSaves.set(chat.id, setTimeout(() => {
      pendingSaves.delete(chat.id);
      const latest = liveChats.get(chat.id) ?? chat;
      saveChat(dir, latest);
    }, 150));
  };
  const waiters = new Map<string, Set<() => void>>();
  const changed = (id: string) => { const set = waiters.get(id); waiters.delete(id); set?.forEach((wake) => wake()); };
  const touch = (chat: Chat) => { chat.updatedAt = Math.max(Date.now(), chat.updatedAt + 1); };
  /** Resolves when the chat is saved again, the client disconnects, or after the timeout. */
  const nextChange = (id: string, ms: number, req?: { once?: (ev: "close", fn: () => void) => void; off?: (ev: "close", fn: () => void) => void }) => new Promise<void>((resolve) => {
    const set = waiters.get(id) ?? new Set();
    waiters.set(id, set);
    const wake = () => {
      clearTimeout(timer);
      set.delete(wake);
      if (typeof req?.off === "function") req.off("close", wake);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    set.add(wake);
    if (typeof req?.once === "function") req.once("close", wake);
  });
  const live = (id: string) => runs.has(id);
  const billing = () => readSettings(dir).billing;

  const newRoomMembers = (given: ChatMember[] | null = null) => {
    const e = engines();
    const policy = billing();
    const strip = ({ instanceId, model, label, engine, direct, seatId, seatName }: ChatMember): ChatMember => ({
      instanceId, model, label, engine, direct, ...(seatId ? { seatId } : {}), ...(seatName ? { seatName } : {}),
    });
    const usable = e ? usableMembers(e, policy).filter(m => m.usable) : [];
    const general = e ? generalRoomSeats(e, policy).map(strip) : [];
    const fresh = general.length ? general : e ? defaultRoom(roomCandidates(e, policy)).map(strip) : [];
    const driverOf = (instanceId: string) => e?.instances().find(i => i.instanceId === instanceId)?.driverKind;
    const saved = readDefaultMembers(dir)?.map(m => usable.some(u => u.instanceId === m.instanceId && u.models.some(o => o.id === m.model))
      ? m : fresh.find(f => seatOf(f, driverOf) === seatOf(m, driverOf)) ?? m);
    return oneSeatEach(given ?? saved ?? (fresh.length ? fresh : usable.map(strip)), driverOf);
  };

  const brainRoomPlan = () => {
    const e = engines();
    const policy = billing();
    const catalog = e ? usableMembers(e, policy) : [];
    const members = newRoomMembers();
    let ready = false;
    const blocked: string[] = [];
    const seats = members.map(member => {
      const state = catalog.find(m => m.instanceId === member.instanceId);
      const refusal = e && billingRefusal(e, member, policy);
      const payer = state?.models.find(m => m.id === member.model)?.payer ?? "unknown";
      const reason = refusal ?? (state?.usable ? null : state?.reason ?? "Not connected");
      if (refusal) blocked.push(refusal);
      if (!reason) ready = true;
      return { family: seatOf({ ...member, seatId: undefined }, id => e?.instances().find(i => i.instanceId === id)?.driverKind), member, payer, reason };
    });
    if (!ready && !blocked.length) blocked.push("No room models are ready. Open Chats to choose a model.");
    const mode: Mode = "consensus";
    const key = JSON.stringify([policy, mode, seats.map(({ member, payer, reason }) => [member.instanceId, member.model, payer, reason])]);
    return { members, seats, mode, billing: policy, blocked, key };
  };

  /** Members whose engine cannot answer now, with why. A member may run any of its engine's models, so usability is
   * the engine's, not the exact model's. */
  const unusable = (chat: Chat) => {
    const e = engines();
    const policy = billing();
    const usable = e ? usableMembers(e, policy) : [];
    return chat.members.flatMap((m) => {
      const state = usable.find((u) => u.instanceId === m.instanceId);
      const refused = e && billingRefusal(e, m, policy);
      if (refused) return [{ m, why: refused }];
      return state?.usable ? [] : [{ m, why: state?.reason ?? "not connected" }];
    });
  };

  const start = (chat: Chat, text: string, mode: Mode | undefined, evidence: EvidenceItem[] | undefined, only?: string[], steering?: string) => {
    const question: Question = {
      id: `q${chat.questions.length + 1}`, text, at: Date.now(), state: "running", step: "answer", posts: [], votes: [], out: [],
      ...(mode ? { mode } : {}), ...(evidence ? { evidence } : {}), ...(only ? { only } : {}), ...(steering ? { steering } : {}),
    };
    for (const { m } of unusable(chat)) question.out.push(memberKey(m));
    if (only) for (const m of chat.members) if (!only.includes(memberKey(m)) && !question.out.includes(memberKey(m))) question.out.push(memberKey(m));
    const history = chat.questions.flatMap((q) => { const a = settledText(q); return a ? [{ q: q.text, a }] : []; });
    chat.questions.push(question);
    if (chat.title === "New chat") chat.title = text.replace(/\s+/g, " ").slice(0, 60);
    touch(chat);
    saveChat(dir, chat);
    changed(chat.id);
    const stop = new AbortController();
    runs.set(chat.id, stop);
    liveChats.set(chat.id, chat);
    const meta = { drafts: new Map<string, LiveDraft>(), progress: null as StepProgress | null, deltaTimer: undefined as ReturnType<typeof setTimeout> | undefined };
    liveMeta.set(chat.id, meta);
    const flushDelta = () => {
      if (meta.deltaTimer !== undefined) { clearTimeout(meta.deltaTimer); meta.deltaTimer = undefined; }
      if (!runs.has(chat.id)) return;
      touch(chat);
      changed(chat.id);
    };
    const saveSig = (q: Question) => `${q.state}|${q.step}|${q.posts.length}|${q.votes.length}|${q.out.length}|${q.picked ?? ""}|${q.outcome?.kind ?? ""}`;
    let lastSavedSig = saveSig(question);
    const save = (q: Question) => {
      // Remove any draft whose seat has now posted for the current step.
      for (const p of q.posts) {
        const d = meta.drafts.get(p.memberKey);
        if (d && d.step === p.step) meta.drafts.delete(p.memberKey);
      }
      const sig = saveSig(q);
      if (sig === lastSavedSig && q.state === "running") return;
      lastSavedSig = sig;
      chat.questions[chat.questions.length - 1] = q;
      touch(chat);
      if (q.state === "running") scheduleSave(chat);
      else flushSave(chat);
      changed(chat.id);
    };
    const members = chat.members.filter((m) => !question.out.includes(memberKey(m)));
    void (async () => {
      const recalled = await recallChatsMemory(dir, text);
      const ruled = steering ? [{ q: "[Room rules: follow these in every answer]", a: steering }, ...history] : history;
      const effectiveHistory = recalled
        ? [...ruled, { q: "[Recalled from Kerr ai-memory]", a: recalled.context }]
        : ruled;
      if (recalled) {
        question.memoryCount = recalled.count;
      }
      await runQuestion({
        members, history: effectiveHistory, question, save, signal: stop.signal,
        onDelta: (mKey, stepName, delta) => {
          if (!delta) return;
          const prev = meta.drafts.get(mKey);
          const isFirst = !prev || prev.step !== stepName;
          const textDelta = !isFirst ? prev.text + delta : delta;
          meta.drafts.set(mKey, { step: stepName, text: textDelta.length > 16_000 ? textDelta.slice(-16_000) : textDelta });
          if (isFirst) flushDelta();
          else if (meta.deltaTimer === undefined) meta.deltaTimer = setTimeout(flushDelta, 65);
        },
        onProgress: (progress) => {
          if (!progress || (meta.progress && meta.progress.step !== progress.step)) meta.drafts.clear();
          meta.progress = progress;
        },
        call: (member, prompt, o) => {
          const e = engines();
          const refusal = e && billingRefusal(e, member, billing());
          if (refusal) return Promise.reject(new Error(refusal));
          const fn = e ? textCall(e, member) : null;
          if (!fn) return Promise.reject(new Error("This engine is not connected"));
          return fn(prompt, { ...o, onUsage: (u) => { try { e!.book(chat.id, member.instanceId, e!.instances().find((i) => i.instanceId === member.instanceId)?.driverKind ?? member.instanceId, u); } catch { /* usage is best effort */ } } });
        },
      });
    })().catch((error: unknown) => {
      question.state = "interrupted";
      save(question);
      console.warn("kerr chats: question failed", error);
    }).finally(() => {
      if (meta.deltaTimer !== undefined) { clearTimeout(meta.deltaTimer); meta.deltaTimer = undefined; }
      flushSave(chat);
      runs.delete(chat.id);
      liveChats.delete(chat.id);
      liveMeta.delete(chat.id);
      changed(chat.id);
    });
  };

  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    if (path !== "/api/kerr/chats" && !path.startsWith("/api/kerr/chats/")) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Chats require the admin scope" });

    if (path === "/api/kerr/chats") {
      if (method === "GET") return json(res, 200, { chats: listChats(dir, live) });
      if (method !== "POST") return PASS;
      const body = (await readBody(req)) as { members?: unknown } | null;
      const given = Array.isArray(body?.members) && body!.members.every(isMember) ? (body!.members as ChatMember[]) : null;
      const chat = newChat(newRoomMembers(given));
      saveChat(dir, chat);
      return json(res, 200, { chat });
    }

    if (path === "/api/kerr/chats/rehearsal") {
      if (method === "GET") return json(res, 200, brainRoomPlan());
      if (method !== "POST") return PASS;
      const body = (await readBody(req)) as { text?: unknown; key?: unknown } | null;
      const message = typeof body?.text === "string" ? body.text.trim() : "";
      if (!message || message.length > MAX_QUESTION) return json(res, 400, { error: "Ask something (up to 20,000 characters)" });
      const plan = brainRoomPlan();
      if (body?.key !== undefined && body.key !== plan.key) return json(res, 409, { error: "The room or billing policy has changed. Review the updated room before sending." });
      if (plan.blocked.length) return json(res, 409, { error: plan.blocked.join(" ") });
      const chat = newChat(plan.members);
      start(chat, message, plan.mode, undefined);
      return json(res, 202, { chat: structuredClone(chat) });
    }

    if (path === "/api/kerr/chats/members" && method === "GET") {
      const e = engines();
      const policy = billing();
      const members = e ? usableMembers(e, policy) : [];
      const candidates = e ? candidatesFromMembers(e, members) : [];
      const general = e ? generalRoomSeats(e, policy) : [];
      const room = general.length ? general : defaultRoom(candidates);
      // families: the seats and their models; room: the seats a new chat gets; generalRoom: live General dept seats.
      return json(res, 200, { billing: policy, members, families: seatChoices(candidates), room, generalRoom: general });
    }

    const [, , , , id, action] = path.split("/");
    let chat = id ? (readLive(id) ?? readChat(dir, id, live)) : null;
    if (!chat) return json(res, 404, { error: "No such chat" });
    const since = Number(url.searchParams.get("wait"));
    if (!action && method === "GET" && since && chat.updatedAt === since && live(chat.id)) {
      await nextChange(chat.id, MAX_WAIT_MS, req);
      if (res.writableEnded || res.destroyed) return;
      chat = readLive(chat.id) ?? readChat(dir, chat.id, live) ?? chat;
    }

    // The person is typing: load the room's local models now so their first answer does not wait for the load.
    if (action === "warm" && method === "POST") {
      const e = engines();
      const policy = billing();
      if (e) void warm(chat.members.filter(m => !billingRefusal(e, m, policy))).catch(() => undefined);
      void rewarmCloudApis().catch(() => undefined);
      return json(res, 202, { ok: true });
    }

    if (!action) {
      if (method === "GET") return json(res, 200, { chat });
      if (method === "DELETE") {
        runs.get(chat.id)?.abort();
        const t = pendingSaves.get(chat.id);
        if (t !== undefined) { clearTimeout(t); pendingSaves.delete(chat.id); }
        liveChats.delete(chat.id);
        deleteChat(dir, chat.id);
        return json(res, 200, { ok: true });
      }
      if (method !== "PATCH") return PASS;
      const body = (await readBody(req)) as { title?: unknown; members?: unknown; syncGeneral?: unknown } | null;
      if (typeof body?.title === "string" && body.title.trim()) chat.title = body.title.trim().slice(0, 120);
      if (body?.syncGeneral === true) {
        const e = engines();
        const general = e ? generalRoomSeats(e, billing()) : [];
        if (general.length) {
          chat.members = general;
          resetDefaultMembers(dir);
        }
      } else if (body?.members !== undefined) {
        if (!Array.isArray(body.members) || !body.members.every(isMember)) return json(res, 400, { error: "members must be a list of models" });
        chat.members = oneSeatEach((body.members as ChatMember[]).map(({ instanceId, model, label, engine, direct, seatId, seatName }) => ({
          instanceId, model, label, engine, direct,
          ...(seatId ? { seatId } : {}),
          ...(seatName ? { seatName } : {}),
        })),
          (instanceId) => engines()?.instances().find((i) => i.instanceId === instanceId)?.driverKind);
        saveDefaultMembers(dir, chat.members);
      }
      touch(chat);
      saveChat(dir, chat);
      return json(res, 200, { chat });
    }

    if (method !== "POST") return PASS;
    if (action === "ask") {
      const body = (await readBody(req)) as { text?: unknown; mode?: unknown; evidence?: unknown; only?: unknown; steering?: unknown } | null;
      const text = body?.text;
      if (typeof text !== "string" || !text.trim() || text.length > MAX_QUESTION) return json(res, 400, { error: "Ask something (up to 20,000 characters)" });
      if (body?.mode !== undefined && body.mode !== null && !MODES.includes(body.mode as Mode)) return json(res, 400, { error: "mode must be consensus, evidence or debate" });
      const mode = (body?.mode ?? undefined) as Mode | undefined;
      let evidence: EvidenceItem[] | undefined;
      if (mode === "evidence") {
        const read = readEvidence(body?.evidence);
        if ("error" in read) return json(res, 400, { error: read.error });
        evidence = read.items;
      } else if (body?.evidence !== undefined && body.evidence !== null) {
        return json(res, 400, { error: "Evidence goes with Evidence mode" });
      }
      if (live(chat.id)) return json(res, 409, { error: "A question is still running" });
      if (!chat.members.length) return json(res, 400, { error: "Add at least one model to this chat" });
      let only: string[] | undefined;
      if (body?.only !== undefined && body.only !== null) {
        const keys = chat.members.map(memberKey);
        if (!Array.isArray(body.only) || !body.only.length || !body.only.every((k) => typeof k === "string" && keys.includes(k))) return json(res, 400, { error: "only must list seats in this chat" });
        only = [...new Set(body.only as string[])];
        if (only.length === keys.length) only = undefined;
      }
      if (mode === "debate") {
        const out = unusable(chat).filter(({ m }) => !only || only.includes(memberKey(m)));
        const can = (only?.length ?? chat.members.length) - out.length;
        if (can < MIN_DEBATERS) {
          const why = out.length ? ` Not answering now: ${out.map(({ m, why }) => `${m.label} (${why})`).join(", ")}.` : "";
          return json(res, 400, { error: `Debate needs at least ${MIN_DEBATERS} models that can answer now; this room has ${can}.${why} Add a model, or ask in Consensus or Evidence mode.` });
        }
      }
      const e = engines();
      const policy = billing();
      const blocked = e && chat.members.map(m => billingRefusal(e, m, policy)).filter(Boolean);
      if (blocked?.length) return json(res, 409, { error: blocked.join(" ") });
      const steering = typeof body?.steering === "string" && body.steering.trim() ? body.steering.trim().slice(0, 4000) : undefined;
      start(chat, text.trim(), mode, evidence, only, steering);
      return json(res, 202, { questionId: chat.questions.at(-1)!.id, chat: structuredClone(chat) });
    }
    if (action === "side") {
      const body = (await readBody(req)) as { text?: unknown; memberKey?: unknown } | null;
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      if (!text || text.length > MAX_QUESTION) return json(res, 400, { error: "Ask something (up to 20,000 characters)" });
      const member = chat.members.find((m) => memberKey(m) === body?.memberKey);
      if (!member) return json(res, 400, { error: "Pick a seat in this chat" });
      const e = engines();
      const refusal = e && billingRefusal(e, member, billing());
      if (refusal) return json(res, 409, { error: refusal });
      const fn = e ? textCall(e, member) : null;
      if (!fn) return json(res, 409, { error: "This seat's AI is not connected" });
      const key = memberKey(member);
      const prompt = sidePrompt(chat, key, text);
      const stopSide = new AbortController();
      req.on("close", () => { if (!res.writableEnded) stopSide.abort(); });
      const book = (u: TextCallUsage) => { try { e!.book(chat!.id, member.instanceId, e!.instances().find((i) => i.instanceId === member.instanceId)?.driverKind ?? member.instanceId, u); } catch { /* usage is best effort */ } };
      const reply = await askMember((_m, p, o) => fn(p, { ...o, onUsage: book }), member, prompt, stopSide.signal);
      const target = liveChats.get(chat.id) ?? readChat(dir, chat.id, live) ?? chat;
      const message = { id: `s${Date.now().toString(36)}`, at: Date.now(), memberKey: key, text, ...("text" in reply ? { reply: reply.text } : { failed: reply.failed }) };
      target.side = [...(target.side ?? []), message].slice(-200);
      touch(target);
      saveChat(dir, target);
      changed(target.id);
      return json(res, 200, { chat: structuredClone(target) });
    }
    if (action === "stop") {
      runs.get(chat.id)?.abort();
      return json(res, 200, { ok: true });
    }
    if (action === "pick") {
      const body = (await readBody(req)) as { questionId?: unknown; memberKey?: unknown } | null;
      const q = chat.questions.find((x) => x.id === body?.questionId);
      const canPickTie = q && q.state === "awaiting-pick" && q.outcome?.kind === "tie" && typeof body?.memberKey === "string" && q.outcome.memberKeys.includes(body.memberKey);
      const canPickCompare = q && q.state === "done" && q.outcome?.kind === "compare" && typeof body?.memberKey === "string" && q.outcome.memberKeys.includes(body.memberKey);
      const canPickOpen = q && q.state === "awaiting-pick" && q.outcome?.kind === "no-quorum" && typeof body?.memberKey === "string" && q.posts.some((p) => p.memberKey === body.memberKey && !p.failed);
      if (!canPickTie && !canPickCompare && !canPickOpen) {
        return json(res, 400, { error: "Pick one of the tied answers" });
      }
      q.picked = body.memberKey as string;
      q.state = "done";
      touch(chat);
      saveChat(dir, chat);
      return json(res, 200, { chat });
    }
    return PASS;
  };
}

export const kerrChatsRoutes: RouteHandler = createKerrChatsRoutes(DATA_DIR, kerrEngines);
