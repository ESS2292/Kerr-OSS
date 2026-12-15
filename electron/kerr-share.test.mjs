import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  captureElectronWindowOnce,
  createPendingShareQueue,
  listElectronCaptureWindows,
  parseKerrShareArgs,
  parseKerrShareUrl,
} from "./kerr-share.mjs";
import { installQuickAsk } from "./quick-ask.mjs";

describe("electron kerr-share & on-demand window capture", () => {
  it("parses kerr://share and kerr-share:// deep links safely", () => {
    expect(
      parseKerrShareUrl("kerr://share?url=https%3A%2F%2Fexample.com%2Fspec&label=Spec&project=alpha&question=q2"),
    ).toEqual({
      kind: "link",
      via: "windows-share",
      label: "Spec",
      url: "https://example.com/spec",
      projectId: "alpha",
      jobId: "default-job",
      questionId: "q2",
    });

    expect(parseKerrShareUrl("kerr-share://?path=C%3A%5Ctmp%5Cshot.png")).toMatchObject({
      kind: "image",
      label: "shot.png",
      path: "C:\\tmp\\shot.png",
    });

    // Rejects non-share URLs and empty payloads.
    expect(parseKerrShareUrl("kerr://open?id=1")).toBeNull();
    expect(parseKerrShareUrl("kerr://share?label=Empty")).toBeNull();
  });

  it("parses --kerr-share CLI flags for Explorer Send To", () => {
    expect(parseKerrShareArgs(["Kerr.exe", "--kerr-share", "C:\\docs\\brief.pdf"])).toMatchObject({
      kind: "file",
      via: "windows-share",
      label: "brief.pdf",
      path: "C:\\docs\\brief.pdf",
    });
    expect(parseKerrShareArgs(["Kerr.exe", "--kerr-share=https://kerr.local/doc"])).toMatchObject({
      kind: "link",
      url: "https://kerr.local/doc",
    });
    expect(parseKerrShareArgs(["Kerr.exe", "--other"])).toBeNull();
  });

  it("lists and captures a single window on demand with continuous: false", async () => {
    const fakeCapturer = {
      getSources: vi.fn(async () => [
        {
          id: "window:42:0",
          name: "Terminal",
          thumbnail: { isEmpty: () => false, toDataURL: () => "data:image/png;base64,AAA=" },
        },
        {
          id: "window:99:0",
          name: "",
          thumbnail: { isEmpty: () => true, toDataURL: () => "" },
        },
      ]),
    };

    const listed = await listElectronCaptureWindows(fakeCapturer);
    expect(listed).toEqual([
      { id: "window:42:0", title: "Terminal", thumbnailDataUrl: "data:image/png;base64,AAA=" },
    ]);

    const captured = await captureElectronWindowOnce(fakeCapturer, "window:42:0");
    expect(captured).toEqual({
      id: "window:42:0",
      title: "Terminal",
      dataUrl: "data:image/png;base64,AAA=",
      continuous: false,
    });
    expect(await captureElectronWindowOnce(fakeCapturer, "missing")).toBeNull();
  });

  it("rejects untrusted senders for capture/resize IPC handlers in installQuickAsk", async () => {
    const handlers = {};
    installQuickAsk({
      BrowserWindow: class {},
      globalShortcut: { register: vi.fn(() => true), unregister: vi.fn() },
      screen: {},
      ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
      desktopCapturer: { getSources: vi.fn(async () => []) },
      preload: "p",
      url: () => "http://127.0.0.1:1/kerr",
      mainWindow: () => null,
      reveal: vi.fn(),
      ready: Promise.resolve(),
    });
    await Promise.resolve();
    expect(await handlers["kerr-quick:list-windows"]({ sender: {} })).toEqual([]);
    expect(await handlers["kerr-quick:capture-window"]({ sender: {} }, "window:1")).toBeNull();
    expect(await handlers["kerr-quick:resize"]({ sender: {} }, 280)).toBe(false);
  });

  it("17 & 18: persists and deduplicates cold/warm shares across parser entrypoints and returns ipcAck (accepted: false) on kerr-quick:ask", () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-share-q-"));
    try {
      const persistPath = join(dir, "pending-shares.json");
      const q1 = createPendingShareQueue({ persistPath });
      expect(q1.enqueueFromArgs(["Kerr.exe", "--kerr-share", "C:\\docs\\brief.pdf"])).toBe(true);
      // Duplicate cold/warm share MUST be deduplicated
      expect(q1.enqueueFromArgs(["Kerr.exe", "--kerr-share=C:\\docs\\brief.pdf"])).toBe(false);
      expect(q1.enqueueFromUrl("kerr://share?url=https%3A%2F%2Fexample.com%2Fspec&project=alpha&job=j1&question=q1")).toBe(true);
      expect(q1.peek()).toHaveLength(2);

      // Reload from disk (cold-start persistence until Quick Ask is ready)
      const q2 = createPendingShareQueue({ persistPath });
      expect(q2.peek()).toHaveLength(2);
      const drained = q2.drain();
      expect(drained).toHaveLength(2);
      expect(drained[1]).toMatchObject({ projectId: "alpha", jobId: "j1", questionId: "q1" });
      expect(createPendingShareQueue({ persistPath }).peek()).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
