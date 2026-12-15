// @vitest-environment happy-dom
import { createElement, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ProjectPortfolio } from "./ProjectPortfolio";
import type { PortfolioRow } from "./project-portfolio";

it("preserves a selected project's real evidence and thread when switching from board to table", () => {
  const rows: PortfolioRow[] = [
    { project: { path: "/alpha", name: "Alpha", branch: "", git: false, dirty: false }, stage: "Unknown", inferred: false, owner: "Unassigned", evidence: "" },
    { project: { path: "/bravo", name: "Bravo", branch: "main", git: true, dirty: false }, stage: "Waiting", inferred: true,
      owner: "Mina", waitingSince: 2000, sessionId: "t-bravo", evidence: "Fix checkout" },
  ];
  const openThread = vi.fn();
  function Harness() {
    const [selected, setSelected] = useState<string | null>(null);
    return createElement(ProjectPortfolio, { rows, selected, onSelect: setSelected, onStage: vi.fn(),
      onOpenSession: openThread, onOpenJob: vi.fn(), onNew: vi.fn(), onClose: vi.fn() });
  }
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const button = (name: string) => [...element.querySelectorAll("button")].find(item => item.textContent?.trim() === name)!;
  try {
    flushSync(() => root.render(createElement(Harness)));
    flushSync(() => button("Bravo").click());
    expect(element.querySelector('[aria-label="Selected project"]')?.textContent).toContain("Fix checkout");
    flushSync(() => button("Table").click());
    expect(button("Bravo").getAttribute("aria-pressed")).toBe("true");
    expect(element.querySelector('[aria-label="Selected project"]')?.textContent).toContain("Mina");
    button("Open session").click();
    expect(openThread).toHaveBeenCalledWith("t-bravo");
  } finally {
    flushSync(() => root.unmount());
    element.remove();
  }
});
