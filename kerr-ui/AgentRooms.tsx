// Inbox and group rooms in Kerr's Agents tab, on MausBot's working inbox, rooms and room creation.
import { useEffect } from "react";
import { GroupView } from "@/components/GroupView";
import { InboxPanel } from "@/components/lazy-screens";
import { NewRoomPanel } from "@/components/SidebarNewRoomPanel";
import { ThreadRefsProvider } from "@/components/ThreadRefs";
import { closeInbox, inboxVersion, openInbox, useInboxLoader } from "@/state/inbox";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { needsYouVersion } from "@/state/team-people";
import { AgentOrb } from "./AgentOrb";
import { Skeleton } from "./EmptyState";
import * as Icon from "./Icons";

export type Room = { id: string; name: string; memberIds: string[] };

/** Keeps the inbox loaded while Kerr shows it, as MausBot's own shell does. */
export function InboxLoader() {
  const version = useStoreSelector((s) => `${inboxVersion(s.bots) ?? ""}|${needsYouVersion(s.bots, s.groups, s.notifications)}`);
  useInboxLoader(version);
  return null;
}

export function useRooms(): Room[] {
  const groups = useStoreSelector((s) => s.groups);
  return groups.filter((g) => !g.dm).map((g) => ({ id: g.id, name: g.name, memberIds: g.memberIds }));
}

/** What the store has open, so a click inside MausBot's screens (an inbox line, a new room) can move Kerr's view. */
export function useStoreOpened(): { id: string; key: string } {
  const id = useStoreSelector((s) => s.selectedId);
  // Opening a thread from the inbox may keep the same chat selected; the reveal nonce still moves.
  const nonce = useStoreSelector((s) => s.revealThread?.nonce ?? 0);
  return { id, key: `${id}|${nonce}` };
}

export function InboxStage() {
  useEffect(() => { openInbox(); return () => closeInbox(); }, []);
  return (
    <div className="agent-chat kerr-inbox">
      <ThreadRefsProvider><InboxPanel /></ThreadRefsProvider>
    </div>
  );
}

export function RoomStage({ roomId, onBack, onDelete }: { roomId: string; onBack?: () => void; onDelete?: (room: Room) => void }) {
  const dispatch = useStoreDispatch();
  const group = useStoreSelector((s) => s.groups.find((g) => g.id === roomId) ?? null);
  const selected = useStoreSelector((s) => s.selectedId === roomId && s.activeView === "chat");
  const known = Boolean(group);
  useEffect(() => { if (known && !selected) dispatch({ type: "select", id: roomId }); }, [roomId, known, selected, dispatch]);
  if (!group) return <div className="agent-chat loading"><Skeleton label="Loading the room" lines={5} /></div>;
  const roomSummary: Room = { id: group.id, name: group.name, memberIds: group.memberIds };
  return (
    <div className="agent-work room-work">
      <header className="room-workbar">
        <div className="room-workbar-left">
          {onBack && <button type="button" className="workbar-back" onClick={onBack}>‹ Team</button>}
          <strong>{group.name}</strong>
          <span className="quiet">{group.memberIds.length} {group.memberIds.length === 1 ? "agent" : "agents"}</span>
        </div>
        {onDelete && (
          <button type="button" className="room-delete-btn" onClick={() => onDelete(roomSummary)}>
            <Icon.Trash2 size={13} aria-hidden />
            <span>Delete room</span>
          </button>
        )}
      </header>
      <div className="agent-chat">
        <ThreadRefsProvider><GroupView key={group.id} group={group} /></ThreadRefsProvider>
      </div>
    </div>
  );
}

export function RoomsSection({ rooms, looks, current, onPick, onNew, onDelete }: {
  rooms: Room[]; looks: Record<string, { color: string; name: string }>; current: string | null;
  onPick: (id: string) => void; onNew: () => void; onDelete?: (room: Room) => void;
}) {
  return (
    <div className="dept rooms">
      <div className="dept-head">
        <span className="dept-name static">Rooms<span className="dept-count">{rooms.length}</span></span>
        <span className="dept-actions"><button title="New room" aria-label="New room" onClick={onNew}>+</button></span>
      </div>
      {rooms.length === 0 && <button className="room-empty quiet" onClick={onNew}>New room</button>}
      {rooms.map((room) => (
        <div
          key={room.id}
          className={`agent-row${current === room.id ? " on" : ""}`}
          onContextMenu={onDelete ? (e) => { e.preventDefault(); e.stopPropagation(); onDelete(room); } : undefined}
        >
          <button className="agent-main" onClick={() => onPick(room.id)}>
            <span className="room-orbs" aria-hidden>
              {room.memberIds.slice(0, 3).map((id) => <AgentOrb key={id} look={looks[id] ?? { color: "blue", name: "" }} size={20} />)}
            </span>
            <span className="agent-text"><strong>{room.name}</strong><small>{room.memberIds.map((id) => looks[id]?.name).filter(Boolean).join(", ")}</small></span>
          </button>
          {onDelete && (
            <span className="agent-hover">
              <button
                type="button"
                className="danger"
                title={`Delete room ${room.name}`}
                aria-label={`Delete room ${room.name}`}
                onClick={(e) => { e.stopPropagation(); onDelete(room); }}
              >
                <Icon.Trash2 size={13} aria-hidden />
              </button>
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

export function NewRoomSheet({ onClose }: { onClose: () => void }) {
  return <div className="kerr-maus-dialog"><NewRoomPanel onClose={onClose} /></div>;
}
