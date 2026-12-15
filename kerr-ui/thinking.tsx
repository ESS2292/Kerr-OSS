import { useEffect, useState } from "react";

export function elapsedSeconds(start: number, end: number): number {
  return Math.max(0, Math.round((end - start) / 1000));
}

/** The quiet state shown while the agent works, and the time it took afterwards. */
export function workedFor(seconds: number, running: boolean): string {
  if (running) return "Thinking…";
  if (seconds < 1) return "Thought";
  return seconds < 60 ? `Thought for ${seconds}s` : `Thought for ${Math.floor(seconds / 60)}m${seconds % 60 ? ` ${seconds % 60}s` : ""}`;
}

export function ThinkingRow({
  running,
  seconds = 0,
  startedAt,
  detail,
  actionLabel,
  onAction,
}: {
  running: boolean;
  seconds?: number;
  startedAt?: number;
  detail?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const shown = running && startedAt ? elapsedSeconds(startedAt, now) : seconds;
  return (
    <div className={"thinking-row" + (running ? " live" : "")}
      aria-live={running ? "polite" : undefined}
    >
      {running && <i className="state running" aria-hidden />}
      <strong>{workedFor(shown, running)}</strong>
      {running && shown > 0 && <span className="thinking-time" aria-hidden>{shown}s</span>}
      {detail && <span className="quiet">{detail}</span>}
      {actionLabel && onAction && <button type="button" className="link thinking-action" onClick={onAction}>{actionLabel}</button>}
    </div>
  );
}
