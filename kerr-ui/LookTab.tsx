// The Work panel's Look tab and Settings -> Appearance: theme (Noir by default), display size/spacing, and interface sounds.
import { useEffect, useState } from "react";
import { DISPLAY_EVENT, loadDisplay, SCALES, stepScale, updateDisplay, type Display } from "./display";
import { chime, LOOK_EVENT, setSounds, setTheme, soundsOn, theme, THEMES } from "./look";

const SWATCH: Record<string, [string, string, string]> = {
  slate: ["#0c0e12", "#25344d", "#8cb4ff"],
  noir: ["#050505", "#c41228", "#ff5c68"],
  ice: ["#04060a", "#2f7bff", "#9fd8ff"],
  graphite: ["#0b0c0d", "#a07c3a", "#dec28a"],
  obsidian: ["#040404", "#2b2e35", "#e4e8ee"],
  alabaster: ["#f5f2eb", "#dcd5c6", "#a61c2e"],
};

export function useLook(): { theme: ReturnType<typeof theme>; sounds: boolean } {
  const [look, setLook] = useState(() => ({ theme: theme(), sounds: soundsOn() }));
  useEffect(() => {
    const on = () => setLook({ theme: theme(), sounds: soundsOn() });
    window.addEventListener(LOOK_EVENT, on);
    return () => window.removeEventListener(LOOK_EVENT, on);
  }, []);
  return look;
}

function useDisplay(): Display {
  const [d, setD] = useState(loadDisplay);
  useEffect(() => {
    const on = () => setD(loadDisplay());
    window.addEventListener(DISPLAY_EVENT, on);
    return () => window.removeEventListener(DISPLAY_EVENT, on);
  }, []);
  return d;
}

export function LookTab() {
  const look = useLook();
  const display = useDisplay();
  const pct = Math.round(display.scale * 100);
  return (
    <div className="look-tab">
      <h3>Theme</h3>
      <div className="theme-picks" role="radiogroup" aria-label="Theme">
        {THEMES.map((t) => {
          const [ground, deep, accent] = SWATCH[t.id]!;
          return (
            <button key={t.id} role="radio" aria-checked={look.theme === t.id} className={`theme-pick${look.theme === t.id ? " on" : ""}`} onClick={() => setTheme(t.id)}>
              <span className="theme-swatch" style={{ background: `radial-gradient(120% 90% at 30% 20%, ${accent}55, transparent 60%), linear-gradient(135deg, ${ground} 40%, ${deep})` }} aria-hidden>
                <i style={{ background: accent, color: accent }} />
              </span>
              <strong>{t.label}</strong>
              <small>{t.hint}</small>
            </button>
          );
        })}
      </div>
      <h3>Display</h3>
      <div className="look-display">
        <div className="segmented" role="group" aria-label="Text size">
          <button type="button" disabled={display.scale <= SCALES[0]!} onClick={() => updateDisplay(stepScale(display, -1))} aria-label="Smaller text">A−</button>
          <button type="button" className={display.scale === 1 ? "on" : ""} onClick={() => updateDisplay(stepScale(display, 0))} title="Reset text size to 100%"><span className="scale-read">{pct}%</span></button>
          <button type="button" disabled={display.scale >= SCALES[SCALES.length - 1]!} onClick={() => updateDisplay(stepScale(display, 1))} aria-label="Bigger text">A+</button>
        </div>
        <label className="auto-row">
          <input type="checkbox" checked={display.compact} onChange={(e) => updateDisplay({ ...display, compact: e.target.checked })} />
          <span><strong>Compact spacing</strong><small>Tighter lists, transcript and headers.</small></span>
        </label>
      </div>
      <h3>Sound</h3>
      <label className="auto-row">
        <input type="checkbox" checked={look.sounds} onChange={(e) => setSounds(e.target.checked)} />
        <span><strong>Interface sounds</strong><small>A soft chime when work finishes, a different one when something needs you. Off by default.</small></span>
      </label>
      {look.sounds && (
        <div className="row-actions">
          <button className="ghost small" onClick={() => chime("done")}>Play "done"</button>
          <button className="ghost small" onClick={() => chime("needs")}>Play "needs you"</button>
          <button className="ghost small" onClick={() => chime("error")}>Play "failed"</button>
        </div>
      )}
    </div>
  );
}
