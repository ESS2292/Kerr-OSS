import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ask, loadChat, MODE_LABEL, modeOf, type Chat, type ChatSummary } from "./chats-client";
import { artifactsOf, missionCard, settledAnswer, sortMission, sourcesOf, specPrompt, type MissionCard } from "./chats-insights";
import { chatTime } from "./chats-view";
import { FROM_CHATS_EVENT } from "./ops";
import { signatureColor } from "./model-signature";
import { toast } from "./Toasts";

const STEP_TEXT: Record<string, string> = {
  answer: "Answering", discuss1: "Discussing", discuss2: "Discussing", final: "Final answers", vote: "Voting", review: "Checking citations",
  frame: "Framing", opening: "Openings", rebuttal: "Rebuttals", synthesis: "Synthesis", remix: "Remixing", rank: "Ranking",
  lens: "Lenses", brief: "Brief", risks: "Failure modes", draft: "Drafting", critique: "Critiques", polish: "Polishing",
  estimate: "Estimates", revise: "Revising", search: "Web search",
};
const STATE_TEXT: Record<MissionCard["state"], string> = { running: "running", "needs-you": "needs you", done: "done", stopped: "stopped", empty: "empty" };
const MAX = 12;

export function ChatsMission({ list, onOpen, onDispatch, onChanged }: { list: ChatSummary[]; onOpen: (id: string) => void; onDispatch: () => void; onChanged: () => void }) {
  const [chats, setChats] = useState<Record<string, Chat>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [layout, setLayoutState] = useState<"board" | "list">(() => { try { return localStorage.getItem("kerr.chats.mission.v1") === "list" ? "list" : "board"; } catch { return "board"; } });
  const setLayout = (next: "board" | "list") => { setLayoutState(next); try { localStorage.setItem("kerr.chats.mission.v1", next); } catch { /* storage unavailable */ } };
  const alive = useRef(true);
  const changedRef = useRef(onChanged);
  useEffect(() => { changedRef.current = onChanged; }, [onChanged]);
  const ids = useMemo(() => list.slice(0, MAX).map((c) => `${c.id}:${c.updatedAt}:${c.running ? 1 : 0}`).join(","), [list]);
  useEffect(() => {
    alive.current = true;
    const shown = ids ? ids.split(",").map((part) => { const [id, , run] = part.split(":"); return { id: id!, running: run === "1" }; }) : [];
    const load = () => Promise.all(shown.map((c) => loadChat(c.id).catch(() => null)))
      .then((all) => {
        if (!alive.current) return;
        const loaded = all.filter((c): c is Chat => !!c);
        setChats(Object.fromEntries(loaded.map((c) => [c.id, c])));
        const listed = new Set(shown.filter((c) => c.running).map((c) => c.id));
        const stale = loaded.some((c) => listed.has(c.id) !== (c.questions.at(-1)?.state === "running"));
        if (stale) changedRef.current();
      });
    void load();
    const t = window.setInterval(() => { if (!document.hidden) void load(); }, shown.some((c) => c.running) ? 2500 : 30_000);
    return () => { alive.current = false; window.clearInterval(t); };
  }, [ids]);
  const cards = sortMission(Object.values(chats).map(missionCard));
  const counts = { running: cards.filter((c) => c.state === "running").length, needs: cards.filter((c) => c.state === "needs-you").length };

  const spec = async (chat: Chat) => {
    const q = chat.questions.at(-1);
    const answer = q && settledAnswer(q);
    if (!q || !answer) return;
    setBusy(chat.id);
    try {
      await ask(chat.id, specPrompt(q.text, answer.text), { mode: "workshop" });
      toast("The room is writing the spec");
      onChanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not start the spec", { tone: "error" });
    } finally { setBusy(null); }
  };
  const toCode = (chat: Chat) => {
    const q = chat.questions.at(-1);
    const answer = q && settledAnswer(q);
    if (!q || !answer) return;
    window.dispatchEvent(new CustomEvent(FROM_CHATS_EVENT, { detail: { question: q.text, answer: answer.text, queue: false } }));
  };

  return (
    <div className="cmission">
      <div className="cmission-head">
        <span className="pill-stat">{counts.running} running</span>
        {counts.needs > 0 && <span className="pill-stat warn">{counts.needs} {counts.needs === 1 ? "needs" : "need"} you</span>}
        <div className="chats-views cmission-layout" role="group" aria-label="Layout">
          <button type="button" className={layout === "board" ? "on" : ""} aria-pressed={layout === "board"} onClick={() => setLayout("board")}>Board</button>
          <button type="button" className={layout === "list" ? "on" : ""} aria-pressed={layout === "list"} onClick={() => setLayout("list")}>List</button>
        </div>
        <button type="button" className="primary small cmission-dispatch" onClick={onDispatch}>New chat</button>
      </div>
      {!cards.length && <p className="quiet cmission-empty">{list.length ? "Loading your chats…" : "No chats yet. Start one and it shows up here while the room works."}</p>}
      <div className={`cmission-grid layout-${layout}`}>
        {cards.map((card) => {
          const chat = chats[card.id]!;
          const q = chat.questions.at(-1);
          const answer = q ? settledAnswer(q) : null;
          return (
            <article key={card.id} className={`cmission-card state-${card.state}`}>
              <button type="button" className="cmission-open" onClick={() => onOpen(card.id)} aria-label={`Open ${card.title}`}>
                <header>
                  <span className="cm-seats" aria-hidden>
                    {chat.members.slice(0, 4).map((m, i) => <i key={`${m.instanceId}${m.model}`} className="seat-dot" style={{ "--c": signatureColor(m.seatName ?? m.label, 62, i), width: 16, height: 16 } as CSSProperties} />)}
                  </span>
                  <b>{card.title}</b>
                  <small>{STATE_TEXT[card.state]} · {chatTime(card.updatedAt)}</small>
                </header>
                <span className="cmission-bar"><i style={{ width: `${Math.round(card.pct * 100)}%` }} /></span>
                <ul className="cmission-steps">
                  {q && <li><i className="ok" />{MODE_LABEL[modeOf(q)]} · {card.seats} seats</li>}
                  {q && card.state === "running" && <li><i className="live" />{STEP_TEXT[q.step] ?? q.step} · {card.answered}/{card.seats} in</li>}
                  {card.state === "needs-you" && <li><i className="warn" />Pick an answer to finish</li>}
                  {card.state === "done" && answer && <li><i className="ok" />Verdict ready</li>}
                </ul>
                {answer && <p className="cmission-excerpt">{answer.text.replace(/[#*_`>]/g, "").slice(0, 180)}</p>}
                {(artifactsOf(chat).length > 0 || sourcesOf(chat).length > 0) && (
                  <span className="cmission-arts">
                    {artifactsOf(chat).slice(-3).map((a) => <span key={a.id} className={`cmission-art ${a.kind}`}><i aria-hidden />{a.title}</span>)}
                    {sourcesOf(chat).length > 0 && <span className="cmission-art sources"><i aria-hidden />Sources ({sourcesOf(chat).length})</span>}
                  </span>
                )}
              </button>
              {card.state === "done" && answer && (
                <div className="cmission-actions">
                  <button type="button" className="ghost small" disabled={busy === card.id} onClick={() => void spec(chat)}>Write a spec</button>
                  <button type="button" className="ghost small" onClick={() => toCode(chat)}>Build in Code</button>
                </div>
              )}
            </article>
          );
        })}
      </div>
      <ol className="cmission-flow" aria-label="From chat to code">
        <li><b>1</b><span><strong>Decide</strong> The room answers and agrees</span></li>
        <li><b>2</b><span><strong>Spec</strong> Requirements, design and tasks</span></li>
        <li><b>3</b><span><strong>Build</strong> Hand the tasks to Code</span></li>
      </ol>
    </div>
  );
}
