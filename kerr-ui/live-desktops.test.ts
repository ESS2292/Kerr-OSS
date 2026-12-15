// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile, Session } from "./client";
import { LiveDesktopsPanel, type LiveDesktopControlService, type LiveDesktopControlSnapshot } from "./LiveDesktopsPanel";
import { desktopTiles, pickDesktop } from "./live-desktops";

const p = (id: string, name: string, extra: Partial<Profile> = {}): Profile => ({
  id, name, engine: "e", model: "m", approvalMode: "ask", chief: false, section: "", title: "", description: "",
  look: { color: "blue" }, mainThread: `${id}-main`, preview: "", ...extra,
});

const s = (profileId: string, threadId: string, state: Session["state"] = "idle", extra: Partial<Session> = {}): Session => ({
  threadId, profileId, title: "", state, unread: false, updatedAt: 0, cwd: null, model: null,
  contextTokens: null, contextWindow: null, ...extra,
});

describe("desktopTiles", () => {
  it("is empty without profiles", () => {
    expect(desktopTiles([], [])).toEqual([]);
    expect(desktopTiles([], [s("a", "t-a", "running")])).toEqual([]);
  });

  it("maps sessions onto their profiles and marks only threaded sessions active", () => {
    const tiles = desktopTiles(
      [p("a", "Ada", { section: "Research" }), p("b", "Babbage", { section: "Ops" }), p("c", "Curie")],
      [s("a", "t-a", "running"), s("b", "", "idle"), s("ghost", "t-ghost", "running")],
    );
    expect(tiles).toEqual([
      { profileId: "a", name: "Ada", section: "Research", state: "running", threadId: "t-a", active: true },
      { profileId: "b", name: "Babbage", section: "Ops", state: "idle", threadId: null, active: false },
      { profileId: "c", name: "Curie", section: "", state: "idle", threadId: null, active: false },
    ]);
  });
});

describe("pickDesktop", () => {
  it("selects a tile by profile id", () => {
    const tiles = desktopTiles([p("a", "Ada"), p("b", "Babbage")], [s("a", "t-a")]);
    expect(pickDesktop(tiles, "b")).toBe(tiles[1]);
    expect(pickDesktop(tiles, "a")?.active).toBe(true);
    expect(pickDesktop(tiles, "missing")).toBeNull();
    expect(pickDesktop(tiles, null)).toBeNull();
  });
});

describe("LiveDesktopsPanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const openButton = (name: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="Open ${name}'s live desktop"]`);

  it("renders an empty panel without a renderer", async () => {
    const renderDesktop = vi.fn(() => null);
    await act(async () => root.render(createElement(LiveDesktopsPanel, { profiles: [], sessions: [], renderDesktop })));
    expect(container.textContent).toContain("No live desktops yet.");
    expect(container.querySelector("[data-desktop]")).toBeNull();
    expect(renderDesktop).not.toHaveBeenCalled();
  });

  it("keeps one visible desktop renderer and closes it", async () => {
    const renderDesktop = vi.fn((profileId: string) =>
      createElement("div", { "data-desktop": profileId }, `desktop:${profileId}`));
    await act(async () => root.render(createElement(LiveDesktopsPanel, {
      profiles: [p("a", "Ada"), p("b", "Babbage")],
      sessions: [s("a", "t-a", "running"), s("b", "t-b", "running")],
      renderDesktop,
    })));

    expect(container.querySelector("[data-desktop]")).toBeNull();
    expect(renderDesktop).not.toHaveBeenCalled();

    await act(async () => openButton("Ada")!.click());
    expect(renderDesktop).toHaveBeenLastCalledWith("a");
    expect(container.querySelectorAll("[data-desktop]")).toHaveLength(1);
    expect(container.querySelector("[data-desktop]")!.getAttribute("data-desktop")).toBe("a");
    expect(openButton("Ada")!.getAttribute("aria-pressed")).toBe("true");

    await act(async () => openButton("Babbage")!.click());
    expect(renderDesktop).toHaveBeenLastCalledWith("b");
    expect(container.querySelectorAll("[data-desktop]")).toHaveLength(1);
    expect(container.querySelector("[data-desktop]")!.getAttribute("data-desktop")).toBe("b");
    expect(openButton("Ada")!.getAttribute("aria-pressed")).toBe("false");

    const close = container.querySelector<HTMLButtonElement>('button[aria-label="Close Babbage\'s live desktop"]')!;
    await act(async () => close.click());
    expect(container.querySelectorAll("[data-desktop]")).toHaveLength(0);
  });

  it("S2: pauses via the host control service, shows Pausing until ack, survives close/reopen, handles unreachable host, and responds to Ctrl+Alt+Esc", async () => {
    let resolvePause!: (value: { held: boolean; ownerPaused: boolean; pauseReason: string }) => void;
    let hostPaused = false;
    let failPause = false;
    const service: LiveDesktopControlService = {
      getStatus: vi.fn(async () => ({ held: hostPaused, ownerPaused: hostPaused, pauseReason: hostPaused ? "Owner paused" : null })),
      pause: vi.fn(async (): Promise<LiveDesktopControlSnapshot> => {
        if (failPause) throw new Error("Connection refused");
        return await new Promise<LiveDesktopControlSnapshot>((resolve) => { resolvePause = resolve; });
      }),
      resume: vi.fn(async () => {
        hostPaused = false;
        return { held: false, ownerPaused: false, resumed: true, grantId: "grant-2" };
      }),
    };

    const renderDesktop = vi.fn((profileId: string) => createElement("div", { "data-desktop": profileId }, profileId));
    await act(async () => root.render(createElement(LiveDesktopsPanel, {
      profiles: [p("a", "Ada")],
      sessions: [s("a", "t-a", "running")],
      renderDesktop,
      controlService: service,
    })));
    await act(async () => openButton("Ada")!.click());

    // Click Take over (pause): must show "Pausing…" and block local input until host acknowledges.
    const pauseBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Take over (pause)"))!;
    await act(async () => pauseBtn.click());
    expect(container.textContent).toContain("Pausing…");
    expect(container.querySelector('[data-local-input-blocked="true"]')).not.toBeNull();

    // Host acknowledges pause.
    hostPaused = true;
    await act(async () => { resolvePause({ held: true, ownerPaused: true, pauseReason: "Owner paused" }); });
    expect(container.querySelector('[data-control-phase="paused"]')).not.toBeNull();

    // Close viewer and reopen: host pause MUST survive viewer closure and reconnect!
    const closeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Close Ada\'s live desktop"]')!;
    await act(async () => closeBtn.click());
    await act(async () => openButton("Ada")!.click());
    expect(container.querySelector('[data-control-phase="paused"]')).not.toBeNull();

    // Explicit resume calls host resume.
    const resumeBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Resume agent control"))!;
    await act(async () => resumeBtn.click());
    expect(service.resume).toHaveBeenCalledWith("a");
    expect(container.querySelector('[data-control-phase="active"]')).not.toBeNull();

    // Unreachable host on Ctrl+Alt+Esc shows "Pause unconfirmed" with local input blocked!
    failPause = true;
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
    });
    expect(container.textContent).toContain("Pause unconfirmed");
    expect(container.querySelector('[data-local-input-blocked="true"]')).not.toBeNull();
  });
});
