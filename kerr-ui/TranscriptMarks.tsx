// Two strips on a Code session's transcript. Left: the checkpoint rail, one mark per checkpoint Kerr took; hover for its
// time, click to scroll there and see the changes made since it (rewinding stays in the Changes panel, behind its own
// confirmation). Right: the scrollbar map, ticks for your messages, edits, failures and questions waiting on you.
import { useEffect, useState, type RefObject } from "react";
import type { Item } from "./transcript-view";
import { itemIndexAt, transcriptMarks, type MarkKind } from "./liveliness";

type Placed = { top: number; height: number };

/** Where each transcript item sits, as a share of the transcript's full height. Re-measured as it grows or resizes. */
function usePlacement(scroller: RefObject<HTMLDivElement | null>, count: number): Placed[] {
  const [placed, setPlaced] = useState<Placed[]>([]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      const total = Math.max(el.scrollHeight, 1);
      const kids = Array.from(el.children).slice(0, count) as HTMLElement[];
      setPlaced(kids.map((k) => ({ top: k.offsetTop / total, height: k.offsetHeight / total })));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of Array.from(el.children).slice(0, count)) observer.observe(child);
    return () => observer.disconnect();
  }, [scroller, count]);
  return placed;
}

const scrollTo = (scroller: HTMLDivElement | null, index: number) => {
  const target = scroller?.children[index] as HTMLElement | undefined;
  target?.scrollIntoView({ block: "center", behavior: "smooth" });
};

const MARK_LABEL: Record<MarkKind, string> = { you: "Your message", edit: "Edits", fail: "A step failed", ask: "Waiting on you" };

export function TranscriptMap({ items, scroller }: { items: Item[]; scroller: RefObject<HTMLDivElement | null> }) {
  const placed = usePlacement(scroller, items.length);
  const marks = transcriptMarks(items);
  if (!placed.length || !marks.length) return null;
  return (
    <div className="transcript-map" aria-label="Moments in this session">
      {marks.map((m) => placed[m.index] && (
        <button key={`${m.kind}-${m.index}`} className={`map-tick ${m.kind}`} style={{ top: `${placed[m.index]!.top * 100}%` }} title={MARK_LABEL[m.kind]} aria-label={MARK_LABEL[m.kind]} onClick={() => scrollTo(scroller.current, m.index)} />
      ))}
    </div>
  );
}

export function CheckpointRail({ items, checkpoints, scroller, onPick, current }: {
  items: Item[]; checkpoints: { hash: string; at: number }[]; scroller: RefObject<HTMLDivElement | null>; onPick: (hash: string) => void; current: string | null;
}) {
  const placed = usePlacement(scroller, items.length);
  if (!placed.length || !checkpoints.length || !items.length) return null;
  return (
    <div className="checkpoint-rail" aria-label="Checkpoints">
      {checkpoints.map((c, i) => {
        const index = itemIndexAt(items, c.at);
        const spot = placed[index];
        if (!spot) return null;
        const when = new Date(c.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        return (
          <button key={c.hash} className={`checkpoint-mark${current === c.hash ? " on" : ""}`} style={{ top: `${spot.top * 100}%` }}
            title={`Checkpoint ${i + 1} · ${when} · see the changes since`} aria-label={`Checkpoint ${i + 1}, ${when}`}
            onClick={() => { scrollTo(scroller.current, index); onPick(c.hash); }}>
            <span>{i + 1}</span>
          </button>
        );
      })}
    </div>
  );
}
