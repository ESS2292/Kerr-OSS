import { useState, type CSSProperties } from "react";
import { memberKey, type Chat, type Question } from "./chats-client";
import { defendPrompt, planPrompt, settledAnswer, stancesOf } from "./chats-insights";
import { SeatDot } from "./ChatsLanes";
import { signatureColor } from "./model-signature";

/** Who the next question goes to: everyone, or the seats you pick. */
export function SeatTargets({ chat, targets, onChange, nameOf, indexOf }: {
  chat: Chat | null; targets: string[] | null; onChange: (next: string[] | null) => void; nameOf: (key: string) => string; indexOf: (key: string) => number;
}) {
  if (!chat || chat.members.length < 2) return null;
  const keys = chat.members.map(memberKey);
  const toggle = (k: string) => {
    const now = targets ?? [];
    const next = now.includes(k) ? now.filter((x) => x !== k) : [...now, k];
    onChange(next.length && next.length < keys.length ? next : null);
  };
  return (
    <div className="seat-targets" role="group" aria-label="Who answers the next question">
      <span className="quiet">To</span>
      <button type="button" className={!targets ? "on" : ""} aria-pressed={!targets} onClick={() => onChange(null)}>Everyone</button>
      {keys.map((k) => {
        const on = !!targets?.includes(k);
        return (
          <button key={k} type="button" className={on ? "on" : ""} aria-pressed={on} onClick={() => toggle(k)} title={`Ask only ${nameOf(k)}`}
            style={{ "--c": signatureColor(nameOf(k), 62, indexOf(k)) } as CSSProperties}>
            <SeatDot name={nameOf(k)} index={indexOf(k)} size={12} />{nameOf(k).split(" · ")[0]}
          </button>
        );
      })}
    </div>
  );
}

/** Next moves on a settled answer: make a dissenter defend, turn it into a plan, or re-run it with one seat. */
export function QuestionChips({ q, chat, nameOf, indexOf, disabled, onRun }: {
  q: Question; chat: Chat; nameOf: (key: string) => string; indexOf: (key: string) => number; disabled: boolean;
  onRun: (text: string, opts: { only?: string[]; mode?: "compare" | "workshop" }) => void;
}) {
  const [rerun, setRerun] = useState(false);
  const answer = settledAnswer(q);
  if (q.state === "running") return null;
  const dissenters = stancesOf(q, nameOf).filter((s) => s.stance === "dissents").map((s) => s.key);
  const others = answer ? chat.members.map(memberKey).filter((k) => k !== answer.key && q.posts.some((p) => p.memberKey === k && !p.failed)) : [];
  const challenger = dissenters[0] ?? others[0];
  return (
    <div className="q-chips" role="group" aria-label="Next steps">
      {answer && challenger && (
        <button type="button" className="ask-chip" disabled={disabled} onClick={() => onRun(defendPrompt(answer.text), { only: [challenger], mode: "compare" })}>
          Ask {nameOf(challenger).split(" · ")[0]} to push back
        </button>
      )}
      {answer && <button type="button" className="ask-chip" disabled={disabled} onClick={() => onRun(planPrompt(q.text, answer.text), { mode: "workshop" })}>Turn into a plan</button>}
      <button type="button" className={`ask-chip${rerun ? " on" : ""}`} aria-expanded={rerun} disabled={disabled} onClick={() => setRerun((v) => !v)}>Re-run with one seat</button>
      {rerun && chat.members.map(memberKey).map((k) => (
        <button key={k} type="button" className="ask-chip seat" disabled={disabled} onClick={() => { setRerun(false); onRun(q.text, { only: [k] }); }}>
          <SeatDot name={nameOf(k)} index={indexOf(k)} size={12} />{nameOf(k).split(" · ")[0]}
        </button>
      ))}
    </div>
  );
}

/** The room rules every seat gets before your question, like a steering file. */
export function SteeringPill({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  return (
    <span className="steering">
      <button type="button" className={`steering-pill${value ? " on" : ""}`} aria-expanded={open} onClick={() => { setDraft(value); setOpen((v) => !v); }}
        title={value ? `Room rules: ${value}` : "Set rules every seat follows"}>
        Rules{value ? " · on" : ""}
      </button>
      {open && (
        <div className="steering-pop" role="dialog" aria-label="Room rules" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } }}>
          <strong>Room rules</strong>
          <p className="quiet">Every seat gets these with each question, in every chat. Like a steering file.</p>
          <textarea rows={5} dir="auto" value={draft} autoFocus onChange={(e) => setDraft(e.target.value)}
            placeholder={"Answer for a solo founder.\nPrefer boring, proven tech.\nNo em dashes."} aria-label="Room rules" />
          <div className="row">
            <button type="button" className="primary small" onClick={() => { onChange(draft.trim()); setOpen(false); }}>Save</button>
            {value && <button type="button" className="ghost small" onClick={() => { onChange(""); setDraft(""); setOpen(false); }}>Clear</button>}
            <button type="button" className="ghost small" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
    </span>
  );
}
