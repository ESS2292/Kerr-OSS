// Render smoke tests for round five's panels, from plain data.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Profile, Session } from "./client";
import { BriefingCard, ContextMeter, SessionTools, WorkPanel } from "./OpsPanels";

const noop = () => {};
const session = { threadId: "t", profileId: "p", title: "Fix it", state: "idle", unread: false, updatedAt: 0, cwd: "C:/r/kerr/.kerr-worktrees/fix", model: null, contextTokens: 90_000, contextWindow: 100_000 } as Session;
const profiles = [{ id: "p", name: "Kerr", model: "m", chief: true } as unknown as Profile];

describe("round five renders", () => {
  it("shows how full the context is", () => {
    const html = renderToStaticMarkup(createElement(ContextMeter, { session }));
    expect(html).toContain("context-meter full");
    expect(html).toContain("90%");
  });
  it("offers checks, browser check, merge and bench in a worktree session", () => {
    const html = renderToStaticMarkup(createElement(SessionTools, { session, devUrl: "http://localhost:5173", onSend: noop }));
    expect(html).toContain("Run checks");
    expect(html).toContain("Check in browser");
    expect(html).toContain("Merge into main");
  });
  it("briefs what is done, stuck and next", () => {
    const html = renderToStaticMarkup(createElement(BriefingCard, { b: { done: [{ threadId: "a", title: "Login" }], stuck: [{ threadId: "b", title: "Deploy", why: "waiting on you" }], next: ["Unblock the session that is stuck"] }, onOpen: noop, onPlan: noop, onClose: noop }));
    expect(html).toContain("Login");
    expect(html).toContain("Deploy (waiting on you)");
    expect(html).toContain("plan the day");
  });
  it("opens the Work panel on each tab", () => {
    for (const [tab, text] of [["queue", "Run now"], ["github", "Load issues"], ["bench", "Run Kerr Bench"], ["commands", "/ship"], ["rules", "Budget guard"]] as const) {
      expect(renderToStaticMarkup(createElement(WorkPanel, { profiles, defaultCwd: "C:/r", onClose: noop, onOpen: noop, initialTab: tab }))).toContain(text);
    }
  });
});
