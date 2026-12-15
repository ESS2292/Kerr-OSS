// Press and hold to confirm: a ring fills around the button over a moment and the action runs only when it closes.
// Releasing early cancels. Keyboard: hold Space or Enter. For approvals that delete, push or publish.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

const HOLD_MS = 900;

export function HoldButton({ onConfirm, disabled, children, className = "" }: { onConfirm: () => void; disabled?: boolean; children?: ReactNode; className?: string }) {
  const [progress, setProgress] = useState(0);
  const started = useRef<number | null>(null);
  const frame = useRef(0);
  const done = useRef(false);
  const stop = () => { cancelAnimationFrame(frame.current); started.current = null; if (!done.current) setProgress(0); };
  const begin = () => {
    if (disabled || started.current !== null) return;
    done.current = false;
    started.current = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - started.current!) / HOLD_MS);
      setProgress(p);
      if (p >= 1) { done.current = true; started.current = null; onConfirm(); return; }
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  return (
    <button type="button" className={`hold-btn ${className}`} disabled={disabled} style={{ "--hold": progress } as CSSProperties}
      onPointerDown={begin} onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop}
      onKeyDown={(e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); begin(); } }}
      onKeyUp={(e) => { if (e.key === " " || e.key === "Enter") stop(); }}
      aria-label={typeof children === "string" ? `${children} (press and hold)` : undefined}>
      <span className="hold-fill" aria-hidden />
      <span className="hold-label">{progress > 0 && progress < 1 ? "Keep holding" : children}</span>
    </button>
  );
}
