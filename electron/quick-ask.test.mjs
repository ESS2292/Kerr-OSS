import { describe, expect, it, vi } from "vitest";
import { cleanQuickAsk, installQuickAsk, quickAskBounds, QUICK_ASK_ACCELERATOR } from "./quick-ask.mjs";
import { kerrTrayItems } from "./system-tray.mjs";

describe("quick ask", () => {
  it("centres the box on the display, a fifth of the way down", () => {
    expect(quickAskBounds({ x: 0, y: 0, width: 1920, height: 1040 })).toEqual({ x: 620, y: 208, width: 680, height: 132 });
    expect(quickAskBounds({ x: 1920, y: 0, width: 500, height: 800 }).width).toBe(468);
  });
  it("passes on only plain, non-empty, bounded text", () => {
    expect(cleanQuickAsk("  fix the build \r\n")).toBe("fix the build");
    expect(cleanQuickAsk("   ")).toBeNull();
    expect(cleanQuickAsk(42)).toBeNull();
    expect(cleanQuickAsk("x".repeat(8001))).toBeNull();
  });
  it("registers the shortcut once ready and forwards only its own box's text", async () => {
    const handlers = {};
    const sent = [];
    const win = { isDestroyed: () => false, webContents: { send: (...a) => sent.push(a) } };
    const register = vi.fn(() => true);
    const reveal = vi.fn();
    const quick = installQuickAsk({
      BrowserWindow: class {}, globalShortcut: { register, unregister: vi.fn() }, screen: {},
      ipcMain: { handle: (name, fn) => { handlers[name] = fn; } }, preload: "p", url: () => "http://127.0.0.1:1/kerr",
      mainWindow: () => win, reveal, ready: Promise.resolve(),
    });
    await Promise.resolve(); await Promise.resolve();
    expect(register).toHaveBeenCalledWith(QUICK_ASK_ACCELERATOR, expect.any(Function));
    expect(quick.registered).toBe(true);
    // No box open yet, so a stranger's message is refused.
    expect(await handlers["kerr-quick:ask"]({ sender: {} }, "hello")).toEqual({ ok: false });
    expect(sent).toEqual([]);
    expect(reveal).not.toHaveBeenCalled();
  });
});

describe("tray Kerr items", () => {
  it("shows ask, running, what needs you and stop all", () => {
    const open = vi.fn();
    const items = kerrTrayItems({ running: 2, needsYou: [{ threadId: "t1", title: "Fix login" }] }, { onAsk: () => {}, onOpenThread: open, onStopAll: () => {} });
    expect(items.map((i) => i.label ?? i.type)).toEqual(["Ask Kerr…\tCtrl+Alt+Space", "separator", "2 running", "Needs you: Fix login", "Stop all 2"]);
    items[3].click();
    expect(open).toHaveBeenCalledWith("t1");
  });
  it("is just Ask Kerr when nothing is going on", () => {
    expect(kerrTrayItems(null, { onAsk: () => {} }).map((i) => i.label)).toEqual(["Ask Kerr…\tCtrl+Alt+Space"]);
  });
});
