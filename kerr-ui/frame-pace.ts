/** Frame budget for a canvas loop: full rate while the window has focus, a trickle when it does not. */
export function framePacer(focusedFps: number, blurredFps = 4) {
  let focused = typeof document !== "undefined" ? document.hasFocus() : true;
  const onFocus = () => { focused = true; };
  const onBlur = () => { focused = false; };
  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);
  let last = 0;
  return {
    /** True when this frame should draw; call once per animation frame. */
    due(now: number): boolean {
      const gap = 1000 / (focused ? focusedFps : blurredFps);
      if (last && now - last < gap - 1) return false;
      last = now;
      return true;
    },
    reset() { last = 0; },
    dispose() { window.removeEventListener("focus", onFocus); window.removeEventListener("blur", onBlur); },
  };
}
