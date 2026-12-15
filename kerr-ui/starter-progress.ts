import type { Selection } from "./switch-preview";

export type StarterProgress = { teamId: string; selection: Selection; ids: string[]; completed: number };
export const STARTER_PROGRESS_KEY = "kerr.starterProgress.v1";
const SLOT_COUNTS: Record<string, number> = { "solo-dev": 3, content: 3, research: 3 };

export function parseStarterProgress(raw: string | null): StarterProgress | null {
  try {
    const p = JSON.parse(raw ?? "null") as StarterProgress | null;
    if (!p || !Object.hasOwn(SLOT_COUNTS, p.teamId) || typeof p.selection?.instanceId !== "string" || typeof p.selection.model !== "string"
      || !Array.isArray(p.ids) || p.ids.length !== SLOT_COUNTS[p.teamId] || p.ids.some(id => typeof id !== "string" || !/^[\w-]{8,128}$/.test(id))
      || new Set(p.ids).size !== p.ids.length || !Number.isInteger(p.completed) || p.completed < 0 || p.completed > p.ids.length) return null;
    return p;
  } catch { return null; }
}

export function createStarterProgress(teamId: string, selection: Selection, count: number): StarterProgress {
  return { teamId, selection, ids: Array.from({ length: count }, () => crypto.randomUUID()), completed: 0 };
}

export async function finishStarterProgress(
  start: StarterProgress,
  addMember: (id: string, slot: number) => Promise<string>,
  save: (progress: StarterProgress) => void,
): Promise<string[]> {
  for (let index = start.completed; index < start.ids.length; index++) {
    const id = start.ids[index]!;
    if (await addMember(id, index) !== id) throw new Error("Kerr could not confirm which agent was created.");
    save({ ...start, completed: index + 1 });
  }
  return start.ids;
}

let stored: StarterProgress | null = (() => {
  try { return parseStarterProgress(localStorage.getItem(STARTER_PROGRESS_KEY)); } catch { return null; }
})();
let busy = false;
let snapshot = { progress: stored, busy };
const subscribers = new Set<() => void>();
const publish = () => {
  snapshot = { progress: stored, busy };
  for (const listener of subscribers) listener();
};

export const starterSnapshot = () => snapshot;
export function watchStarter(listener: () => void) {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}
export function lockStarter(): boolean {
  if (busy) return false;
  busy = true;
  publish();
  return true;
}
export function unlockStarter() {
  busy = false;
  publish();
}
export function saveStarterProgress(progress: StarterProgress | null) {
  stored = progress;
  try { if (progress) localStorage.setItem(STARTER_PROGRESS_KEY, JSON.stringify(progress)); else localStorage.removeItem(STARTER_PROGRESS_KEY); } catch { /* session-only storage */ }
  publish();
}
