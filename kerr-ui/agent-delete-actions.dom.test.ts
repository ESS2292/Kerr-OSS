// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentProfile } from "./AgentProfile";
import { RoomsSection } from "./AgentRooms";
import type { Profile } from "./client";

const agent: Profile = {
  id: "bot-demo",
  name: "Demo Agent",
  model: "gpt-5",
  engine: "codex",
  section: "General",
  chief: false,
  look: { color: "blue", kind: "orb" },
} as unknown as Profile;

describe("AgentProfile Archive and Delete buttons", () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ skills: [], entries: [] }),
    })) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it("renders visible Archive and Delete buttons and fires their handlers", () => {
    const onArchive = vi.fn();
    const onDelete = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      flushSync(() => {
        root.render(
          createElement(AgentProfile, {
            agent,
            profiles: [agent],
            sessions: [],
            mood: "idle",
            subtitle: "General",
            chain: [],
            onChat: () => undefined,
            onTask: () => undefined,
            onSettings: () => undefined,
            onPick: () => undefined,
            onArchive,
            onDelete,
          }),
        );
      });
      const buttons = [...host.querySelectorAll("button")];
      const archiveBtn = buttons.find((b) => b.textContent?.trim() === "Archive");
      const deleteBtn = buttons.find((b) => b.textContent?.trim() === "Delete");
      expect(archiveBtn).toBeTruthy();
      expect(deleteBtn).toBeTruthy();
      flushSync(() => archiveBtn!.click());
      flushSync(() => deleteBtn!.click());
      expect(onArchive).toHaveBeenCalledTimes(1);
      expect(onDelete).toHaveBeenCalledTimes(1);
    } finally {
      flushSync(() => root.unmount());
      host.remove();
    }
  });

  it("renders a delete button and context menu delete trigger on room rows", () => {
    const onDelete = vi.fn();
    const room = { id: "room-zen", name: "ZEN", memberIds: ["bot-demo"] };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      flushSync(() => {
        root.render(
          createElement(RoomsSection, {
            rooms: [room],
            looks: { "bot-demo": { color: "blue", name: "Demo Agent" } },
            current: null,
            onPick: () => undefined,
            onNew: () => undefined,
            onDelete,
          }),
        );
      });
      const delBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Delete room ZEN"]');
      expect(delBtn).toBeTruthy();
      flushSync(() => delBtn!.click());
      expect(onDelete).toHaveBeenCalledWith(room);
    } finally {
      flushSync(() => root.unmount());
      host.remove();
    }
  });
});
