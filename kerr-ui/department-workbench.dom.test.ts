// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DepartmentWorkbench } from "./DepartmentWorkbench";
import type { Profile, Session } from "./client";
import type { ChainEntry } from "./chain";

const profile = (id: string, name: string, section = "Engineering"): Profile => ({
  id, name, section, engine: "fixture", model: "test", approvalMode: "full", chief: false,
  title: "", description: "", look: { color: "blue" }, mainThread: `${id}-chat`, preview: "",
});

const session = (threadId: string, profileId: string, title: string, state: Session["state"]): Session => ({
  threadId, profileId, title, state, unread: false, updatedAt: 1, cwd: null, model: null,
  contextTokens: null, contextWindow: null,
});

it("selects a teammate without leaving their department and opens only accessible work and handoffs", () => {
  const head = profile("lead", "Riley"), member = profile("ada", "Ada");
  const foreign = profile("alex", "Alex", "Design");
  const work = [session("active", head.id, "Prepare brief", "running"), session("review", member.id, "Review report", "needs-you"),
    session("handoff", head.id, "Handoff notes", "idle"), session("private", foreign.id, "Private designs", "running")];
  const entries: ChainEntry[] = [
    { id: "known", from: head.id, to: member.id, thread: "handoff", at: 1, kind: "handoff", note: "Ready for review", hops: [] },
    { id: "hidden", from: "hidden", to: member.id, thread: "missing", at: 10, kind: "handoff", note: "Private handoff", hops: [] },
  ];
  const rootNode = document.createElement("div");
  document.body.append(rootNode);
  const root = createRoot(rootNode);
  const onOpen = vi.fn(), onBack = vi.fn(), onAdd = vi.fn();
  try {
    flushSync(() => root.render(createElement(DepartmentWorkbench, {
      department: { name: "Engineering", head, members: [member] }, profiles: [head, member, foreign],
      sessions: work, entries, onOpen, onBack, onAdd, onOpenAgent: vi.fn(),
    })));
    expect(document.activeElement?.textContent).toBe("Engineering");
    expect(rootNode.textContent).not.toContain("Private designs");
    const selector = Array.from(rootNode.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.startsWith("Ada"));
    selector!.focus();
    flushSync(() => selector!.click());
    expect(document.activeElement).toBe(selector);
    expect(selector!.getAttribute("aria-pressed")).toBe("true");
    const inspector = rootNode.querySelector('[aria-label="Agent inspector"]')!;
    expect(inspector.textContent).toContain("Review report");
    expect(inspector.textContent).not.toContain("Private handoff");
    const openHandoff = Array.from(inspector.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === "Open handoff");
    openHandoff!.click();
    expect(onOpen).toHaveBeenCalledWith("handoff");
  } finally {
    flushSync(() => root.unmount());
    rootNode.remove();
  }
});
