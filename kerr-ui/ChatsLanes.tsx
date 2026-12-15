import { memo, type CSSProperties } from "react";
import { Markdown as ChatMarkdown } from "./lazy-tabs";
import { MODE_LABEL, modeOf, type Chat, type Question } from "./chats-client";
import { agreementOf, lanesOf, votesFor, type Lane } from "./chats-insights";
import { signatureColor } from "./model-signature";
import { copyText } from "@/lib/copy-text";
import { toast } from "./Toasts";

const STATUS_TEXT: Record<Lane["status"], string> = { writing: "writing", waiting: "thinking", done: "done", failed: "didn't answer", out: "sat out" };

export function AgreementRing({ value, size = 58, label }: { value: number; size?: number; label: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <span className="agree-ring" style={{ "--pct": `${pct}%`, width: size, height: size } as CSSProperties} role="img" aria-label={`${pct}% ${label}`}>
      <b>{pct}%</b>
    </span>
  );
}

export function SeatDot({ name, index, size = 18 }: { name: string; index: number; size?: number }) {
  return <i className="seat-dot" aria-hidden style={{ "--c": signatureColor(name, 62, index), width: size, height: size } as CSSProperties} />;
}

export const LanesQuestion = memo(function LanesQuestion({ q, chat, nameOf, indexOf, running, onPick, onFollowUp }: {
  q: Question; chat: Chat; nameOf: (key: string) => string; indexOf: (key: string) => number;
  running: boolean; onPick: (key: string) => void; onFollowUp: (seat: string, text: string) => void;
}) {
  const mode = modeOf(q);
  const lanes = lanesOf(q, chat.members);
  const agree = agreementOf(q);
  const winner = q.picked ?? (q.outcome && "memberKey" in q.outcome ? q.outcome.memberKey : null);
  const canPick = q.state !== "running" && (q.state === "awaiting-pick" || q.outcome?.kind === "compare");
  return (
    <article className="lanes-q">
      <div className="lanes-you"><span className={`mode-chip ${mode}`}>{MODE_LABEL[mode]}</span>{q.only?.length ? <span className="only-chip">to {q.only.map((k) => nameOf(k).split(" · ")[0]).join(", ")}</span> : null}<p>{q.text}</p></div>
      <div className={`lanes-verdict tone-${agree.tone}`}>
        <AgreementRing value={agree.value} label="agreement" />
        <div>
          <span className="lanes-kicker">{q.state === "running" ? "Room verdict · forming" : "Room verdict"}</span>
          <strong>{winner ? `${nameOf(winner)} leads` : agree.text}</strong>
          <span className="quiet">{winner ? agree.text : `${lanes.filter((l) => l.status === "done").length} of ${lanes.length} seats answered`}</span>
        </div>
      </div>
      <div className="lanes-grid" style={{ "--lanes": Math.min(lanes.length, 4) } as CSSProperties}>
        {lanes.map((l) => {
          const name = nameOf(l.key);
          const i = indexOf(l.key);
          const won = winner === l.key;
          return (
            <section key={l.key} className={`lane-col status-${l.status}${won ? " won" : ""}`} style={{ "--c": signatureColor(name, 62, i) } as CSSProperties} aria-label={name}>
              <header>
                <SeatDot name={name} index={i} />
                <b title={name}>{name.split(" · ")[0]}</b>
                <small>{won ? "★ verdict" : STATUS_TEXT[l.status]}</small>
              </header>
              {name.includes(" · ") && <span className="lane-model">{name.split(" · ").slice(1).join(" · ")}</span>}
              <div className="lane-body post-text md">
                {l.text ? <ChatMarkdown text={l.text} streaming={l.status === "writing"} /> : <p className="quiet">{l.failed ? `No answer (${l.failed})` : l.status === "waiting" ? "Thinking…" : "Nothing yet."}</p>}
                {l.status === "writing" && <span className="stream-cursor" aria-hidden />}
              </div>
              <footer>
                {votesFor(q, l.key) > 0 && <span className={`lane-votes${won ? " won" : ""}`}>★ {votesFor(q, l.key)} {votesFor(q, l.key) === 1 ? "vote" : "votes"}</span>}
                {canPick && l.text && <button type="button" className={won ? "primary small" : "ghost small"} onClick={() => onPick(l.key)}>{won ? "★ Pinned" : "Pin"}</button>}
                {l.text && <button type="button" className="ghost small" onClick={() => { void copyText(l.text).then(() => toast("Copied")); }}>Copy</button>}
                <button type="button" className="ghost small" disabled={running} title={`Send your next question to ${name.split(" · ")[0]} only`} onClick={() => onFollowUp(l.key, l.text)}>Ask only this seat</button>
              </footer>
            </section>
          );
        })}
      </div>
    </article>
  );
});
