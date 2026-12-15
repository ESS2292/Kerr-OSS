import nativeText from "./native-text.cjs";

/**
 * The Kerr part of the tray menu, from what the window reports: Ask Kerr, what is running, what needs you (each opens
 * its session), and Stop all. Pure, so it is tested without Electron.
 */
export function kerrTrayItems(state, { onAsk, onOpenThread, onStopAll } = {}) {
  const items = [];
  if (onAsk) items.push({ label: "Ask Kerr…\tCtrl+Alt+Space", click: onAsk });
  const needs = Array.isArray(state?.needsYou) ? state.needsYou.slice(0, 6) : [];
  const running = Number(state?.running) || 0;
  if (needs.length || running) items.push({ type: "separator" });
  if (running) items.push({ label: `${running} running`, enabled: false });
  for (const s of needs) {
    const title = String(s.title ?? "A session").slice(0, 48);
    items.push({ label: `Needs you: ${title}`, click: () => onOpenThread?.(String(s.threadId)) });
  }
  if (running > 0 && onStopAll) items.push({ label: running === 1 ? "Stop the running session" : `Stop all ${running}`, click: onStopAll });
  return items;
}

// Retain the Windows notification-area identity across app restarts.
export function createSystemTray({ Tray, Menu, nativeImage, iconPath, getWindow, onQuit, t = nativeText.englishText.t, kerr = null }) {
  const tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 20, height: 20 }),
    "889af657-21b5-4ec9-b5d0-cb798cbdfd30");
  let hidden = false, lent = false;
  let kerrState = null;
  const show = () => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return false;
    hidden = false;
    win.setSkipTaskbar(false);
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return true;
  };
  const label = () => lent || tray.setContextMenu(Menu.buildFromTemplate([
    { label: t("native.tray.open"), click: show },
    ...(kerr ? kerrTrayItems(kerrState, kerr) : []),
    { type: "separator" },
    { label: t("native.tray.quit"), click: onQuit },
  ]));
  const tip = () => {
    const n = Number(kerrState?.running) || 0, need = kerrState?.needsYou?.length ?? 0;
    tray.setToolTip(["Kerr", n ? `${n} running` : "", need ? `${need} need you` : ""].filter(Boolean).join(" · "));
  };
  tray.setToolTip("Kerr");
  label();
  tray.on("click", show);
  tray.on("double-click", show);
  return {
    show,
    hide(win) { hidden = true; win.setSkipTaskbar(true); win.hide(); },
    isHidden() { return hidden; },
    windowShown(win) { hidden = false; win.setSkipTaskbar(false); },
    relabel() { if (!tray.isDestroyed()) label(); },
    /** What the window reports: { running, needsYou: [{ threadId, title }] }. Rebuilds the menu only when it changed. */
    setKerrState(next) {
      if (tray.isDestroyed() || JSON.stringify(next) === JSON.stringify(kerrState)) return;
      kerrState = next;
      label();
      if (!lent) tip();
    },
    /**
     * Linux gives StatusNotifierItem to the first tray only; a second one falls back to GtkStatusIcon, which GNOME and
     * KDE on Wayland never show. So the lending indicator borrows this icon while it has something to say, and its
     * destroy() hands the icon back with Open and Quit. Clicks stay this tray's: they open the window.
     */
    borrow() {
      lent = true;
      let returned = false;
      return {
        setToolTip: value => tray.setToolTip(value),
        setTitle: value => tray.setTitle?.(value),
        setContextMenu: menu => tray.setContextMenu(menu),
        popUpContextMenu: () => tray.popUpContextMenu?.(),
        on() {},
        isDestroyed: () => returned || tray.isDestroyed(),
        destroy() {
          if (returned) return;
          returned = true; lent = false;
          if (tray.isDestroyed()) return;
          tray.setToolTip("Kerr");
          label();
        },
      };
    },
    /** A Tray class for the lending indicator: constructing one borrows this icon instead of making a second. */
    get Borrowed() { const owner = this; return class { constructor() { return owner.borrow(); } }; },
    destroy() { if (!tray.isDestroyed()) tray.destroy(); },
  };
}
