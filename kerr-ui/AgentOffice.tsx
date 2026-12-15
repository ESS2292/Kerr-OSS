import type { Profile, Session } from "./client";
import { agentStatus, officeRooms } from "./agent-office";
import { displayName } from "@/lib/display-name";

export function AgentOffice({
  profiles,
  sessions,
  onOpen,
}: {
  profiles: Profile[];
  sessions: Session[];
  onOpen: (threadId: string) => void;
}) {
  const rooms = officeRooms(profiles, sessions);
  return (
    <div className="agent-office" aria-label="Agent Office">
      {rooms.length === 0 ? (
        <p>No agents.</p>
      ) : (
        rooms.map((room) => (
          <section key={room.id} className="office-room" aria-label={room.title}>
            <h3>{room.title}</h3>
            <div className="office-desks">
              {room.desks.map((desk) => {
                const status = agentStatus(desk.session);
                return (
                  <button
                    key={desk.profile.id}
                    type="button"
                    className={`office-desk ${status}`}
                    data-status={status}
                    disabled={!desk.session}
                    onClick={() => desk.session && onOpen(desk.session.threadId)}
                  >
                    <span className="office-desk-agent">{displayName(desk.profile.name)}</span>
                    <span className="office-desk-status">{status}</span>
                    <span className="office-desk-title">{desk.title}</span>
                  </button>
                );
              })}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
