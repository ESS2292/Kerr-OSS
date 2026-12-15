// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  addSkillSuggestion,
  decideSkillSuggestion,
  loadSkillSuggestions,
  parseSkillSuggestions,
  pendingSkillSuggestions,
  saveSkillSuggestions,
  SKILL_SUGGESTIONS_STORAGE_KEY,
  skillMarkdown,
  type SkillSuggestion,
} from "./learning-review";
import { LearningReviewPanel } from "./LearningReviewPanel";

const suggestions: SkillSuggestion[] = [
  { id: "pending", title: "Focused tests", body: "Run the focused suite first.", status: "pending", createdAt: 3 },
  { id: "approved", title: "Safe migrations", body: "Back up before changing data.", status: "approved", createdAt: 2 },
  { id: "rejected", title: "Broad rewrites", body: "Rewrite the whole module.", status: "rejected", createdAt: 1 },
];

const testGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
testGlobal.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

function mount(element: ReactElement): void {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(element));
}

function click(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function button(label: string): HTMLButtonElement {
  const match = [...document.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

describe("learning review", () => {
  it("parses JSON and markdown suggestions without trusting malformed input", () => {
    const parsed = parseSkillSuggestions(`Two useful lessons:\n\`\`\`json\n[{"title":"Focused tests","body":"Run the focused suite first."},{"name":"Safe migrations","description":"Back up before changing data."}]\n\`\`\``, 100);

    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ title: "Focused tests", body: "Run the focused suite first.", status: "pending", createdAt: 100 });
    expect(parsed[1]).toMatchObject({ title: "Safe migrations", body: "Back up before changing data.", status: "pending", createdAt: 100 });
    expect(parsed.every((suggestion) => suggestion.id.length > 0)).toBe(true);

    const markdown = parseSkillSuggestions("## Focused tests\nRun the focused suite first.\n\n## Safe migrations\nBack up before changing data.", 200);
    expect(markdown.map((suggestion) => suggestion.title)).toEqual(["Focused tests", "Safe migrations"]);
    expect(parseSkillSuggestions("{not json")).toEqual([]);
  });

  it("adds suggestions, records decisions, and filters pending work immutably", () => {
    const first = addSkillSuggestion([], { id: "a", title: "First", body: "One", createdAt: 1 });
    const second = addSkillSuggestion(first, { id: "b", title: "Second", body: "Two", createdAt: 2 });

    expect(second.map((suggestion) => suggestion.id)).toEqual(["b", "a"]);
    expect(pendingSkillSuggestions(second)).toHaveLength(2);

    const approved = decideSkillSuggestion(second, "a", "approved");
    expect(approved.find((suggestion) => suggestion.id === "a")?.status).toBe("approved");
    expect(second.find((suggestion) => suggestion.id === "a")?.status).toBe("pending");
    expect(pendingSkillSuggestions(approved).map((suggestion) => suggestion.id)).toEqual(["b"]);

    const rejected = decideSkillSuggestion(approved, "b", "rejected");
    expect(rejected.find((suggestion) => suggestion.id === "b")?.status).toBe("rejected");
    expect(pendingSkillSuggestions(rejected)).toEqual([]);
  });

  it("writes valid SKILL.md frontmatter and preserves the draft body", () => {
    const body = "Run only the changed tests first.\n\nWiden the run once they pass.";
    const markdown = skillMarkdown({ title: "Focused tests", body });
    const frontmatter = parseYaml(markdown.split("---")[1] ?? "") as { name?: string; description?: string };

    expect(frontmatter).toEqual({ name: "focused-tests", description: "Focused tests" });
    expect(markdown.endsWith(`---\n\n${body}\n`)).toBe(true);

    const escaped = skillMarkdown({ title: "Review: tests #1", body: "Check the draft." });
    expect(parseYaml(escaped.split("---")[1] ?? "")).toEqual({ name: "review-tests-1", description: "Review: tests #1" });
  });

  it("loads and saves the review queue with corrupt-storage protection", () => {
    expect(loadSkillSuggestions()).toEqual([]);

    localStorage.setItem(SKILL_SUGGESTIONS_STORAGE_KEY, "{not json");
    expect(loadSkillSuggestions()).toEqual([]);

    const saved = saveSkillSuggestions(suggestions);
    expect(saved).toEqual(suggestions);
    expect(loadSkillSuggestions()).toEqual(suggestions);
    expect(JSON.parse(localStorage.getItem(SKILL_SUGGESTIONS_STORAGE_KEY) ?? "[]")).toEqual(suggestions);
  });

  it("renders pending, approved, and rejected sections", () => {
    const html = renderToStaticMarkup(createElement(LearningReviewPanel, {
      suggestions,
      onReview: () => undefined,
      onReject: () => undefined,
      onCopy: () => undefined,
    }));

    expect(html).toContain("Pending review");
    expect(html).toContain("Approved");
    expect(html).toContain("Rejected");
    expect(html).toContain("Focused tests");
    expect(html).toContain("Safe migrations");
    expect(html).toContain("Broad rewrites");
  });

  it("reviews the full draft, copies it, and leaves storage untouched", () => {
    const pending = suggestions[0]!;
    let reviewed = "";
    let copied: SkillSuggestion | null = null;

    mount(createElement(LearningReviewPanel, {
      suggestions: [pending],
      onReview: (id) => { reviewed = id; },
      onReject: () => undefined,
      onCopy: (suggestion) => { copied = suggestion; },
    }));

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    click(button("Review"));

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("name: focused-tests");
    expect(dialog?.textContent).toContain("Run the focused suite first.");

    click(button("Copy SKILL.md"));
    expect(copied).toEqual(pending);

    click(button("Approve"));
    expect(reviewed).toBe("pending");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(localStorage.getItem(SKILL_SUGGESTIONS_STORAGE_KEY)).toBeNull();
  });

  it("rejects a pending suggestion from the review dialog", () => {
    let rejected = "";
    mount(createElement(LearningReviewPanel, {
      suggestions: [suggestions[0]!],
      onReview: () => undefined,
      onReject: (id) => { rejected = id; },
      onCopy: () => undefined,
    }));

    click(button("Review"));
    click(button("Reject"));
    expect(rejected).toBe("pending");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});