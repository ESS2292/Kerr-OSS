import { useEffect, useRef, useState } from "react";
import { Markdown as ChatMarkdown } from "./lazy-tabs";
import { askSide, memberKey, type Chat } from "./chats-client";
import { SeatDot } from "./ChatsLanes";
import { toast } from "./Toasts";

/** Ask one seat about this chat without adding to the room (Ctrl+;). */
export function ChatsSidePanel({ chat, nameOf, indexOf, onChat, onClose }: {
  chat: Chat; nameOf: (key: string) => string; indexOf: (key: string) => number; onChat: (next: Chat) => void; onClose: () => void;
}) {
  const keys = chat.members.map(memberKey);
  const [seat, setSeat] = useState(keys[0] ?? "");
  const [text, setText] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const thread = (chat.side ?? []).filter((m) => m.memberKey === seat);
  useEffect(() => { input.current?.focus(); }, [seat]);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [thread.length, pending]);
  useEffect(() => { if (!keys.includes(seat) && keys[0]) setSeat(keys[0]); }, [keys, seat]);

  const send = async () => {
    const q = text.trim();
    if (!q || pending) return;
    setPending(q);
    setText("");
    try {
      onChat(await askSide(chat.id, q, seat));
    } catch (e) {
      setText(q);
      toast(e instanceof Error ? e.message : "The side question failed", { tone: "error" });
    } finally { setPending(null); }
  };

  return (
    <aside className="chats-side" aria-label="Side chat" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <header>
        <strong>Side chat</strong>
        <span className="quiet">Stays out of the room</span>
        <button type="button" className="ghost small" onClick={onClose} aria-label="Close side chat">Close</button>
      </header>
      <div className="side-seats" role="radiogroup" aria-label="Ask which seat">
        {keys.map((k) => (
          <button key={k} type="button" role="radio" aria-checked={seat === k} className={seat === k ? "on" : ""} onClick={() => setSeat(k)} title={nameOf(k)}>
            <SeatDot name={nameOf(k)} index={indexOf(k)} size={14} />{nameOf(k).split(" · ")[0]}
          </button>
        ))}
      </div>
      <div className="side-thread">
        {!thread.length && !pending && <p className="quiet">Ask {nameOf(seat).split(" · ")[0]} anything about this chat: why it answered that way, what it would change, what it left out.</p>}
        {thread.map((m) => (
          <div key={m.id} className="side-pair">
            <p className="side-you">{m.text}</p>
            {m.reply ? <div className="side-reply post-text md"><ChatMarkdown text={m.reply} /></div> : <p className="quiet">No reply ({m.failed})</p>}
          </div>
        ))}
        {pending && <div className="side-pair"><p className="side-you">{pending}</p><p className="quiet side-wait">{nameOf(seat).split(" · ")[0]} is thinking…</p></div>}
        <div ref={end} />
      </div>
      <form className="side-compose" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <textarea ref={input} rows={2} dir="auto" value={text} placeholder={`Ask ${nameOf(seat).split(" · ")[0]} privately…`} aria-label="Side question"
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
        <button type="submit" className="primary small" disabled={!text.trim() || !!pending}>Ask</button>
      </form>
    </aside>
  );
}
