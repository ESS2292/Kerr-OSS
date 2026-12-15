// A draft waiting for a session's composer: a starter job fills it in, and the composer picks it up when it mounts.
// Also persists unsent per-session drafts in localStorage so switching tabs/sessions never wipes half-typed prompts.
const pending = new Map<string, string>();
const SAVED_KEY = "kerr.savedDrafts.v1";
export const SAVED_DRAFT_EVENT = "kerr:saved-draft";

let savedCache: Record<string, string> | null = null;
let storageBound = false;

function bindStorageSync(): void {
  if (storageBound || typeof window === "undefined") return;
  storageBound = true;
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === SAVED_KEY) savedCache = null;
  });
}

function readSavedMap(): Record<string, string> {
  bindStorageSync();
  if (savedCache) return savedCache;
  try {
    const raw = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "{}") as unknown;
    savedCache = raw && typeof raw === "object" ? (raw as Record<string, string>) : {};
  } catch {
    savedCache = {};
  }
  return savedCache;
}

function writeSavedMap(map: Record<string, string>): void {
  savedCache = map;
  try {
    const keys = Object.keys(map);
    if (keys.length > 60) {
      for (const k of keys.slice(0, keys.length - 60)) delete map[k];
    }
    localStorage.setItem(SAVED_KEY, JSON.stringify(map));
  } catch { /* storage unavailable */ }
}

/** Clears the in-memory saved-draft cache (useful for tests or external storage resets). */
export function resetSavedDraftCache(): void {
  savedCache = null;
}

export function loadSavedDraft(threadId: string): string {
  return readSavedMap()[threadId] ?? "";
}

export function saveSavedDraft(threadId: string, text: string): void {
  const map = readSavedMap();
  const trimmed = text.trim();
  const prev = map[threadId] ?? "";
  if (!trimmed) {
    if (!(threadId in map)) return;
    delete map[threadId];
  } else {
    if (prev === text) return;
    map[threadId] = text.slice(0, 20_000);
  }
  writeSavedMap(map);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(SAVED_DRAFT_EVENT, { detail: { threadId } }));
}

export function hasSavedDraft(threadId: string): boolean {
  return Boolean(readSavedMap()[threadId]?.trim());
}

export function setPendingDraft(threadId: string, text: string): void { pending.set(threadId, text); }
/** Reads without removing (safe in a state initializer that may run twice); clearPendingDraft once it is shown. */
export function peekPendingDraft(threadId: string): string | null { return pending.get(threadId) ?? null; }
export function clearPendingDraft(threadId: string): void { pending.delete(threadId); }
/** Edit & retry: puts text back into an open session's composer. */
export const EDIT_DRAFT_EVENT = "kerr:edit-draft";
export function editDraft(threadId: string, text: string): void {
  window.dispatchEvent(new CustomEvent(EDIT_DRAFT_EVENT, { detail: { threadId, text } }));
}
