import type { Profile, Session, SessionState } from "./client";

export interface OfficeDesk {
  profile: Profile;
  session: Session | null;
  status: SessionState;
  title: string;
}

export interface OfficeRoom {
  id: string;
  section: string;
  title: string;
  desks: OfficeDesk[];
}

export function agentStatus(session: Pick<Session, "state"> | null | undefined): SessionState {
  const state = session?.state;
  if (state === "running" || state === "needs-you" || state === "failed") return state;
  return "idle";
}

export function officeRooms(profiles: readonly Profile[], sessions: readonly Session[]): OfficeRoom[] {
  const bySection = new Map<string, Profile[]>();
  for (const profile of profiles) {
    const section = profile.section.trim() || "General";
    bySection.set(section, [...(bySection.get(section) ?? []), profile]);
  }
  const sections = [...bySection.keys()].sort((a, b) =>
    a === "General" ? 1 : b === "General" ? -1 : a.localeCompare(b),
  );
  return sections.map((section) => {
    const desks = bySection.get(section)!.map((profile): OfficeDesk => {
      const session = sessions
        .filter((candidate) => candidate.profileId === profile.id)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
      return {
        profile,
        session,
        status: agentStatus(session),
        title: session?.title || profile.title || profile.name,
      };
    });
    return { id: `section:${section}`, section, title: section, desks };
  });
}
