// "Worked for 3m" as a replay: drag the scrubber, or press play, and each step of the run comes up in order with what it
// changed. The list of steps stays underneath.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Row } from "./client";
import { stepView } from "./replay-steps";
import * as Icon from "./Icons";

type ToolRow = Extract<Row, { kind: "tool" }>;
const STEP_MS = 1100;

export function Replay({ tools }: { tools: ToolRow[] }) {
  const [at, setAt] = useState(tools.length - 1);
  const [playing, setPlaying] = useState(false);
  // A run still growing follows its newest step while you are on the last one; a step you scrubbed to stays put.
  const seen = useRef(tools.length);
  useEffect(() => {
    const before = seen.current;
    seen.current = tools.length;
    setAt((i) => (i >= before - 1 ? tools.length - 1 : i));
  }, [tools.length]);
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setAt((i) => {
      if (i >= tools.length - 1) { setPlaying(false); return i; }
      return i + 1;
    }), STEP_MS);
    return () => clearInterval(timer);
  }, [playing, tools.length]);
  const step = tools[Math.min(at, tools.length - 1)];
  const view = useMemo(() => (step ? stepView(step.tool.input) : null), [step]);
  if (!step || !view) return null;
  const start = tools[0]!.at;
  const offset = Math.max(0, Math.round((step.at - start) / 1000));

  return (
    <div className="replay">
      <div className="replay-bar">
        <button type="button" className="replay-play" aria-label={playing ? "Pause replay" : "Play replay"} title={playing ? "Pause" : "Replay from the start"}
          onClick={() => { if (playing) setPlaying(false); else { if (at >= tools.length - 1) setAt(0); setPlaying(true); } }}>
          {playing
            ? <Icon.Pause size={12} fill="currentColor" strokeWidth={0} aria-hidden />
            : <Icon.Play size={12} fill="currentColor" strokeWidth={0} aria-hidden />}
        </button>
        <input type="range" className="replay-scrub" min={0} max={tools.length - 1} value={at} aria-label="Step"
          style={{ "--at": `${tools.length > 1 ? (at / (tools.length - 1)) * 100 : 100}%` } as CSSProperties}
          onChange={(e) => { setPlaying(false); setAt(Number(e.target.value)); }} />
        <span className="replay-count">{at + 1} / {tools.length} · +{offset}s</span>
      </div>
      <div className="replay-stage" key={step.id}>
        <p className="replay-title"><i className={step.tool.done ? (step.tool.ok === false ? "state failed" : "state idle") : "state running"} aria-hidden />{step.tool.title} <span>{view.kind === "diff" && view.path ? view.path : step.tool.summary}</span></p>
        {view.kind === "diff" ? (
          <pre className="replay-diff">
            {view.lines.map((line, i) => <span key={i} className={line.kind} style={{ animationDelay: `${Math.min(i, 30) * 18}ms` }}>{line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  "}{line.text}</span>)}
            {view.more > 0 && <span className="ctx">  … {view.more} more lines</span>}
          </pre>
        ) : view.kind === "command" ? (
          <pre className="replay-cmd"><span className="prompt">$ </span>{view.text}</pre>
        ) : (
          <pre className="replay-text">{view.text.length > 1200 ? `${view.text.slice(0, 1200)}…` : view.text}</pre>
        )}
      </div>
    </div>
  );
}
