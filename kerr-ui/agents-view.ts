// Round seven, the logic behind the Agents overhaul: how a name reads, the crest's monogram, a line under the name that
// does not just repeat it, the team as tiers for the floor, an agent's numbers, its last day as a sparkline, and the
// dock of most-used agents. Pure, so it is tested without a window.
import type { Profile, Session } from "./client";
import type { Sample } from "./activity-history";

/** A name as it reads best (shared with the reused chat so every screen reads one agent the same way). */
export { displayName } from "@/lib/display-name";

/** One or two letters for the crest: the first letters of the first two words, else the first two letters. */
export function monogram(name: string): string {
  const words = name.trim().split(/[\s_-]+/).filter(Boolean);
  if (!words.length) return "?";
  if (words.length > 1) return (words[0]![0]! + words[1]![0]!).toUpperCase();
  const w = words[0]!;
  const second = w.slice(1).match(/[A-Z]/)?.[0];
  return (w[0]! + (second ?? w[1] ?? "")).toUpperCase();
}

/** The line under an agent's name: its role, or what it runs on, never a repeat of the name itself. */
export function roleLine(profile: Pick<Profile, "name" | "title" | "description" | "section">, does?: string | null, family?: string | null): string {
  const name = profile.name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const echoes = (text: string) => { const t = text.toLowerCase().replace(/[^a-z0-9]/g, ""); return !t || t.startsWith(name) || name.startsWith(t); };
  for (const candidate of [does ?? "", profile.title, profile.description]) {
    const text = (candidate ?? "").trim();
    if (text && !echoes(text)) return text.length > 80 ? `${text.slice(0, 78)}…` : text;
  }
  const dept = profile.section?.trim() || "General";
  return family ? `${family} · ${dept}` : dept;
}

// ---------- the floor ----------

export type FloorDept = { name: string; head: Profile | null; members: Profile[] };
export type Floor = { chief: Profile | null; departments: FloorDept[] };

export function matchesAgent(profile: Pick<Profile, "name" | "title" | "section">, needle: string): boolean {
  const q = needle.trim().toLowerCase();
  return !q || `${profile.name} ${profile.title} ${profile.section}`.toLowerCase().includes(q);
}

/** One pass over sessions instead of one filter per agent. */
export function countThreads(profiles: readonly Pick<Profile, "id">[], sessions: readonly Pick<Session, "profileId">[]): Map<string, number> {
  const counts = new Map(profiles.map((p) => [p.id, 0]));
  for (const session of sessions) {
    const count = counts.get(session.profileId);
    if (count !== undefined) counts.set(session.profileId, count + 1);
  }
  return counts;
}

export function floorOf(profiles: readonly Profile[], heads: Record<string, string | null | undefined>, chief: string | null, deptOf: (section: string) => string): Floor {
  const byDept = new Map<string, Profile[]>();
  for (const p of profiles) {
    if (p.id === chief) continue;
    const d = deptOf(p.section);
    byDept.set(d, [...(byDept.get(d) ?? []), p]);
  }
  const names = [...byDept.keys()].sort((a, b) => (a === "General" ? 1 : b === "General" ? -1 : a.localeCompare(b)));
  return {
    chief: profiles.find((p) => p.id === chief) ?? null,
    departments: names.map((name) => {
      const members = byDept.get(name)!;
      const head = members.find((m) => m.id === heads[name]) ?? null;
      return { name, head, members: members.filter((m) => m !== head).sort((a, b) => a.name.localeCompare(b.name)) };
    }),
  };
}

// ---------- numbers ----------

export type AgentNumbers = { sessions: number; working: number; finished: number; failed: number; successRate: number | null; lastActive: number | null };

export function agentNumbers(profileId: string, sessions: readonly Session[]): AgentNumbers {
  const mine = sessions.filter((s) => s.profileId === profileId);
  const failed = mine.filter((s) => s.state === "failed").length;
  const finished = mine.filter((s) => s.state === "idle").length;
  const done = failed + finished;
  return {
    sessions: mine.length,
    working: mine.filter((s) => s.state === "running").length,
    finished, failed,
    successRate: done ? finished / done : null,
    lastActive: mine.length ? Math.max(...mine.map((s) => s.updatedAt)) : null,
  };
}

/** Average seconds a turn took, from the usage ledger's turns. */
export function averageTurn(turns: readonly { seconds: number }[]): number | null {
  const real = turns.filter((t) => t.seconds > 0);
  return real.length ? real.reduce((a, t) => a + t.seconds, 0) / real.length : null;
}

/** The agent's last 24 hours in `count` buckets: how many of its sessions were working, from the minute samples. */
export function activityBins(samples: readonly Sample[], profileId: string, now = Date.now(), count = 48): number[] {
  const span = 24 * 60 * 60_000;
  const bins: number[] = Array.from({ length: count }, () => 0);
  for (const s of samples) {
    const age = now - s.t;
    if (age < 0 || age >= span) continue;
    const i = Math.min(count - 1, Math.floor(((span - age) / span) * count));
    bins[i] = Math.max(bins[i]!, s.run[profileId] ?? 0);
  }
  return bins;
}

/** Up to nine agents for the quick-switch dock, most recently used first, then by name. */
export function dockOf(profiles: readonly Profile[], sessions: readonly Session[], max = 9): Profile[] {
  const last = new Map<string, number>();
  for (const s of sessions) last.set(s.profileId, Math.max(last.get(s.profileId) ?? 0, s.updatedAt));
  return [...profiles].sort((a, b) => (last.get(b.id) ?? 0) - (last.get(a.id) ?? 0) || a.name.localeCompare(b.name)).slice(0, max);
}

/** Skills grouped for the chip cloud: by the word before the first dash ("backend-design" goes with "backend-*"). */
export function skillGroups(skills: readonly { name: string }[]): { group: string; names: string[] }[] {
  const map = new Map<string, string[]>();
  for (const s of skills) {
    const head = s.name.includes(":") ? s.name.split(":")[0]! : s.name.split("-")[0]!;
    map.set(head, [...(map.get(head) ?? []), s.name]);
  }
  const groups = [...map.entries()].map(([group, names]) => ({ group, names: names.sort() }));
  const big = groups.filter((g) => g.names.length > 1).sort((a, b) => b.names.length - a.names.length);
  const single = groups.filter((g) => g.names.length === 1).flatMap((g) => g.names).sort();
  return single.length ? [...big, { group: "Other", names: single }] : big;
}
