import { memberKey, type Chat, type ChatMember, type Question, type Step, type WebSource } from "./chats-client";
import { turnoutRows, waitingOn } from "./chats-view";

export type ChatsView = "workspace" | "lanes" | "mission";
export const CHATS_VIEWS: { id: ChatsView; label: string }[] = [
  { id: "workspace", label: "Workspace" },
  { id: "lanes", label: "Lanes" },
  { id: "mission", label: "Mission" },
];
const VIEW_KEY = "kerr.chats.view.v1";
export function readChatsView(): ChatsView {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return v === "lanes" || v === "mission" ? v : "workspace";
  } catch { return "workspace"; }
}
export function saveChatsView(view: ChatsView): void {
  try { localStorage.setItem(VIEW_KEY, view); } catch { /* storage unavailable */ }
}

export type LaneStatus = "writing" | "waiting" | "done" | "failed" | "out";
export type Lane = { key: string; status: LaneStatus; step: Step | null; text: string; at: number | null; failed?: string };

const ANSWER_STEPS: Step[] = ["final", "polish", "synthesis", "brief", "revise", "answer"];

/** What each seat has said so far for one question: its live draft while writing, else its strongest post. */
export function lanesOf(q: Question, members: Pick<ChatMember, "instanceId" | "model">[]): Lane[] {
  const keys = [...new Set([...members.map(memberKey), ...q.posts.map((p) => p.memberKey)])];
  const busy = new Set(waitingOn(q, members as ChatMember[]));
  return keys.map((key): Lane => {
    const posts = q.posts.filter((p) => p.memberKey === key && p.step !== "vote");
    const live = q.state === "running" ? q.liveDrafts?.[key] : undefined;
    const postedNow = posts.some((p) => p.step === q.step);
    if (live && live.text.trim() && live.step === q.step && !postedNow) {
      return { key, status: "writing", step: live.step, text: live.text, at: null };
    }
    const good = posts.filter((p) => !p.failed);
    const best = ANSWER_STEPS.map((s) => good.filter((p) => p.step === s).at(-1)).find(Boolean) ?? good.at(-1);
    if (q.out.includes(key) && !best) return { key, status: "out", step: null, text: "", at: null };
    if (best) return { key, status: busy.has(key) ? "waiting" : "done", step: best.step, text: best.text, at: best.at };
    const failed = posts.at(-1);
    if (failed?.failed) return { key, status: "failed", step: failed.step, text: "", at: failed.at, failed: failed.failed };
    return { key, status: q.state === "running" ? "waiting" : "out", step: null, text: "", at: null };
  });
}

export type Agreement = { value: number; text: string; tone: "settled" | "forming" | "split" | "none" };

/** How far the room has come together on one question, as a fraction and a short line. */
export function agreementOf(q: Question): Agreement {
  const o = q.outcome;
  if (q.picked) return { value: 1, text: "You picked an answer", tone: "settled" };
  if (o?.kind === "winner") return { value: o.of ? o.votes / o.of : 1, text: `${o.votes} of ${o.of} back the winning answer`, tone: o.votes * 2 > o.of ? "settled" : "split" };
  if (o?.kind === "grounded") return { value: o.support ?? 1, text: "Supported by the evidence", tone: "settled" };
  if (o?.kind === "tie") return { value: 0.5, text: `Tie at ${o.votes} each, pick one`, tone: "split" };
  if (o?.kind === "no-quorum") return { value: o.families ? o.counted / o.families : 0, text: "Not enough votes for a verdict", tone: "split" };
  if (o?.kind === "synthesis" || o?.kind === "summary") return { value: 1, text: "Room wrote a synthesis", tone: "settled" };
  if (o?.kind === "compare") return { value: 0, text: `${o.memberKeys.length} answers side by side, pin one`, tone: "none" };
  if (o?.kind === "single") return { value: 1, text: "One answer", tone: "settled" };
  if (q.state === "running" && q.stepProgress?.total) {
    return { value: q.stepProgress.done / q.stepProgress.total, text: `${q.stepProgress.done} of ${q.stepProgress.total} seats in`, tone: "forming" };
  }
  return { value: 0, text: q.state === "running" ? "Seats are answering" : "No verdict", tone: q.state === "running" ? "forming" : "none" };
}

export type Stance = { key: string; stance: "agrees" | "dissents" | "picked" | "abstained" | "none" };

