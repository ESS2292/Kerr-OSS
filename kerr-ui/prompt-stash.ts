// Per-thread Prompt Stash and zero-token Local Notes backed by localStorage.
// Lets users park half-written drafts while a turn is running and record local context notes
// without invoking an AI model or spending tokens.

export type StashedPrompt = {
  id: string;
  text: string;
  savedAt: number;
};

export type LocalThreadNote = {
  id: string;
  text: string;
  createdAt: number;
};

const MAX_STASH_ITEMS = 12;
const MAX_LOCAL_NOTES = 20;
const stashKey = (threadId: string) => `kerr.promptStash.v1.${threadId}`;
const notesKey = (threadId: string) => `kerr.localNotes.v1.${threadId}`;

function readList<T>(key: string): T[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    return Array.isArray(raw) ? (raw as T[]) : [];
  } catch {
    return [];
  }
}

function writeList<T>(key: string, items: T[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (items.length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(items));
  } catch {
    // Ignore quota or restricted storage errors.
  }
}

export function loadStash(threadId: string): StashedPrompt[] {
  return readList<StashedPrompt>(stashKey(threadId)).filter(
    (x) => typeof x?.id === "string" && typeof x?.text === "string" && x.text.trim().length > 0,
  );
}

export function pushStash(threadId: string, text: string, now = Date.now()): StashedPrompt[] {
  const cleaned = text.trim();
  if (!cleaned) return loadStash(threadId);
  const existing = loadStash(threadId).filter((item) => item.text !== cleaned);
  const entry: StashedPrompt = {
    id: `stash-${now}-${Math.random().toString(36).slice(2, 6)}`,
    text: cleaned,
    savedAt: now,
  };
  const next = [entry, ...existing].slice(0, MAX_STASH_ITEMS);
  writeList(stashKey(threadId), next);
  return next;
}

export function popStash(threadId: string, id: string): { popped: StashedPrompt | null; remaining: StashedPrompt[] } {
  const current = loadStash(threadId);
  const popped = current.find((item) => item.id === id) ?? null;
  const remaining = current.filter((item) => item.id !== id);
  writeList(stashKey(threadId), remaining);
  return { popped, remaining };
}

export function removeStash(threadId: string, id: string): StashedPrompt[] {
  const remaining = loadStash(threadId).filter((item) => item.id !== id);
  writeList(stashKey(threadId), remaining);
  return remaining;
}

export function loadLocalNotes(threadId: string): LocalThreadNote[] {
  return readList<LocalThreadNote>(notesKey(threadId)).filter(
    (x) => typeof x?.id === "string" && typeof x?.text === "string" && x.text.trim().length > 0,
  );
}

export function addLocalNote(threadId: string, text: string, now = Date.now()): LocalThreadNote[] {
  const cleaned = text.trim();
  if (!cleaned) return loadLocalNotes(threadId);
  const entry: LocalThreadNote = {
    id: `note-${now}-${Math.random().toString(36).slice(2, 6)}`,
    text: cleaned,
    createdAt: now,
  };
  const next = [...loadLocalNotes(threadId), entry].slice(-MAX_LOCAL_NOTES);
  writeList(notesKey(threadId), next);
  return next;
}

export function removeLocalNote(threadId: string, id: string): LocalThreadNote[] {
  const next = loadLocalNotes(threadId).filter((item) => item.id !== id);
  writeList(notesKey(threadId), next);
  return next;
}
