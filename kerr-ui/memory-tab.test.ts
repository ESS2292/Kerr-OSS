import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TeamMemoryPanel } from "./MemoryTab";
import type { MemorySuggestion } from "./team-memory";

const suggestions: MemorySuggestion[] = [
  { id: "p", title: "Ask before changing billing", body: "Ask before changing billing code.", status: "pending", createdAt: 3 },
  { id: "a", title: "Use the existing test runner", body: "Run tests with pnpm.", status: "approved", createdAt: 2 },
  { id: "r", title: "Old suggestion", body: "Do not use this.", status: "rejected", createdAt: 1 },
];

const render = (items: MemorySuggestion[]) => renderToStaticMarkup(createElement(TeamMemoryPanel, {
  suggestions: items,
  busyId: null,
  onAdd: () => undefined,
  onApprove: () => undefined,
  onReject: () => undefined,
}));

describe("approved team memory", () => {
  it("shows pending, saved and rejected suggestions", () => {
    const html = render(suggestions);
    expect(html).toContain("Team memory");
    expect(html).toContain("Waiting for approval");
    expect(html).toContain("Ask before changing billing");
    expect(html).toContain("Use the existing test runner");
    expect(html).toContain("Saved");
    expect(html).toContain("Old suggestion");
    expect(html).toContain("Rejected");
  });

  it("requires an explicit approval or rejection", () => {
    const html = render(suggestions);
    expect(html).toContain("Nothing is shared without your approval.");
    expect(html).toContain('aria-label="Approve Ask before changing billing"');
    expect(html).toContain('aria-label="Reject Ask before changing billing"');
    expect(html).toContain("Suggest");
  });

  it("keeps the empty state local and actionable", () => {
    const html = render([]);
    expect(html).toContain("No team suggestions yet.");
    expect(html).not.toContain("Waiting for approval");
  });
});
