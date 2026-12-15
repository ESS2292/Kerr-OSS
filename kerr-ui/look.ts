// The look of Kerr: which theme is on (Noir by default), whether interface sounds play (off by default), and the theme's
// accent colours for the canvas and WebGL drawings that cannot read CSS variables on their own.

export const THEMES = [
  { id: "slate", label: "Slate", hint: "Antigravity matte dark" },
  { id: "noir", label: "Noir", hint: "Black and crimson" },
  { id: "ice", label: "Ice", hint: "The original ice blue" },
  { id: "graphite", label: "Graphite", hint: "Grey and champagne gold" },
  { id: "obsidian", label: "Obsidian Mono", hint: "Matte black and brushed silver" },
  { id: "alabaster", label: "Alabaster", hint: "Warm archival daylight paper" },
] as const;
export type ThemeId = (typeof THEMES)[number]["id"];
export const LOOK_EVENT = "kerr:look";

const THEME_KEY = "kerr.theme";
const SOUND_KEY = "kerr.sounds";

function read(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* storage can be unavailable; the choice then lasts this run */ }
}

export function isTheme(value: unknown): value is ThemeId {
  return THEMES.some((t) => t.id === value);
}

export function theme(): ThemeId {
  const saved = read(THEME_KEY);
  return isTheme(saved) ? saved : "slate";
}

export function applyTheme(id: ThemeId = theme()): void {
  document.documentElement.dataset.theme = id;
  document.documentElement.classList.toggle("dark", id !== "alabaster");
  document.documentElement.classList.toggle("light-theme", id === "alabaster");
}

export function setTheme(id: ThemeId): void {
  write(THEME_KEY, id);
  applyTheme(id);
  window.dispatchEvent(new CustomEvent(LOOK_EVENT));
}

export function soundsOn(): boolean {
  return read(SOUND_KEY) === "on";
}

export function setSounds(on: boolean): void {
  write(SOUND_KEY, on ? "on" : "off");
  window.dispatchEvent(new CustomEvent(LOOK_EVENT));
  if (on) chime("done");
}

/** The theme's colours as numbers, for canvas and three.js drawings. Falls back to Noir when the page has no styles yet. */
export function palette(): { accent: [number, number, number]; deep: [number, number, number]; hi: [number, number, number]; css: (rgb: [number, number, number], a?: number) => string } {
  const style = getComputedStyle(document.documentElement);
  const rgb = (name: string, fallback: [number, number, number]): [number, number, number] => {
    const parts = style.getPropertyValue(name).split(",").map((v) => Number(v.trim()));
    return parts.length === 3 && parts.every((n) => Number.isFinite(n)) ? [parts[0], parts[1], parts[2]] : fallback;
  };
  return {
    accent: rgb("--accent-rgb", [255, 92, 104]),
    deep: rgb("--accent-deep-rgb", [196, 18, 40]),
    hi: rgb("--accent-hi-rgb", [255, 232, 233]),
    css: (c, a = 1) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`,
  };
}

let cachedPalette: ReturnType<typeof palette> | null = null;
if (typeof window !== "undefined") window.addEventListener(LOOK_EVENT, () => { cachedPalette = null; });

/** The theme's accent as an rgba() string, cheap enough to call every frame. */
export function tint(alpha: number, which: "accent" | "deep" | "hi" = "accent"): string {
  cachedPalette ??= palette();
  return cachedPalette.css(cachedPalette[which], alpha);
}

/** Hex number (0xRRGGBB) for three.js. */
export function hex(c: [number, number, number]): number {
  return (c[0] << 16) | (c[1] << 8) | c[2];
}

// ---------- Sound: short synthesized cues, quiet, only when the person turned them on ----------
export type Cue = "done" | "needs" | "error" | "tap";
let audio: AudioContext | null = null;

const CUES: Record<Cue, { notes: number[]; type: OscillatorType; gap: number; length: number; gain: number }> = {
  done: { notes: [880, 1318.5], type: "sine", gap: 0.09, length: 0.32, gain: 0.05 },
  needs: { notes: [659.25, 880, 659.25], type: "triangle", gap: 0.12, length: 0.22, gain: 0.045 },
  error: { notes: [392, 311.1], type: "triangle", gap: 0.14, length: 0.3, gain: 0.05 },
  tap: { notes: [1760], type: "sine", gap: 0, length: 0.05, gain: 0.02 },
};

export function chime(cue: Cue): void {
  if (!soundsOn()) return;
  try {
    audio ??= new AudioContext();
    const spec = CUES[cue];
    const start = audio.currentTime + 0.01;
    spec.notes.forEach((freq, i) => {
      const t = start + i * spec.gap;
      const osc = audio!.createOscillator();
      const amp = audio!.createGain();
      osc.type = spec.type;
      osc.frequency.value = freq;
      amp.gain.setValueAtTime(0, t);
      amp.gain.linearRampToValueAtTime(spec.gain, t + 0.012);
      amp.gain.exponentialRampToValueAtTime(0.0001, t + spec.length);
      osc.connect(amp).connect(audio!.destination);
      osc.start(t);
      osc.stop(t + spec.length + 0.02);
    });
  } catch { /* no audio device: stay silent */ }
}
