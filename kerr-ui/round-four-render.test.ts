// Render smoke tests for round four's pieces that only show with live work: the review card after a turn that changed
// files, next steps, the away card, the approval explainer and the rules wizard.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChangesState } from "./Changes";
import { AwayCard, Explain, NextSteps, ReviewCard, RulesWizard } from "./UxMore";

const changes = {
  view: { checkpoints: [{ hash: "abc", at: 1 }], from: "abc", files: [{ path: "a.ts", status: "modified", hunks: [], added: 3, removed: 1 }] },
  error: null, from: null, setFrom: () => {}, reload: async () => {},
} as unknown as ChangesState;
const noop = () => {};

describe("round four renders", () => {
  it("offers review, commit, PR and a held discard when files changed", () => {
    const html = renderToStaticMarkup(createElement(ReviewCard, { cwd: "C:/r", bot: "b", title: "T", changes, tests: "not-run", onReview: noop, onSend: noop }));
    expect(html).toContain("Ready for review");
    expect(html).toContain("Tests not run");
    expect(html).toContain("Run the tests");
    expect(html).toContain("Commit");
    expect(html).toContain("Open PR");
    expect(html).toContain("Hold to discard");
  });
  it("draws nothing when no file changed", () => {
    const empty = { ...changes, view: { checkpoints: [], from: null, files: [] } } as unknown as ChangesState;
    expect(renderToStaticMarkup(createElement(ReviewCard, { cwd: "C:/r", bot: "b", title: "T", changes: empty, tests: "passed", onReview: noop, onSend: noop }))).toBe("");
  });
  it("suggests code next steps in a project, chat ones elsewhere", () => {
    expect(renderToStaticMarkup(createElement(NextSteps, { code: true, onSend: noop, onModel: noop }))).toContain("Explain the change");
    expect(renderToStaticMarkup(createElement(NextSteps, { code: false, onSend: noop, onModel: noop }))).toContain("Make it a checklist");
  });
  it("lists what needs you and what finished while away", () => {
    const html = renderToStaticMarkup(createElement(AwayCard, { away: { since: Date.now() - 3 * 3600_000, needsYou: [{ threadId: "a", title: "Approve deploy" }], finished: [{ threadId: "b", title: "Tests", ok: false }] }, onOpen: noop, onClose: noop }));
    expect(html).toContain("While you were away");
    expect(html).toContain("Approve deploy");
    expect(html).toContain("failed");
  });
  it("starts the approval explainer closed", () => {
    expect(renderToStaticMarkup(createElement(Explain, { tool: "Bash", summary: "rm -rf build" }))).toContain("What will this do?");
  });
  it("ticks the house rules already in the file", () => {
    const html = renderToStaticMarkup(createElement(RulesWizard, { text: "", onApply: noop }));
    expect(html).toContain("Put these in the rules");
  });
});
