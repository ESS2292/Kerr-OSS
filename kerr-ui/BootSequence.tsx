// The first launch of the day: particles scattered across the window pull together into the Brain's core, it flares,
// and Kerr fades in. About 1.6 seconds; any key or click skips it. Never with reduced motion, never twice a day.
import { useEffect, useRef, useState } from "react";
import { tint } from "./look";

const KEY = "kerr.bootDay";
const today = () => new Date().toDateString();

/** Whether today's boot sequence is still to play (and marks it played). */
export function bootDue(): boolean {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  try {
    if (localStorage.getItem(KEY) === today()) return false;
    localStorage.setItem(KEY, today());
  } catch { return false; }
  return true;
}

export function BootSequence({ onDone }: { onDone: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) { onDone(); return; }
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const w = innerWidth;
    const h = innerHeight;
    el.width = w * ratio; el.height = h * ratio; ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const cx = w / 2;
    const cy = h / 2;
    const parts = Array.from({ length: 420 }, () => {
      const a = Math.random() * Math.PI * 2;
      const r = Math.max(w, h) * (0.35 + Math.random() * 0.45);
      const end = Math.random() * 46;
      const ea = Math.random() * Math.PI * 2;
      return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r, tx: cx + Math.cos(ea) * end, ty: cy + Math.sin(ea) * end * 0.8, s: 0.6 + Math.random() * 1.6, d: Math.random() * 0.35 };
    });
    const start = performance.now();
    let frame = 0;
    let ended = false;
    const finish = () => { if (ended) return; ended = true; setLeaving(true); setTimeout(onDone, 420); };
    const ease = (t: number) => 1 - (1 - t) ** 3;
    const tick = (now: number) => {
      const t = (now - start) / 1000;
      ctx.clearRect(0, 0, w, h);
      for (const p of parts) {
        const k = ease(Math.min(1, Math.max(0, (t - p.d) / 1.05)));
        const x = p.x + (p.tx - p.x) * k;
        const y = p.y + (p.ty - p.y) * k;
        ctx.fillStyle = tint(0.25 + k * 0.7);
        ctx.beginPath(); ctx.arc(x, y, p.s * (1 - k * 0.4), 0, Math.PI * 2); ctx.fill();
      }
      const flare = Math.max(0, Math.min(1, (t - 1.05) / 0.3));
      if (flare > 0) {
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, 60 + flare * 160);
        g.addColorStop(0, tint(0.9 * (1 - flare * 0.4), "hi"));
        g.addColorStop(0.3, tint(0.45 * flare));
        g.addColorStop(1, tint(0, "deep"));
        ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      }
      if (t > 1.45) finish(); else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    const skip = () => { cancelAnimationFrame(frame); finish(); };
    addEventListener("keydown", skip, { once: true });
    addEventListener("pointerdown", skip, { once: true });
    return () => { cancelAnimationFrame(frame); removeEventListener("keydown", skip); removeEventListener("pointerdown", skip); };
  }, [onDone]);
  return (
    <div className={`boot-sequence${leaving ? " leaving" : ""}`} aria-hidden>
      <canvas ref={canvas} />
      <span className="boot-word">KERR</span>
    </div>
  );
}
