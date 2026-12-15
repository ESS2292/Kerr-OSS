// The palette's voice line: a row of bars that rest as a faint dotted line and come alive while Kerr listens. It reads
// the microphone's level when the window may (a second, read-only tap on the same mic); otherwise it animates on its own
// so listening still shows.
import { useEffect, useRef } from "react";
import { tint } from "./look";

const BARS = 48;

export function Waveform({ live }: { live: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const width = el.clientWidth || 560;
    const height = el.clientHeight || 28;
    el.width = Math.round(width * ratio);
    el.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const levels = new Float32Array(BARS);
    let analyser: AnalyserNode | null = null;
    let audio: AudioContext | null = null;
    let stream: MediaStream | null = null;
    let gone = false;
    // Only when the microphone is already allowed: the line never raises a permission prompt of its own.
    if (live && navigator.mediaDevices?.getUserMedia) {
      void navigator.permissions?.query({ name: "microphone" as PermissionName }).then((p) => (p.state === "granted" && !gone ? navigator.mediaDevices.getUserMedia({ audio: true }) : null), () => null).then((s) => {
        if (!s) return;
        if (gone) { s.getTracks().forEach((t) => t.stop()); return; }
        stream = s;
        audio = new AudioContext();
        analyser = audio.createAnalyser();
        analyser.fftSize = 256;
        audio.createMediaStreamSource(s).connect(analyser);
      }, () => undefined);
    }
    const bins = new Uint8Array(128);
    const gap = width / BARS;
    let frame = 0;
    const draw = (t: number) => {
      ctx.clearRect(0, 0, width, height);
      if (analyser) analyser.getByteFrequencyData(bins);
      for (let i = 0; i < BARS; i++) {
        const center = 1 - Math.abs(i - BARS / 2) / (BARS / 2);
        let target = 0;
        if (live) {
          // A slow idle ripple keeps listening visible in a quiet room; the voice rides over it.
          const idle = (0.12 + 0.08 * Math.sin(t / 260 + i * 0.45)) * (0.4 + center * 0.7);
          target = analyser
            ? Math.max(idle, (bins[Math.floor((i / BARS) * 48) + 2]! / 255) * (0.5 + center * 0.6))
            : (0.25 + 0.2 * Math.sin(t / 180 + i * 0.55) + 0.15 * Math.sin(t / 97 + i * 1.3)) * (0.35 + center * 0.8);
        }
        levels[i] = levels[i]! + (target - levels[i]!) * 0.25;
        const h = Math.max(2, levels[i]! * height);
        const x = i * gap + gap / 2;
        ctx.fillStyle = live ? tint(0.35 + levels[i]! * 0.65) : tint(0.14);
        ctx.beginPath();
        ctx.roundRect(x - 1.25, (height - h) / 2, 2.5, h, 1.25);
        ctx.fill();
      }
    };
    const tick = (t: number) => { frame = requestAnimationFrame(tick); draw(t); };
    if (live && !matchMedia("(prefers-reduced-motion: reduce)").matches) frame = requestAnimationFrame(tick);
    else draw(0);
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
      void audio?.close();
    };
  }, [live]);
  return <canvas ref={canvas} className={`waveform${live ? " live" : ""}`} aria-hidden />;
}
