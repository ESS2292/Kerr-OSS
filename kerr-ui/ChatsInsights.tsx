import type { Chat } from "./chats-client";
import { agreementOf, artifactsOf, decisionsOf, settledAnswer, sourcesOf, stancesOf, type Stance } from "./chats-insights";
import { downloadMarkdown } from "./chats-presets";
import { AgreementRing, SeatDot } from "./ChatsLanes";

const STANCE_TEXT: Record<Stance["stance"], string> = { agrees: "agrees", dissents: "dissents", picked: "your pick", abstained: "abstained", none: "answered" };

export function ChatInsights({ chat, nameOf, indexOf, onJump }: {
  chat: Chat; nameOf: (key: string) => string; indexOf: (key: string) => number; onJump: (questionId: string) => void;
}) {
  const q = chat.questions.at(-1);
  if (!q) return null;
  const agree = agreementOf(q);
  const stances = stancesOf(q, nameOf);
  const decisions = decisionsOf(chat);
  const sources = sourcesOf(chat);
  const artifacts = artifactsOf(chat);
  const download = (id: string, title: string) => {
    const found = chat.questions.find((x) => x.id === id);
    const answer = found && settledAnswer(found);
    if (answer) downloadMarkdown(title, `# ${title}\n\n${answer.text}\n`);
  };
  return (
    <aside className="chat-insights" aria-label="Room summary">
      <section className={`ci-card tone-${agree.tone}`}>
        <span className="ci-kicker">Agreement</span>
        <div className="ci-agree">
          <AgreementRing value={agree.value} size={52} label="agreement" />
          <p>{agree.text}</p>
        </div>
      </section>
      {stances.length > 0 && (
        <section className="ci-card">
          <span className="ci-kicker">Seats</span>
          <ul className="ci-list">
            {stances.map((s) => (
              <li key={s.key}><SeatDot name={nameOf(s.key)} index={indexOf(s.key)} size={14} /><span>{nameOf(s.key).split(" · ")[0]}</span><small className={`stance-${s.stance}`}>{STANCE_TEXT[s.stance]}</small></li>
            ))}
          </ul>
        </section>
      )}
      <section className="ci-card">
        <span className="ci-kicker">Decisions · {decisions.filter((d) => d.state === "decided").length}/{decisions.length}</span>
        <ul className="ci-list">
          {decisions.map((d) => (
            <li key={d.id}>
              <button type="button" className="ci-decision" onClick={() => onJump(d.id)} title={d.text}>
                <i className={`ci-check ${d.state}`} aria-hidden />
                <span>{d.text}</span>
                <small>{d.state === "decided" ? (d.by ? nameOf(d.by).split(" · ")[0] : "done") : d.state === "open" ? "needs you" : d.state}</small>
              </button>
            </li>
          ))}
        </ul>
      </section>
      {artifacts.length > 0 && (
        <section className="ci-card">
          <span className="ci-kicker">Artifacts · {artifacts.length}</span>
          <ul className="ci-list">
            {artifacts.map((a) => (
              <li key={a.id}>
                <button type="button" className="ci-decision" onClick={() => onJump(a.id)} title={a.title}>
                  <i className={`ci-art ${a.kind}`} aria-hidden />
                  <span>{a.title}</span>
                </button>
                <button type="button" className="link small ci-dl" onClick={() => download(a.id, a.title)} aria-label={`Download ${a.title} as Markdown`}>.md</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {sources.length > 0 && (
        <section className="ci-card">
          <span className="ci-kicker">Sources · {sources.length}</span>
          <ul className="ci-list">
            {sources.slice(0, 8).map((s) => (
              <li key={s.url}><a href={s.url} target="_blank" rel="noreferrer" title={s.title}>{s.title || s.domain}</a><small>{s.domain}</small></li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}
