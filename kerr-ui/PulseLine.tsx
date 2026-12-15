// A heart-monitor line along the bottom of the title bar: one trace per working session in its model's colour, red for
// any that needs you, a faint flat line when nothing runs. Visible from every tab. Draws only while something beats.
import { useEffect, useRef } from "react";
import type { Trace } from "./pulse";
import { beat } from "./pulse";
import { tint } from "./look";

const HEIGHT = 16;
const SPEED = 90; // px per second the trace travels
const WAVELENGTH = 150; // px per beat

export function PulseLine({ traces }: { traces: Trace[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const now = useRef(traces);
  now.current = traces;
  const signature = traces.map((t) => `${t.id}:${t.color}`).join("|");

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let width = 0;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const fit = () => {
      width = el.clientWidth;
      el.width = Math.round(width * ratio);
      el.height = Math.round(HEIGHT * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    const mid = HEIGHT - 5;
    const draw = (t: number) => {
      ctx.clearRect(0, 0, width, HEIGHT);
      const list = now.current;
      // The quiet baseline, always there.
      ctx.globalCompositeOperation = "source-over";
      ctx.strokeStyle = tint(0.07);
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, mid + 0.5); ctx.lineTo(width, mid + 0.5); ctx.stroke();
      if (!list.length) return;
      ctx.globalCompositeOperation = "lighter";
      list.forEach((trace, index) => {
        const amp = 9 - Math.min(index, 4);
        const wave = WAVELENGTH * trace.period;
        ctx.strokeStyle = trace.color;
        ctx.shadowColor = trace.color;
        ctx.shadowBlur = 6;
        ctx.lineWidth = 1.3;
        ctx.globalAlpha = 0.8;
        ctx.beginPath();
        for (let x = 0; x <= width; x += 2) {
          const pos = ((x - t * SPEED) / wave + trace.phase) % 1;
          const y = mid - beat(pos < 0 ? pos + 1 : pos) * amp;
          if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      });
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
    };
    const resize = new ResizeObserver(() => { fit(); if (calm || !now.current.length) draw(0); });
    resize.observe(el);
    fit();
    const start = performance.now();
    const tick = (stamp: number) => {
      frame = requestAnimationFrame(tick);
      if (document.hidden) return;
      draw((stamp - start) / 1000);
    };
    if (calm || !now.current.length) draw(0);
    else frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); resize.disconnect(); };
  }, [signature]);

  return <canvas ref={canvas} className={`pulse-line${traces.length ? " live" : ""}`} aria-hidden height={HEIGHT} />;
}
