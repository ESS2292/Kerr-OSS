// Chats API: chats, their members (models) and the council's progress.
import type { Billing } from "./org-client";
export type ChatMember = { instanceId: string; model: string; label: string; engine: string; direct: boolean; seatId?: string; seatName?: string };
export type ChatPayer = "local" | "plan" | "metered" | "unknown";
export type MemberState = ChatMember & { usable: boolean; reason?: string; outUntil?: number; models: { id: string; label: string; payer?: ChatPayer }[] };
export type Mode =
  | "consensus" | "evidence" | "debate" | "research"
  | "compare" | "brainstorm" | "boardroom" | "premortem" | "workshop" | "forecast";
export type Step =
  | "answer" | "discuss1" | "discuss2" | "final" | "vote" | "review" | "frame" | "opening" | "rebuttal" | "synthesis"
  | "remix" | "rank" | "lens" | "brief" | "risks" | "draft" | "critique" | "polish" | "estimate" | "revise" | "search";
export type Rating = "supported" | "partly" | "unsupported";
export type Grounding = { conclusion: string; claims: { text: string; refs: string[] }[]; invalidRefs: string[]; status: "sufficient" | "insufficient" | "contradictory" | "unstated" };
export type Side = "A" | "B";
export type Post = {
  id: string; at: number; memberKey: string; step: Step; text: string; status?: "agree" | "revise"; failed?: string;
  grounding?: Grounding; ratings?: Record<string, Rating>; contradictions?: string; side?: Side;
};
/** Votes counted by model family: `counted` of `families` asked, `quorum` needed; `sameFamily` voters were not counted. */
export type Turnout = { families: number; counted: number; quorum: number; sameFamily: string[] };
export type Outcome =
  | ({ kind: "winner"; memberKey: string; votes: number; of: number } & Partial<Turnout>)
  | ({ kind: "tie"; memberKeys: string[]; votes: number; basis?: "evidence" } & Partial<Turnout>)
  | ({ kind: "no-quorum"; memberKeys: string[]; votes: number } & Turnout)
  | { kind: "single"; memberKey: string }
  | { kind: "none" }
  | { kind: "grounded"; memberKey: string; support: number | null; reviews: number }
  | { kind: "unresolved"; reason: "insufficient" | "contradictory" | "unsupported" }
  | { kind: "synthesis"; memberKey: string; independent: boolean }
  | { kind: "incomplete"; reason: string }
  | { kind: "compare"; memberKeys: string[] }
  | { kind: "summary"; memberKey: string; title: string; step: Step };
export type BoardroomInfo = { roles: Record<string, string> };
export type ForecastEstimate = { memberKey: string; value: number; initial?: number };
export type ForecastInfo = { unit: "%" | "number"; median: number; min: number; max: number; estimates: ForecastEstimate[] };
export type StepProgress = { step: Step; done: number; total: number; graceUntil?: number };
export type LiveDraft = { step: Step; text: string };
export type WebSource = { id: string; title: string; url: string; domain: string; snippet: string };
export type EvidenceItem = { id: string; label?: string; text: string };
export type EvidenceReport = { references: string[]; unresolved: string[]; unsupported: string[]; reported: { insufficient: number; contradictory: number; of: number } };
export type Debate = {
  positions: Record<Side, string>; framed: boolean; sides: Record<Side, string[]>; judge: string | null;
  synthesis?: { forA: string; forB: string; agree: string; unresolved: string; verdict?: string };
};
export type Question = {
  id: string; text: string; at: number; state: "running" | "done" | "stopped" | "interrupted" | "awaiting-pick"; step: Step;
  posts: Post[]; votes: { voter: string; label: string | null; why: string; for?: string; failed?: true }[]; out: string[]; outcome?: Outcome; picked?: string;
  shortened?: boolean; mode?: Mode; evidence?: EvidenceItem[]; report?: EvidenceReport; debate?: Debate;
  boardroom?: BoardroomInfo; forecast?: ForecastInfo; sources?: WebSource[];
  liveDrafts?: Record<string, LiveDraft>; stepProgress?: StepProgress; memoryCount?: number; only?: string[]; steering?: string;
};
export const modeOf = (q: Pick<Question, "mode">): Mode => q.mode ?? "consensus";
export const MODE_LABEL: Record<Mode, string> = {
  consensus: "Consensus", evidence: "Evidence", debate: "Debate", research: "Web Research",
  compare: "Quick Compare", brainstorm: "Brainstorm", boardroom: "Boardroom",
  premortem: "Premortem", workshop: "Workshop", forecast: "Forecast",
};
export type SideMessage = { id: string; at: number; memberKey: string; text: string; reply?: string; failed?: string };
export type Chat = { id: string; title: string; createdAt: number; updatedAt: number; members: ChatMember[]; questions: Question[]; side?: SideMessage[] };
export type ChatSummary = { id: string; title: string; updatedAt: number; running: boolean };

