// Quick ask from anywhere in Windows: Ctrl+Alt+Space opens a small box over whatever is on screen. What you type goes
// to the main window, which routes it the way the Brain's "just ask" box does (Code, Chats or an agent) and opens it.
// The box hides when it loses focus or after sending; it is created once and reused.

import { captureElectronWindowOnce, listElectronCaptureWindows, shareDedupeKey } from "./kerr-share.mjs";

export const QUICK_ASK_ACCELERATOR = "Control+Alt+Space";
export const QUICK_ASK_SIZE = { width: 680, height: 132 };
/** Destroy the hidden QuickAsk renderer after 5 min idle so it doesn't hold ~100 MB permanently in RAM. */
export const QUICK_ASK_IDLE_MS = 5 * 60_000;

/** Where the box goes: centred on the display under the cursor, a fifth of the way down. */
export function quickAskBounds(workArea, size = QUICK_ASK_SIZE) {
  const width = Math.min(size.width, workArea.width - 32);
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + workArea.height * 0.2),
    width,
    height: size.height,
  };
}

/** Only short, plain text is passed on: the main window does the routing. */
export function cleanQuickAsk(value) {
  if (typeof value !== "string") return null;
  const text = value.replace(/\r\n?/g, "\n").trim();
  return text && text.length <= 8000 ? text : null;
}

export function installQuickAsk({ BrowserWindow, globalShortcut, screen, ipcMain, desktopCapturer = null, preload, url, mainWindow, reveal, ready, log = () => {} }) {
  let box = null;
  let idleDestroyTimer = null;
  const pendingShares = [];
  const flushShares = () => {
    if (!box || box.isDestroyed() || box.webContents.isLoading() || pendingShares.length === 0) return;
    for (const item of pendingShares.splice(0, pendingShares.length)) {
      box.webContents.send("kerr-quick:share", item);
    }
  };
  const cancelIdleDestroy = () => {
    if (idleDestroyTimer) { clearTimeout(idleDestroyTimer); idleDestroyTimer = null; }
  };
  const scheduleIdleDestroy = () => {
    cancelIdleDestroy();
    idleDestroyTimer = setTimeout(() => {
      idleDestroyTimer = null;
      if (box && !box.isDestroyed() && !box.isVisible()) {
        box.destroy();
        box = null;
      }
    }, QUICK_ASK_IDLE_MS);
    idleDestroyTimer.unref?.();
  };
  const hideBox = () => {
    if (box && !box.isDestroyed()) box.hide();
    scheduleIdleDestroy();
  };
  const make = () => {
    box = new BrowserWindow({
      ...QUICK_ASK_SIZE, show: false, frame: false, resizable: false, movable: true, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, transparent: true, backgroundColor: "#00000000", hasShadow: true,
      title: "Ask Kerr",
      webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    box.setAlwaysOnTop(true, "floating");
    box.on("blur", hideBox);
    box.on("closed", () => { cancelIdleDestroy(); box = null; });
    box.webContents.on("did-finish-load", () => {
      flushShares();
    });
    void box.loadURL(`${url()}#quick-ask`);
  };
  const open = (height = QUICK_ASK_SIZE.height) => {
    cancelIdleDestroy();
    if (!box || box.isDestroyed()) make();
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    box.setBounds(quickAskBounds(display.workArea, { width: QUICK_ASK_SIZE.width, height }));
    box.show();
    box.focus();
    box.webContents.send("kerr-quick:shown");
  };
  const openWithShare = (payload) => {
    if (!payload) return false;
    const key = shareDedupeKey(payload);
    if (key && !pendingShares.some((existing) => shareDedupeKey(existing) === key)) {
      pendingShares.push(payload);
    }
    open(320);
    flushShares();
    return true;
  };
  const toggle = () => (box && !box.isDestroyed() && box.isVisible() ? hideBox() : open());

  const isTrustedQuickOrMain = (event) => {
    const win = mainWindow();
    return Boolean((box && !box.isDestroyed() && event.sender === box.webContents) || (win && !win.isDestroyed() && event.sender === win.webContents));
  };

  ipcMain.handle("kerr-quick:ask", (event, value) => {
    if (!box || event.sender !== box.webContents) return { ok: false, accepted: false };
    const isStructured = value && typeof value === "object" && !Array.isArray(value);
    const text = cleanQuickAsk(isStructured ? value.text : value);
    if (!text && !(isStructured && Array.isArray(value.attachments) && value.attachments.length > 0)) {
      return { ok: false, accepted: false };
    }
    const win = mainWindow();
    if (!win || win.isDestroyed()) return { ok: false, accepted: false };
    hideBox();
    reveal();
    win.webContents.send("kerr-quick:ask", isStructured ? value : text);
    // Proposal 18: IPC handoff acknowledgement only — never clears a draft without server acceptance receipt.
    return { ok: true, ipcAck: true, accepted: false };
  });
  ipcMain.handle("kerr-quick:close", (event) => { if (box && event.sender === box.webContents) hideBox(); });
  ipcMain.handle("kerr-quick:list-windows", async (event) => {
    if (!isTrustedQuickOrMain(event)) return [];
    try { return await listElectronCaptureWindows(desktopCapturer); } catch { return []; }
  });
  ipcMain.handle("kerr-quick:capture-window", async (event, sourceId) => {
    if (!isTrustedQuickOrMain(event)) return null;
    try { return await captureElectronWindowOnce(desktopCapturer, sourceId); } catch { return null; }
  });
  ipcMain.handle("kerr-quick:resize", (event, height) => {
    if (!box || box.isDestroyed() || event.sender !== box.webContents) return false;
    const h = Math.max(QUICK_ASK_SIZE.height, Math.min(540, Math.round(Number(height) || QUICK_ASK_SIZE.height)));
    const b = box.getBounds();
    box.setBounds({ ...b, height: h });
    return true;
  });

  // Global shortcuts can only be registered once the app is ready.
  let registered = false;
  void Promise.resolve(ready).then(() => {
    try { registered = globalShortcut.register(QUICK_ASK_ACCELERATOR, toggle); } catch (error) { log(`quick ask shortcut: ${error?.message ?? error}`); }
    if (!registered) log(`quick ask: ${QUICK_ASK_ACCELERATOR} is taken by another app`);
  });
  return {
    open,
    openWithShare,
    get registered() { return registered; },
    dispose() { cancelIdleDestroy(); try { globalShortcut.unregister(QUICK_ASK_ACCELERATOR); } catch { /* quitting */ } if (box && !box.isDestroyed()) box.destroy(); },
  };
}
