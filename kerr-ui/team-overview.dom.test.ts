// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TeamOverview } from "./AgentsTab";
import type { ChainEntry } from "./chain";
import type { Profile, Session } from "./client";
import { emptyOrg } from "./org-view";

const agent = (id: string, name: string, section: string): Profile => ({
  id, name, section, engine: "fixture", model: "test", approvalMode: "full",
  chief: id === "chief", title: "", description: "", look: { color: "blue" }, mainThread: id, preview: "",
});

const session = (id: string, profileId: string, title: string, state: Session["state"]): Session => ({
  threadId: id, profileId, title, state, unread: false, updatedAt: 1, cwd: null, model: null,
  contextTokens: null, contextWindow: null,
});

const handoff = (id: string, from: string, to: string, at: number, thread: string): ChainEntry =>
  ({ id, from, to, at, thread, kind: "handoff", note: "", hops: [from, to] });

it("keeps a large department's roster collapsed and opens active work, its head, and the latest visible handoff", () => {
  const profiles = [
    agent("chief", "Chief Agent", ""),
    agent("head", "Engineering Lead", "Engineering"),
    agent("worker", "Basil", "Engineering"),
    agent("other", "Cosmo", "Engineering"),
    agent("research", "Dahlia", "Research"),
  ];
  const sessions = [
    session("blocked", "worker", "Review payout", "needs-you"),
    session("work", "head", "Update the handbook", "running"),
    session("failed", "other", "Retry the check", "failed"),
    session("idle", "research", "Old research", "idle"),
    session("hidden", "not-visible", "Unrelated thread", "running"),
  ];
  const entries = [
    handoff("older", "head", "worker", 1, "blocked"),
    handoff("latest", "chief", "head", 2, "work"),
    handoff("hidden", "head", "unknown", 3, "hidden"),
  ];
  const onPick = vi.fn();
  const onOpen = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(TeamOverview, {
      profiles, sessions, entries, onOpen, onPick, chief: "chief", org: { ...emptyOrg(), heads: { Engineering: "head" } },
    })));
    const engineering = host.querySelector<HTMLElement>('section[aria-label="Engineering"]')!;
    const button = (text: string) => [...engineering.querySelectorAll("button")].find(candidate => candidate.textContent?.includes(text))!;
    expect(host.querySelector('section[aria-label="Chief of Staff"]')?.textContent).toContain("Chief Agent");
    expect(engineering.querySelector<HTMLDetailsElement>(".org-roster")?.open).toBe(false);
    expect(engineering.textContent).toContain("Needs attention");
    expect(engineering.textContent).toContain("Basil · Needs you");
    expect(engineering.textContent).toContain("Cosmo · Failed");
    expect(engineering.textContent).toContain("Working now");
    expect(engineering.querySelector(".org-handoff")?.textContent).toContain("Chief Agent → Engineering Lead");
    expect(host.querySelector('[aria-label="Research"]')?.textContent).toContain("No sessions running or waiting.");
    expect(host.textContent).not.toContain("Unrelated thread");
    button("Head of Engineering").click();
    expect(onPick).toHaveBeenCalledWith("head");
    button("Review payout").click();
    button("Open handoff").click();
    expect(onOpen.mock.calls).toEqual([["blocked"], ["work"]]);
    engineering.querySelector<HTMLDetailsElement>(".org-roster")!.open = true;
    engineering.querySelector<HTMLButtonElement>('.org-roster button[title="Open Basil"]')!.click();
    expect(onPick).toHaveBeenCalledWith("worker");
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
});