export const memberKey = (m: Pick<ChatMember, "instanceId" | "model">) => `${m.instanceId}::${m.model}`;

async function api<T>(path: string, init?: RequestInit, timeoutMs = 20_000): Promise<T> {
  const ctrl = new AbortController();
  const outer = init?.signal;
  const onOuter = () => ctrl.abort(outer?.reason);
  if (outer) {
    if (outer.aborted) ctrl.abort(outer.reason);
    else outer.addEventListener("abort", onOuter, { once: true });
  }
  const timer = timeoutMs > 0 ? setTimeout(() => ctrl.abort(), timeoutMs) : undefined;
  try {
    const response = await fetch(path, { ...init, signal: ctrl.signal, headers: { "content-type": "application/json", ...init?.headers } });
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
    return body as T;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (outer) outer.removeEventListener("abort", onOuter);
  }
}

export const listChats = () => api<{ chats: ChatSummary[] }>("/api/kerr/chats").then((r) => r.chats);
export type FamilyOption = ChatMember & { paid: boolean };
export type FamilyChoice = { id: string; label: string; options: FamilyOption[]; connect?: "zai" };
const ROOM_CACHE_MS = 30_000;
type RoomSnapshot = { billing?: Billing; members: MemberState[]; families: FamilyChoice[]; room: ChatMember[]; generalRoom: ChatMember[] };
let roomCache: { at: number; data: RoomSnapshot } | null = null;
let roomInflight: Promise<RoomSnapshot> | null = null;

export function invalidateRoomCache(): void {
  roomCache = null;
  roomInflight = null;
}

/** Everything the room picker needs: each engine's state, each seat's models (highest first), and a new chat's seats.
 * Cached for 30 s with in-flight deduplication so reopening Chats renders immediately. */
export const loadRoom = (opts?: { force?: boolean }): Promise<RoomSnapshot> => {
  if (!opts?.force && roomCache && Date.now() - roomCache.at < ROOM_CACHE_MS) {
    return Promise.resolve(roomCache.data);
  }
  if (!opts?.force && roomInflight) return roomInflight;
  const run = api<RoomSnapshot>("/api/kerr/chats/members")
    .then((r) => {
      const data: RoomSnapshot = { billing: r.billing, members: r.members, families: r.families ?? [], room: r.room ?? [], generalRoom: r.generalRoom ?? [] };
      if (roomInflight === run) roomCache = { at: Date.now(), data };
      return data;
    })
    .finally(() => {
      if (roomInflight === run) roomInflight = null;
    });
  roomInflight = run;
  return run;
};
/** Z.ai's GLM Coding Plan, added as Emilio's own OpenAI-compatible server on the plan's coding endpoint. */
export const ZAI = {
  url: "https://api.z.ai/api/coding/paas/v4",
  models: ["glm-5.3", "glm-5.3-flash"],
  subscribe: "https://z.ai/subscribe",
  keys: "https://z.ai/manage-apikey/apikey-list",
};
export const connectZai = (key: string) => api<{ instanceId: string }>("/api/instances/openai-compat", {
  method: "POST", body: JSON.stringify({ displayName: "Z.ai (GLM Coding Plan)", url: ZAI.url, key: key.trim(), models: ZAI.models }),
}).then((res) => { invalidateRoomCache(); return res; });
export const loadMembers = () => loadRoom().then((r) => r.members);
export type RoomRehearsal = { mode: Mode; billing: Billing; key: string; blocked: string[]; seats: { family: string; member: ChatMember; payer: ChatPayer; reason: string | null }[] };
export const loadRoomRehearsal = (signal?: AbortSignal) => api<RoomRehearsal>("/api/kerr/chats/rehearsal", { signal });
export const startRehearsedChat = (text: string, key?: string) =>
  api<{ chat: Chat }>("/api/kerr/chats/rehearsal", { method: "POST", body: JSON.stringify({ text, key }) }).then(r => r.chat);
