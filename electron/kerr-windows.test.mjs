import { describe, expect, it, vi } from "vitest";
import { cleanRect, hudBounds, installKerrWindows, validPopout } from "./kerr-windows.mjs";

describe("kerr windows", () => {
  it("puts the HUD bottom right", () => {
    expect(hudBounds({ x: 0, y: 0, width: 1920, height: 1040 })).toEqual({ x: 1580, y: 600, width: 320, height: 420 });
  });
  it("only pops out known panels for plain thread ids", () => {
    expect(validPopout("changes", "thread_1")).toBe(true);
    expect(validPopout("evil", "thread_1")).toBe(false);
    expect(validPopout("preview", "../x y")).toBe(false);
  });
  it("cleans capture rectangles", () => {
    expect(cleanRect({ x: 1.4, y: 2, width: 100, height: 50 })).toEqual({ x: 1, y: 2, width: 100, height: 50 });
    expect(cleanRect({ x: -1, y: 0, width: 100, height: 50 })).toBeNull();
    expect(cleanRect({ x: 0, y: 0, width: 2, height: 50 })).toBeNull();
    expect(cleanRect(null)).toBeNull();
  });
  it("answers only its own windows", async () => {
    const handlers = {};
    const main = { isDestroyed: () => false, webContents: { send: vi.fn(), capturePage: vi.fn(async () => ({ toDataURL: () => "data:image/png;base64,x" })) } };
    installKerrWindows({ BrowserWindow: { fromWebContents: () => null }, screen: {}, ipcMain: { handle: (c, h) => { handlers[c] = h; } }, preload: "p", url: () => "http://127.0.0.1:1/kerr", mainWindow: () => main, reveal: vi.fn() });
    expect(await handlers["kerr-win:capture"]({ sender: {} }, { x: 0, y: 0, width: 10, height: 10 })).toBeNull();
    expect(await handlers["kerr-win:capture"]({ sender: main.webContents }, { x: 0, y: 0, width: 10, height: 10 })).toBe("data:image/png;base64,x");
    await handlers["kerr-win:open-thread"]({ sender: main.webContents }, "t1");
    expect(main.webContents.send).toHaveBeenCalledWith("kerr-tray:open", "t1");
  });
});
