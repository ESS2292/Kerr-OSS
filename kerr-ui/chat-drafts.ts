import { useSyncExternalStore } from "react";
import type { Mode } from "./chats-client";
import { MODE_LABEL } from "./chats-client";

export type DraftEvidence = { label: string; text: string };
export type ChatDraft = {
  chatId: string | null;
  title: string;
  text: string;
  evidence: DraftEvidence[];
  mode: Mode;
  revision: string;
  updatedAt: number;
};

const KEY = "kerr.chatDrafts.v1";
const storeKey = (chatId: string | null) => chatId === null ? "new" : `room:${chatId}`;
const listeners = new Set<() => void>();
let drafts: Record<string, ChatDraft> | null = null;
let editedAt = 0;

function read(): Record<string, ChatDraft> {
  if (drafts) return drafts;
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (stored && typeof stored === "object" && !Array.isArray(stored)) {
      return drafts = Object.fromEntries(Object.entries(stored).filter(([key, draft]) =>
        draft && (draft.chatId === null || typeof draft.chatId === "string") && storeKey(draft.chatId) === key
        && typeof draft.title === "string" && typeof draft.text === "string"
        && Object.hasOwn(MODE_LABEL, draft.mode) && typeof draft.revision === "string" && Number.isFinite(draft.updatedAt)
        && Array.isArray(draft.evidence) && draft.evidence.every((e: DraftEvidence | null) => e && typeof e.label === "string" && typeof e.text === "string")
      ));
    }
  } catch { /* storage may be unavailable */ }
  return drafts = {};
}

function write(next: Record<string, ChatDraft>): void {
  drafts = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* keep drafts in memory */ }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== null && event.key !== KEY) return;
    drafts = null;
    for (const listener of listeners) listener();
  });
}

const noDraft = () => null;
const hasContent = ({ text, evidence }: ChatDraft) =>
  Boolean(text.trim() || evidence.some(e => e.text.trim() || e.label.trim()));

export function getChatDraft(chatId: string | null): ChatDraft | null {
  return read()[storeKey(chatId)] ?? null;
}

export function useChatDraft(chatId: string | null): ChatDraft | null {
  return useSyncExternalStore(subscribe, () => getChatDraft(chatId), noDraft);
}

export function updateChatDraft(
  chatId: string | null, title: string, mode: Mode, patch: Partial<Pick<ChatDraft, "text" | "evidence" | "mode">>,
): ChatDraft {
  const previous = getChatDraft(chatId);
  editedAt = Math.max(Date.now(), editedAt + 1);
  const next: ChatDraft = {
    text: "", evidence: [], mode, ...previous, ...patch, chatId, title,
    revision: crypto.randomUUID(), updatedAt: editedAt,
  };
  write({ ...read(), [storeKey(chatId)]: next });
  return next;
}

export function moveNewChatDraft(chatId: string, title: string): void {
  const previous = getChatDraft(null);
  if (!previous || getChatDraft(chatId)) return;
  const next = { ...read(), [storeKey(chatId)]: { ...previous, chatId, title } };
  delete next[storeKey(null)];
  write(next);
}

export function discardChatDraft(chatId: string | null): void {
  if (!getChatDraft(chatId)) return;
  const next = { ...read() };
  delete next[storeKey(chatId)];
  write(next);
}

export function clearSubmittedChatDraft(chatId: string | null, revision: string | undefined, sentEvidence: boolean): void {
  const draft = getChatDraft(chatId);
  if (!draft || revision !== draft.revision) return;
  if (!sentEvidence && draft.evidence.some(e => e.text.trim() || e.label.trim())) {
    updateChatDraft(chatId, draft.title, draft.mode, { text: "" });
  } else {
    discardChatDraft(chatId);
  }
}

type DraftTarget = Pick<ChatDraft, "chatId" | "title">;
let latestTarget: DraftTarget | null = null;

function latest(): DraftTarget | null {
  let newest: ChatDraft | null = null;
  for (const draft of Object.values(read())) {
    if (hasContent(draft) && (!newest || draft.updatedAt >= newest.updatedAt)) newest = draft;
  }
  if (!newest) return latestTarget = null;
  if (latestTarget?.chatId === newest.chatId && latestTarget.title === newest.title) return latestTarget;
  return latestTarget = { chatId: newest.chatId, title: newest.title };
}

export function useLatestChatDraft(): DraftTarget | null {
  return useSyncExternalStore(subscribe, latest, noDraft);
}

let sendLocks = new Set<string>();
const emptyLocks = new Set<string>();

export function useChatSending(chatId: string | null): boolean {
  return useSyncExternalStore(subscribe, () => sendLocks, () => emptyLocks).has(storeKey(chatId));
}

export function lockChatSend(chatId: string | null): (() => void) | null {
  const key = storeKey(chatId);
  if (sendLocks.has(key)) return null;
  sendLocks = new Set(sendLocks).add(key);
  for (const listener of listeners) listener();
  return () => {
    sendLocks = new Set(sendLocks);
    sendLocks.delete(key);
    for (const listener of listeners) listener();
  };
}

export const RESUME_CHAT_DRAFT_EVENT = "kerr:resume-chat-draft";
let resume: { chatId: string | null } | null = null;

export function requestResumeChatDraft(chatId: string | null): void {
  resume = { chatId };
  window.dispatchEvent(new Event(RESUME_CHAT_DRAFT_EVENT));
}

export function takeResumeChatDraft(): { chatId: string | null } | null {
  const next = resume;
  resume = null;
  return next;
}
