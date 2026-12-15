// Chats storage: one JSON file per chat under kerr/chats, plus the member set new chats start with.
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatMember } from "./engines.ts";
import type { Question } from "./council.ts";

/** A side question to one seat about the chat. It never joins the room's questions or their context. */
export type SideMessage = { id: string; at: number; memberKey: string; text: string; reply?: string; failed?: string };
export type Chat = { id: string; title: string; createdAt: number; updatedAt: number; members: ChatMember[]; questions: Question[]; side?: SideMessage[] };
export type ChatSummary = { id: string; title: string; updatedAt: number; running: boolean };

const ID = /^[0-9a-f-]{36}$/;
const folder = (dir: string) => join(dir, "kerr", "chats");
const fileOf = (dir: string, id: string) => join(folder(dir), `${id}.json`);

type CachedSummary = { mtimeMs: number; size: number; id: string; title: string; updatedAt: number };
type CachedChat = { mtimeMs: number; size: number; chat: Chat };
type CachedDefaults = { mtimeMs: number; size: number; members: ChatMember[] };
const summaryCache = new Map<string, CachedSummary>();
const chatCache = new Map<string, CachedChat>();
const defaultsCache = new Map<string, CachedDefaults>();
const MAX_SUMMARY_CACHE = 512;
const MAX_CHAT_CACHE = 48;

function rememberChat(path: string, entry: CachedChat): void {
  chatCache.delete(path);
  chatCache.set(path, entry);
  while (chatCache.size > MAX_CHAT_CACHE) {
    const oldest = chatCache.keys().next().value;
    if (oldest === undefined) break;
    chatCache.delete(oldest);
  }
}

function rememberSummary(path: string, entry: CachedSummary): void {
  summaryCache.delete(path);
  summaryCache.set(path, entry);
  while (summaryCache.size > MAX_SUMMARY_CACHE) {
    const oldest = summaryCache.keys().next().value;
    if (oldest === undefined) break;
    summaryCache.delete(oldest);
  }
}

function writeJson(path: string, value: unknown) {
  mkdirSync(join(path, ".."), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, path);
}

export function newChat(members: ChatMember[], now = Date.now()): Chat {
  return { id: randomUUID(), title: "New chat", createdAt: now, updatedAt: now, members, questions: [] };
}

export function saveChat(dir: string, chat: Chat): void {
  const path = fileOf(dir, chat.id);
  writeJson(path, chat);
  try {
    const st = statSync(path);
    rememberSummary(path, { mtimeMs: st.mtimeMs, size: st.size, id: chat.id, title: chat.title, updatedAt: chat.updatedAt });
    rememberChat(path, { mtimeMs: st.mtimeMs, size: st.size, chat: structuredClone(chat) });
  } catch {
    summaryCache.delete(path);
    chatCache.delete(path);
  }
}

/** A question still marked running when no run is live (the app stopped mid-question) reads as interrupted. */
export function readChat(dir: string, id: string, live: (id: string) => boolean): Chat | null {
  if (!ID.test(id)) return null;
  const path = fileOf(dir, id);
  try {
    const st = statSync(path);
    let base: Chat;
    const hit = chatCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      rememberChat(path, hit);
      base = hit.chat;
    } else {
      base = JSON.parse(readFileSync(path, "utf8")) as Chat;
      rememberChat(path, { mtimeMs: st.mtimeMs, size: st.size, chat: base });
    }
    const chat = structuredClone(base);
    if (!live(id)) for (const q of chat.questions) if (q.state === "running") q.state = "interrupted";
    return chat;
  } catch {
    chatCache.delete(path);
    return null;
  }
}

export function deleteChat(dir: string, id: string): boolean {
  if (!ID.test(id)) return false;
  const path = fileOf(dir, id);
  summaryCache.delete(path);
  chatCache.delete(path);
  rmSync(path, { force: true });
  return true;
}

function readSummary(dir: string, id: string): { id: string; title: string; updatedAt: number } | null {
  const path = fileOf(dir, id);
  try {
    const st = statSync(path);
    const hit = summaryCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit;
    const chat = JSON.parse(readFileSync(path, "utf8")) as Chat;
    const entry: CachedSummary = { mtimeMs: st.mtimeMs, size: st.size, id: chat.id, title: chat.title, updatedAt: chat.updatedAt };
    rememberSummary(path, entry);
    return entry;
  } catch {
    summaryCache.delete(path);
    return null;
  }
}

export function listChats(dir: string, live: (id: string) => boolean): ChatSummary[] {
  let names: string[] = [];
  try { names = readdirSync(folder(dir)).filter((n) => n.endsWith(".json") && ID.test(n.slice(0, -5))); } catch { return []; }
  const summaries: ChatSummary[] = [];
  for (const n of names) {
    const s = readSummary(dir, n.slice(0, -5));
    if (s) summaries.push({ id: s.id, title: s.title, updatedAt: s.updatedAt, running: live(s.id) });
  }
  return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
}

// v2: one seat per LLM family. The earlier file (every connected engine, paid ones included) is left as it was and no
// longer read, so the room starts over on each family's most frontier model.
// chats-seats-v2.json: Chats mirrors the General department's specialist models by default; older hardcoded 8-seat
// saves in chats-seats.json are ignored so rooms start synced to General.
const defaultsFile = (dir: string) => join(dir, "kerr", "chats-seats-v2.json");
export function readDefaultMembers(dir: string): ChatMember[] | null {
  const path = defaultsFile(dir);
  try {
    const st = statSync(path);
    const hit = defaultsCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return structuredClone(hit.members);
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!Array.isArray(raw)) return null;
    const members = raw as ChatMember[];
    defaultsCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, members });
    return structuredClone(members);
  } catch {
    defaultsCache.delete(path);
    return null;
  }
}
export function saveDefaultMembers(dir: string, members: ChatMember[]): void {
  const path = defaultsFile(dir);
  writeJson(path, members);
  try {
    const st = statSync(path);
    defaultsCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, members: structuredClone(members) });
  } catch {
    defaultsCache.delete(path);
  }
}
export function resetDefaultMembers(dir: string): void {
  const path = defaultsFile(dir);
  defaultsCache.delete(path);
  try { rmSync(path, { force: true }); } catch { /* absent */ }
}
