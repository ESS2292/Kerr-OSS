import type { ChainEntry } from "./chain";
import type { Session } from "./client";
import type { ContextSource } from "./operating-brief";
import { folderName } from "./ux";

export function linkedSources(
  profileId: string,
  sessions: readonly Pick<Session, "threadId" | "profileId" | "title" | "cwd" | "state" | "updatedAt">[],
  chain: readonly ChainEntry[],
  profiles: readonly { id: string; name: string }[],
): ContextSource[] {
  const visible = new Map(sessions.map(session => [session.threadId, session]));
  const names = new Map(profiles.map(profile => [profile.id, profile.name]));
  const owned = sessions.filter(session => session.profileId === profileId).sort((a, b) => b.updatedAt - a.updatedAt);
  const unique = new Set<string>();
  const items: ContextSource[] = [];
  for (const session of owned) {
    if (!session.cwd) continue;
    const path = session.cwd.replaceAll("\\", "/").replace(/\/+$/, "");
    const project = /^[a-z]:\//i.test(path) ? path.toLowerCase() : path;
    if (unique.has(project)) continue;
    unique.add(project);
    items.push({ id: `project:${session.threadId}`, kind: "project", title: folderName(path),
      detail: `Linked by the session ${session.title || "Untitled session"}.`,
      health: "ready", verifiedAt: session.updatedAt, destination: { threadId: session.threadId } });
    if (unique.size === 4) break;
  }
  for (const session of owned.filter(item => item.state === "needs-you").slice(0, 4)) {
    items.push({ id: `decision:${session.threadId}`, kind: "decision", title: session.title || "Session decision",
      detail: "This session is waiting for your decision.", health: "ready", verifiedAt: session.updatedAt,
      destination: { threadId: session.threadId } });
  }
  let unavailable = false;
  const handoffs = chain.filter(entry => entry.kind === "handoff" && (entry.from === profileId || entry.to === profileId))
    .sort((a, b) => b.at - a.at).slice(0, 6);
  for (const entry of handoffs) {
    const session = visible.get(entry.thread);
    if (!session) { unavailable = true; continue; }
    items.push({ id: `handoff:${entry.id}`, kind: "summary", title: session.title || "Handoff evidence",
      detail: `Handoff from ${names.get(entry.from) ?? "an agent"} to ${names.get(entry.to) ?? "an agent"}.`,
      health: "ready", verifiedAt: entry.at, destination: { threadId: session.threadId } });
  }
  if (unavailable) items.push({ id: "unavailable-source", kind: "summary", title: "Source unavailable",
    detail: "This handoff has no source visible in your current workspace.", health: "unavailable" });
  return items;
}
