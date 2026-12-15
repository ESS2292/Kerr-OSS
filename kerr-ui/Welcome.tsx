// The first time Kerr opens: a short intro. The mark draws itself, KERR settles in, three lines say what Kerr is, and it
// opens onto the Brain with the agents lighting up one by one. Shown once; Esc, a click or Enter skips it.
import { useEffect, useState } from "react";
import { WELCOME_KEY as KEY } from "./welcome-state";
export { welcomeDue } from "./welcome-state";

const LINES = ["Every AI you already pay for, in one place.", "Agents that keep working while you are away.", "You approve what matters."];

export function Welcome({ onDone, onPractice }: { onDone: () => void; onPractice?: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const finish = () => {
    if (leaving) return;
    try { localStorage.setItem(KEY, "1"); } catch { /* shown again next time */ }
    setLeaving(true);
    // The Brain's agents light up one by one as the intro lifts.
    document.documentElement.classList.add("intro-lights");
    window.setTimeout(() => document.documentElement.classList.remove("intro-lights"), 4000);
    window.setTimeout(onDone, 700);
  };
  useEffect(() => {
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const t = window.setTimeout(finish, calm ? 2500 : 7000);
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLButtonElement && (e.key === "Enter" || e.key === " ")) return;
      if (e.key === "Escape" || e.key === "Enter" || e.key === " ") finish();
    };
    window.addEventListener("keydown", key);
    return () => { window.clearTimeout(t); window.removeEventListener("keydown", key); };
  }); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={`welcome${leaving ? " leaving" : ""}`} role="dialog" aria-label="Welcome to Kerr" onClick={finish}>
      <svg className="welcome-mark" viewBox="0 0 200 200" aria-hidden>
        <defs>
          <linearGradient id="wm-disk" x1="0" x2="1">
            <stop offset="0" style={{ stopColor: "var(--ice-deep)", stopOpacity: 0 }} />
            <stop offset="0.5" style={{ stopColor: "var(--accent-hi)" }} />
            <stop offset="1" style={{ stopColor: "var(--ice-deep)", stopOpacity: 0 }} />
          </linearGradient>
        </defs>
        <circle cx="100" cy="100" r="44" className="wm-core" />
        <circle cx="100" cy="100" r="46" className="wm-photon" pathLength="100" />
        <ellipse cx="100" cy="100" rx="86" ry="22" className="wm-disk" transform="rotate(-18 100 100)" pathLength="100" stroke="url(#wm-disk)" />
      </svg>
      <h1 className="welcome-word">KERR</h1>
      <ul className="welcome-lines">{LINES.map((l, i) => <li key={l} style={{ animationDelay: `${2.1 + i * 0.75}s` }}>{l}</li>)}</ul>
      <button className="primary welcome-go" onClick={(e) => { e.stopPropagation(); finish(); }}>Enter</button>
      {onPractice && <button type="button" className="ghost" onClick={event => { event.stopPropagation(); onPractice(); }}>Try practice workspace</button>}
    </div>
  );
}
