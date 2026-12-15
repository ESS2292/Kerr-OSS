// Persistent lightweight store for grouped Brain Missions (parallel multi-track launches & multi-agent pinned runs)
// so Unified Mission Control can render them as cohesive Mission cards alongside Coding Crews and Work Queue items.

export interface MissionTrackRecord {
  profileId: string;
  threadId: string;
  title: string;
  to: "code" | "agent";
}

export interface MissionRecord {
  id: string;
  title: string;
  createdAt: number;
  tracks: MissionTrackRecord[];
}

const KEY = "kerr.missions.v1";
const MAX_MISSIONS = 24;

let cache: MissionRecord[] | null = null;
const listeners = new Set<(list: MissionRecord[]) => void>();

function read(): MissionRecord[] {
  if (cache) return cache;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    if (Array.isArray(raw)) {
      cache = raw
        .filter((x): x is MissionRecord => Boolean(x && typeof x === "object" && typeof (x as MissionRecord).id === "string" && Array.isArray((x as MissionRecord).tracks)))
        .slice(0, MAX_MISSIONS);
      return cache;
    }
  } catch { /* storage unavailable */ }
  cache = [];
  return cache;
}

function write(next: MissionRecord[]): void {
  cache = next.slice(0, MAX_MISSIONS);
  try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* this session only */ }
  for (const fn of listeners) fn(cache);
}

export function loadMissions(): MissionRecord[] {
  return read();
}

export function recordMission(input: { title: string; tracks: MissionTrackRecord[]; now?: number }): MissionRecord {
  const now = input.now ?? Date.now();
  const mission: MissionRecord = {
    id: `m-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title: input.title.trim().slice(0, 90) || "Mission",
    createdAt: now,
    tracks: input.tracks,
  };
  write([mission, ...read()]);
  return mission;
}

export function dismissMission(id: string): void {
  write(read().filter((m) => m.id !== id));
}

export function subscribeMissions(listener: (list: MissionRecord[]) => void): () => void {
  listeners.add(listener);
  listener(read());
  return () => { listeners.delete(listener); };
}

export function resetMissionsForTests(): void {
  cache = null;
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}
