// Text size and density, remembered on this computer: the whole window scales (Ctrl = / Ctrl - / Ctrl 0, or Ctrl+K),
// and compact tightens spacing.
const KEY = "kerr.display";
export const DISPLAY_EVENT = "kerr:display";
export type Display = { scale: number; compact: boolean };
export const SCALES = [0.85, 0.92, 1, 1.08, 1.16, 1.25];

export function loadDisplay(): Display {
  try { const d = JSON.parse(localStorage.getItem(KEY) ?? "null") as Display | null; if (d && SCALES.includes(d.scale)) return { scale: d.scale, compact: d.compact === true }; } catch { /* default */ }
  return { scale: 1, compact: false };
}

export function applyDisplay(d: Display): void {
  const root = document.getElementById("root");
  if (root) root.style.zoom = d.scale === 1 ? "" : String(d.scale);
  document.documentElement.classList.toggle("compact", d.compact);
  try { localStorage.setItem(KEY, JSON.stringify(d)); } catch { /* this session only */ }
}

export function updateDisplay(next: Display): void {
  applyDisplay(next);
  window.dispatchEvent(new CustomEvent(DISPLAY_EVENT));
}

/** One step bigger (+1), smaller (-1), or back to default (0). */
export function stepScale(d: Display, dir: -1 | 0 | 1): Display {
  if (dir === 0) return { ...d, scale: 1 };
  const i = SCALES.indexOf(d.scale);
  return { ...d, scale: SCALES[Math.max(0, Math.min(SCALES.length - 1, (i === -1 ? 2 : i) + dir))]! };
}
