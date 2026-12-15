// The Brain's agents: who is working and who needs you. Kept apart from the 3D scene so the window does not load
// three.js just to count sessions.
import type { Profile, Session } from "./client";

export interface BrainNode {
  profile: Profile;
  running: number;
  needsYou: boolean;
  /** Health (0 to 100) of the agent's latest session whose transcript is loaded. */
  health?: number;
}

export function brainNodes(profiles: Profile[], sessions: Session[]): BrainNode[] {
  const counts = new Map<string, { running: number; needsYou: boolean }>();
  for (const s of sessions) {
    const c = counts.get(s.profileId) ?? { running: 0, needsYou: false };
    if (s.state === "running") c.running++;
    else if (s.state === "needs-you") c.needsYou = true;
    counts.set(s.profileId, c);
  }
  return profiles.map((profile) => ({ profile, running: counts.get(profile.id)?.running ?? 0, needsYou: counts.get(profile.id)?.needsYou ?? false }));
}
