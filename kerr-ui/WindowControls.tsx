// Windows caption buttons for Kerr's title bar. The window hides the system title bar (titleBarStyle "hidden"), so on
// Windows the app draws minimize, maximize/restore and close itself, as MausBot's WindowCaptionButtons do, sized to
// Kerr's 48px bar. The bar around them drags the window; double-clicking it maximizes, as a system title bar does.
import { useEffect, useState } from "react";
import { useCaptionChrome } from "@/components/DesktopCapabilities";

export function useWindowChrome() {
  const { windowsCaption, draggable } = useCaptionChrome();
  return { caption: windowsCaption && Boolean(window.ogb?.windowControls), draggable };
}

export function WindowControls() {
  const { caption } = useWindowChrome();
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const controls = window.ogb?.windowControls;
    if (!caption || !controls) return;
    let alive = true;
    void controls.state().then((s) => { if (alive) setMaximized(s.maximized); });
    const off = controls.onMaximizedChanged(setMaximized);
    return () => { alive = false; off(); };
  }, [caption]);
  if (!caption) return null;
  const controls = window.ogb!.windowControls!;
  return (
    <div className="win-controls">
      <button type="button" aria-label="Minimize" title="Minimize" onClick={() => void controls.minimize()}>
        <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><path d="M0 5h10" stroke="currentColor" strokeWidth="1" /></svg>
      </button>
      <button type="button" aria-label={maximized ? "Restore" : "Maximize"} title={maximized ? "Restore" : "Maximize"} onClick={() => void controls.toggleMaximize()}>
        {maximized
          ? <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1"><path d="M2.5 2.5V.5h7v7h-2" /><rect x=".5" y="2.5" width="7" height="7" /></svg>
          : <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1"><rect x=".5" y=".5" width="9" height="9" /></svg>}
      </button>
      <button type="button" className="close" aria-label="Close" title="Close" onClick={() => void controls.close()}>
        <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true" stroke="currentColor" strokeWidth="1"><path d="M0 0l10 10M10 0L0 10" /></svg>
      </button>
    </div>
  );
}
