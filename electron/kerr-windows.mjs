// Kerr's extra windows: the mini HUD (a small always-on-top ring of running agents with Allow and Deny, for when the main
// window is out of the way), pop-out panels (a session's Changes, Preview, Plan or Terminal in its own window for a
// second monitor), and a capture of part of the main window (the preview's before/after shots). Every window loads
// Kerr's own page from this computer's server with the same locked-down preferences as the quick ask box.

export const HUD_SIZE = { width: 320, height: 420 };
export const POPOUT_TABS = ["changes", "preview", "plan", "terminal", "usage", "files"];
const THREAD = /^[\w.:-]{1,200}$/;

/** Bottom-right of the work area, inset a little. */
export function hudBounds(workArea, size = HUD_SIZE) {
  return { x: Math.round(workArea.x + workArea.width - size.width - 20), y: Math.round(workArea.y + workArea.height - size.height - 20), width: size.width, height: size.height };
}

export function validPopout(tab, threadId) {
  return POPOUT_TABS.includes(tab) && typeof threadId === "string" && THREAD.test(threadId);
}

/** A capture rectangle inside the window, whole pixels, at least 8 by 8. */
export function cleanRect(rect) {
  if (!rect || typeof rect !== "object") return null;
  const n = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : NaN);
  const r = { x: n(rect.x), y: n(rect.y), width: n(rect.width), height: n(rect.height) };
  if (Object.values(r).some(Number.isNaN) || r.x < 0 || r.y < 0 || r.width < 8 || r.height < 8 || r.width > 8000 || r.height > 8000) return null;
  return r;
}

export function installKerrWindows({ BrowserWindow, screen, ipcMain, preload, url, mainWindow, reveal, log = () => {} }) {
  let hud = null;
  const popouts = new Set();
  const prefs = { preload, contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false };
  const ours = (event) => {
    const main = mainWindow();
    return (main && !main.isDestroyed() && event.sender === main.webContents) || (hud && !hud.isDestroyed() && event.sender === hud.webContents)
      || [...popouts].some((w) => !w.isDestroyed() && event.sender === w.webContents);
  };
  const toggleHud = () => {
    if (hud && !hud.isDestroyed()) { hud.close(); return false; }
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    hud = new BrowserWindow({
      ...hudBounds(display.workArea), show: false, frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, alwaysOnTop: true, transparent: true, backgroundColor: "#00000000", hasShadow: true, title: "Kerr HUD", webPreferences: prefs,
    });
    hud.setAlwaysOnTop(true, "floating");
    hud.on("closed", () => { hud = null; });
    hud.once("ready-to-show", () => hud?.showInactive());
    void hud.loadURL(`${url()}#hud`);
    return true;
  };
  const popout = (tab, threadId) => {
    const main = mainWindow();
    const win = new BrowserWindow({
      width: 960, height: 720, minWidth: 420, minHeight: 320, show: false, backgroundColor: "#050505", title: "Kerr", autoHideMenuBar: true,
      ...(main && !main.isDestroyed() ? { icon: undefined } : {}), webPreferences: prefs,
    });
    popouts.add(win);
    win.on("closed", () => popouts.delete(win));
    win.once("ready-to-show", () => win.show());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    void win.loadURL(`${url()}#panel=${encodeURIComponent(tab)}&thread=${encodeURIComponent(threadId)}`);
  };

  ipcMain.handle("kerr-win:hud", (event) => (ours(event) ? toggleHud() : false));
  ipcMain.handle("kerr-win:close", (event) => { const w = BrowserWindow.fromWebContents(event.sender); if (w && w !== mainWindow() && ours(event)) w.close(); });
  ipcMain.handle("kerr-win:popout", (event, tab, threadId) => {
    if (!ours(event) || !validPopout(tab, threadId)) return { ok: false };
    popout(tab, threadId);
    return { ok: true };
  });
  ipcMain.handle("kerr-win:open-thread", (event, threadId) => {
    if (!ours(event) || typeof threadId !== "string" || !THREAD.test(threadId)) return;
    const main = mainWindow();
    if (!main || main.isDestroyed()) return;
    reveal();
    main.webContents.send("kerr-tray:open", threadId);
  });
  ipcMain.handle("kerr-win:capture", async (event, rect) => {
    const main = mainWindow();
    if (!main || main.isDestroyed() || event.sender !== main.webContents) return null;
    const r = cleanRect(rect);
    if (!r) return null;
    try { return (await main.webContents.capturePage(r)).toDataURL(); } catch (error) { log(`capture: ${error?.message ?? error}`); return null; }
  });
  return { toggleHud, dispose() { if (hud && !hud.isDestroyed()) hud.destroy(); for (const w of popouts) if (!w.isDestroyed()) w.destroy(); } };
}
