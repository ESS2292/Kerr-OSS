import type { Profile, Session, SessionState } from "./client";

export type DesktopTile = {
  profileId: string;
  name: string;
  section: string;
  state: SessionState;
  threadId: string | null;
  active: boolean;
};

export type DesktopTileProfile = Pick<Profile, "id" | "name" | "section">;
export type DesktopTileSession = Pick<Session, "profileId" | "threadId" | "state">;

/**
 * One tile per agent. A desktop is active only when the agent has a session with
 * a thread id; the first such session is the one the tile points at.
 */
export function desktopTiles(
  profiles: readonly DesktopTileProfile[],
  sessions: readonly DesktopTileSession[],
): DesktopTile[] {
  const sessionByProfile = new Map<string, DesktopTileSession>();
  for (const session of sessions) {
    if (!session.threadId || sessionByProfile.has(session.profileId)) continue;
    sessionByProfile.set(session.profileId, session);
  }
  return profiles.map((profile) => {
    const session = sessionByProfile.get(profile.id);
    const threadId = session?.threadId ?? null;
    return {
      profileId: profile.id,
      name: profile.name,
      section: profile.section,
      state: session?.state ?? "idle",
      threadId,
      active: threadId !== null,
    };
  });
}

/** The tile for a profile id, or null when it is not in the list. */
export function pickDesktop(tiles: readonly DesktopTile[], id: string | null | undefined): DesktopTile | null {
  if (!id) return null;
  return tiles.find((tile) => tile.profileId === id) ?? null;
}
