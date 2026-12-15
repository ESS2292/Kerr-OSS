import { describe, expect, it, vi } from "vitest";
import { badgeBitmap, installTaskbar, TASK_ARG, taskbarLook, taskFromArgs } from "./kerr-taskbar.mjs";

describe("taskbar", () => {
  it("reads the jump-list task from the command line", () => {
    expect(taskFromArgs(["Kerr.exe", `${TASK_ARG}new`])).toBe("new");
    expect(taskFromArgs(["Kerr.exe", `${TASK_ARG}rm -rf`])).toBeNull();
    expect(taskFromArgs(["Kerr.exe"])).toBeNull();
    expect(taskFromArgs(undefined)).toBeNull();
  });

  it("shows progress while running and amber plus a badge when something needs you", () => {
    expect(taskbarLook({ running: 0, needsYou: [] })).toEqual({ progress: -1, mode: "none", badge: false, label: "" });
    expect(taskbarLook({ running: 2, needsYou: [] }).mode).toBe("indeterminate");
    const both = taskbarLook({ running: 1, needsYou: [{}, {}] });
    expect(both).toMatchObject({ mode: "paused", badge: true, label: "2 things need you" });
  });

  it("draws a 16x16 bitmap with a transparent corner", () => {
    const b = badgeBitmap();
    expect(b.length).toBe(16 * 16 * 4);
    expect(b[3]).toBe(0);
    expect(b[(8 * 16 + 8) * 4 + 3]).toBe(255);
  });

  it("sets the jump list on Windows and skips repeated states", () => {
    const setUserTasks = vi.fn();
    const w = { isDestroyed: () => false, setProgressBar: vi.fn(), setOverlayIcon: vi.fn() };
    const bar = installTaskbar({ app: { setUserTasks }, nativeImage: { createFromBitmap: () => ({}) }, window: () => w, platform: "win32", exePath: "Kerr.exe" });
    expect(setUserTasks.mock.calls[0][0]).toHaveLength(3);
    bar.setState({ running: 1, needsYou: [{}] });
    bar.setState({ running: 1, needsYou: [{}] });
    expect(w.setProgressBar).toHaveBeenCalledTimes(1);
    expect(w.setOverlayIcon.mock.calls[0][1]).toBe("1 thing needs you");
  });
});