const MAX_WARM_CHATS = 12;
const warmChats = new Map<string, Chat>();
const inflightChats = new Map<string, Promise<Chat>>();
function rememberWarmChat(chat: Chat): Chat {
  warmChats.delete(chat.id);
  warmChats.set(chat.id, chat);
  while (warmChats.size > MAX_WARM_CHATS) {
    const oldest = warmChats.keys().next().value;
    if (oldest === undefined) break;
    warmChats.delete(oldest);
  }
  return chat;
}
export const peekWarmChat = (id: string): Chat | null => warmChats.get(id) ?? null;
export const prefetchChat = (id: string): void => {
  if (warmChats.has(id) || inflightChats.has(id)) return;
  void loadChat(id).catch(() => undefined);
};

export const createChat = (members?: ChatMember[]) => api<{ chat: Chat }>("/api/kerr/chats", { method: "POST", body: JSON.stringify(members ? { members } : {}) }).then((r) => rememberWarmChat(r.chat));
export const loadChat = (id: string): Promise<Chat> => {
  const running = inflightChats.get(id);
  if (running) return running;
  const req = api<{ chat: Chat }>(`/api/kerr/chats/${id}`)
    .then((r) => rememberWarmChat(r.chat))
    .finally(() => { if (inflightChats.get(id) === req) inflightChats.delete(id); });
  inflightChats.set(id, req);
  return req;
};
/** Long-poll: resolves once the chat has changed since `updatedAt` (or the server's wait runs out). */
export const waitForChat = (id: string, updatedAt: number, signal?: AbortSignal) =>
  api<{ chat: Chat }>(`/api/kerr/chats/${id}?wait=${updatedAt}`, { signal }, 0).then((r) => rememberWarmChat(r.chat));
export const patchChat = (id: string, patch: { title?: string; members?: ChatMember[]; syncGeneral?: boolean }) =>
  api<{ chat: Chat }>(`/api/kerr/chats/${id}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => rememberWarmChat(r.chat));
export const deleteChat = (id: string) => {
  warmChats.delete(id);
  return api(`/api/kerr/chats/${id}`, { method: "DELETE" });
};
export type AskOptions = { mode: Mode; evidence?: { label?: string; text: string }[]; only?: string[]; steering?: string };
export const ask = (id: string, text: string, options?: AskOptions) =>
  api<{ questionId: string; chat?: Chat }>(`/api/kerr/chats/${id}/ask`, { method: "POST", body: JSON.stringify({ text, ...options }) })
    .then((r) => { if (r.chat) rememberWarmChat(r.chat); return r; });
/** Loads the room's local models while the person types; best effort. */
export const warmRoom = (id: string) => api(`/api/kerr/chats/${id}/warm`, { method: "POST", body: "{}" }).catch(() => undefined);
/** A side question to one seat; it waits for the reply (up to the member timeout) and never joins the room. */
export const askSide = (id: string, text: string, key: string) =>
  api<{ chat: Chat }>(`/api/kerr/chats/${id}/side`, { method: "POST", body: JSON.stringify({ text, memberKey: key }) }, 130_000).then((r) => rememberWarmChat(r.chat));
export const stop = (id: string) => api(`/api/kerr/chats/${id}/stop`, { method: "POST", body: "{}" });
export const pick = (id: string, questionId: string, key: string) =>
  api<{ chat: Chat }>(`/api/kerr/chats/${id}/pick`, { method: "POST", body: JSON.stringify({ questionId, memberKey: key }) }).then((r) => rememberWarmChat(r.chat));

// ---------- Opening a chat from elsewhere (the Brain's "just ask") ----------
export const OPEN_CHAT_EVENT = "kerr:open-chat";
let pendingOpen: string | null = null;
/** Asks the Chats tab to show a chat: now if it is mounted, else as soon as it mounts. */
export function requestOpenChat(id: string): void { pendingOpen = id; window.dispatchEvent(new CustomEvent(OPEN_CHAT_EVENT, { detail: id })); }
export function takeOpenChat(): string | null { const id = pendingOpen; pendingOpen = null; return id; }