export function stancesOf(q: Question, nameOf: (key: string) => string): Stance[] {
  const lanes = [...new Set(q.posts.map((p) => p.memberKey))];
  if (q.picked) return lanes.map((key) => ({ key, stance: key === q.picked ? "picked" : "none" }));
  const rows = turnoutRows(q, nameOf);
  if (!q.votes.length) return lanes.map((key) => ({ key, stance: "none" }));
  return rows.map((r) => ({
    key: r.key,
    stance: r.status === "supported" ? "agrees" : r.status === "voted-other" ? "dissents" : r.status === "abstained" || r.status === "same-family" ? "abstained" : "none",
  }));
}

export type Decision = { id: string; text: string; state: "decided" | "open" | "running" | "stopped"; by: string | null };

export function decisionsOf(chat: Chat): Decision[] {
  return chat.questions.map((q) => {
    const o = q.outcome;
    const by = q.picked ?? (o && (o.kind === "winner" || o.kind === "single" || o.kind === "grounded" || o.kind === "synthesis" || o.kind === "summary") ? o.memberKey : null);
    const state: Decision["state"] = q.state === "running" ? "running"
      : q.state === "awaiting-pick" || o?.kind === "compare" && !q.picked ? "open"
        : by ? "decided" : "stopped";
    return { id: q.id, text: q.text, state, by };
  });
}

export function sourcesOf(chat: Chat): WebSource[] {
  const seen = new Map<string, WebSource>();
  for (const q of chat.questions) for (const s of q.sources ?? []) if (!seen.has(s.url)) seen.set(s.url, s);
  return [...seen.values()];
}

/** The settled answer of a question, if it has one: what Code, specs and exports build from. */
export function settledAnswer(q: Question): { key: string; text: string } | null {
  const o = q.outcome;
  if (o?.kind === "summary") {
    const p = q.posts.find((x) => x.step === o.step && x.memberKey === o.memberKey && !x.failed);
    return p ? { key: o.memberKey, text: p.text } : null;
  }
  if (o?.kind === "synthesis") {
    const p = q.posts.filter((x) => x.step === "synthesis" && x.memberKey === o.memberKey && !x.failed).at(-1);
    return p ? { key: o.memberKey, text: p.text } : null;
  }
  const key = q.picked ?? (o && (o.kind === "winner" || o.kind === "single" || o.kind === "grounded") ? o.memberKey : null);
  if (!key) return null;
  const lane = lanesOf(q, []).find((l) => l.key === key);
  const evidence = q.posts.find((p) => p.step === "answer" && p.memberKey === key && !p.failed)?.grounding?.conclusion;
  const text = evidence || lane?.text || "";
  return text ? { key, text } : null;
}

export type MissionState = "running" | "needs-you" | "done" | "stopped" | "empty";
export type MissionCard = { id: string; title: string; state: MissionState; pct: number; step: Step | null; answered: number; seats: number; updatedAt: number; question: string | null };

export function missionCard(chat: Chat): MissionCard {
  const q = chat.questions.at(-1);
  const seats = chat.members.length;
  const base = { id: chat.id, title: chat.title, updatedAt: chat.updatedAt, seats };
  if (!q) return { ...base, state: "empty", pct: 0, step: null, answered: 0, question: null };
  const answered = new Set(q.posts.filter((p) => !p.failed).map((p) => p.memberKey)).size;
  const open = q.state === "awaiting-pick" || q.outcome?.kind === "compare" && !q.picked;
  const state: MissionState = q.state === "running" ? "running" : open ? "needs-you" : q.state === "done" ? "done" : "stopped";
  const pct = state === "running"
    ? Math.max(0.06, q.stepProgress?.total ? q.stepProgress.done / q.stepProgress.total : seats ? answered / seats : 0)
    : state === "done" || state === "needs-you" ? 1 : answered && seats ? answered / seats : 0;
  return { ...base, state, pct, step: q.step, answered, question: q.text };
}

const MISSION_ORDER: Record<MissionState, number> = { "needs-you": 0, running: 1, done: 2, stopped: 3, empty: 4 };
export function sortMission(cards: MissionCard[]): MissionCard[] {
  return [...cards].sort((a, b) => MISSION_ORDER[a.state] - MISSION_ORDER[b.state] || b.updatedAt - a.updatedAt);
}

export function specPrompt(question: string, answer: string): string {
  const body = answer.length > 6000 ? `${answer.slice(0, 6000)}\n…` : answer;
  return [
    "Turn this decision into a build spec.",
    `Question: ${question}`,
    `Decision:\n${body}`,
    "Write three sections: 1. Requirements as user stories with acceptance criteria. 2. Design: components, data and key choices. 3. Tasks: a numbered list a coding agent can do in order, each with how to check it is done.",
  ].join("\n\n");
}

export function quoteDraft(quote: string, draft: string): string {
  const q = quote.trim().split(/\n+/).map((line) => `> ${line}`).join("\n");
  return draft.trim() ? `${q}\n\n${draft}` : `${q}\n\n`;
}

