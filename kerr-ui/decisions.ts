// The Brain's decision strip: what is waiting on you, oldest first, each tied to the session it came from and the agent
// that owns it. Failed sessions follow the waiting ones; an idle team collapses to one "All clear" line.
import type { Profile, Session } from "./client";

export type Decision = { threadId: string; owner: string; title: string; kind: "needs-you" | "failed"; since: number };

export function decisionQueue(sessions: readonly Session[], profiles: readonly Pick<Profile, "id" | "name">[]): Decision[] {
  const name = new Map(profiles.map((p) => [p.id, p.name]));
  return sessions
    .filter((s) => s.state === "needs-you" || s.state === "failed")
    .map((s): Decision => ({ threadId: s.threadId, owner: name.get(s.profileId) ?? "An agent", title: s.title || "Untitled session", kind: s.state as Decision["kind"], since: s.updatedAt }))
    .sort((a, b) => (a.kind === b.kind ? a.since - b.since : a.kind === "needs-you" ? -1 : 1));
}