/** Ballots for one seat; older chats kept only the winner's total, so that stands in when no ballot names its pick. */
export function votesFor(q: Question, key: string): number {
  if (q.votes.some((v) => v.for)) return q.votes.filter((v) => !v.failed && v.for === key).length;
  return q.outcome?.kind === "winner" && q.outcome.memberKey === key ? q.outcome.votes : 0;
}

/** Leading @names pick the seats a question goes to: "@claude @gemini why?" asks only those two. */
export function parseMentions(text: string, seats: { key: string; names: string[] }[]): { text: string; only: string[] | null } {
  const only: string[] = [];
  let rest = text.trimStart();
  for (;;) {
    const m = /^@([\w.-]+)[,\s]*/.exec(rest);
    if (!m) break;
    const word = m[1]!.toLowerCase();
    const hit = seats.find((s) => s.names.some((n) => n.toLowerCase().replace(/\s+/g, "") === word || n.toLowerCase().split(/[\s·]+/)[0] === word));
    if (!hit) break;
    if (!only.includes(hit.key)) only.push(hit.key);
    rest = rest.slice(m[0].length);
  }
  return only.length ? { text: rest.trim(), only } : { text, only: null };
}

export type ChatArtifact = { id: string; title: string; kind: "spec" | "plan" | "brief" | "answer" };
const SPEC_HEAD = "Turn this decision into a build spec.";
const PLAN_HEAD = "Turn this into a step-by-step plan.";
export function planPrompt(question: string, answer: string): string {
  const body = answer.length > 6000 ? `${answer.slice(0, 6000)}\n…` : answer;
  return `${PLAN_HEAD}\n\nQuestion: ${question}\n\nAnswer:\n${body}\n\nWrite numbered steps with an owner, a rough time and how to tell each step is done.`;
}
export function defendPrompt(answer: string): string {
  const body = answer.length > 4000 ? `${answer.slice(0, 4000)}\n…` : answer;
  return `The room settled on this answer:\n\n${body}\n\nYou disagreed. Make the strongest case for your position against it, and say what evidence would change your mind.`;
}

/** What a chat has produced that is worth keeping: specs, plans, briefs and settled answers. */
export function artifactsOf(chat: Chat): ChatArtifact[] {
  const found = chat.questions.flatMap((q): ChatArtifact[] => {
    if (!settledAnswer(q)) return [];
    if (q.text.startsWith(SPEC_HEAD)) return [{ id: q.id, title: "Build spec", kind: "spec" }];
    if (q.text.startsWith(PLAN_HEAD)) return [{ id: q.id, title: "Step-by-step plan", kind: "plan" }];
    if (q.outcome?.kind === "summary") return [{ id: q.id, title: q.outcome.title, kind: "brief" }];
    return [{ id: q.id, title: q.text.length > 48 ? `${q.text.slice(0, 48)}…` : q.text, kind: "answer" }];
  });
  return found.map((a, i) => {
    const repeats = found.filter((b) => b.title === a.title).length;
    if (repeats < 2) return a;
    const nth = found.slice(0, i + 1).filter((b) => b.title === a.title).length;
    return { ...a, title: `${a.title} ${nth}` };
  });
}

const SEEN_KEY = "kerr.chats.seen.v1";
const PIN_KEY = "kerr.chats.pinned.v1";
const readJson = <T>(key: string, fallback: T): T => {
  try { const v = JSON.parse(localStorage.getItem(key) ?? "null") as T | null; return v ?? fallback; } catch { return fallback; }
};
const writeJson = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ } };
export const readSeen = (): Record<string, number> => readJson(SEEN_KEY, {});
export function markSeen(id: string, at: number): Record<string, number> {
  const next = { ...readSeen(), [id]: at };
  writeJson(SEEN_KEY, next);
  return next;
}
export const readPinned = (): string[] => readJson(PIN_KEY, []);
export function togglePinned(id: string): string[] {
  const now = readPinned();
  const next = now.includes(id) ? now.filter((x) => x !== id) : [id, ...now];
  writeJson(PIN_KEY, next);
  return next;
}
/** A chat is unread when it changed after you last looked; one you have never opened counts as read. */
export const isUnread = (c: { id: string; updatedAt: number }, seen: Record<string, number>) => seen[c.id] !== undefined && c.updatedAt > seen[c.id]!;

const STEER_KEY = "kerr.chats.steering.v1";
export const readSteering = (): string => readJson(STEER_KEY, "");
export const saveSteering = (text: string) => writeJson(STEER_KEY, text);
