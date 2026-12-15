// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { ExperimentPanel } from "./ExperimentPanel";
import type { Question } from "./chats-client";
import { proposeExperiment, readExperiments, saveExperiment } from "./experiments";
import { FROM_CHATS_EVENT } from "./ops";

const question: Question = { id: "q1", text: "What causes the lag?", at: 100, state: "done", step: "final", out: [], votes: [], posts: [
  { id: "left", at: 110, memberKey: "A", step: "final", text: "Filtering causes the lag. It runs on each key." },
  { id: "right", at: 111, memberKey: "B", step: "final", text: "Rendering causes it." },
] };

it("saves dated outcome revisions and keeps the exact answer source without dispatching Code work", () => {
  const chatId = "experiment-fixture";
  const experiment = proposeExperiment(chatId, question.id, question.posts, "A", "B")!;
  saveExperiment({ ...experiment, test: "Replay the requests", variable: "Filtering", passCondition: "p95 is below 100 ms", owner: "Mina" });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let dispatched = 0;
  const sent = () => { dispatched += 1; };
  window.addEventListener(FROM_CHATS_EVENT, sent);
  const button = (label: string) => [...host.querySelectorAll("button")].find(item => item.textContent?.trim() === label);
  const input = (label: string, value: string) => {
    const field = host.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
    flushSync(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  try {
    flushSync(() => root.render(createElement(ExperimentPanel, { chatId, q: question, nameOf: (key: string) => key })));
    expect(button("Open claim A source")).toBeTruthy();
    flushSync(() => button("Open claim A source")!.click());
    expect(host.querySelector('[aria-label="Claim source"]')?.textContent).toContain("It runs on each key.");
    input("Measured result", "70 ms");
    input("Result evidence", "timings.csv row 2");
    flushSync(() => button("Save outcome")!.click());
    input("Measured result", "110 ms");
    input("Result evidence", "timings.csv row 5");
    flushSync(() => button("Save outcome")!.click());
    expect(readExperiments(chatId)[0]?.revisions?.map(row => [row.revision, row.expected, row.measured, row.evidence])).toEqual([
      [1, "p95 is below 100 ms", "70 ms", "timings.csv row 2"],
      [2, "p95 is below 100 ms", "110 ms", "timings.csv row 5"],
    ]);
    expect(host.querySelector('[aria-label="Outcome history"]')?.textContent).toContain("70 ms");
    expect(dispatched).toBe(0);
  } finally {
    flushSync(() => root.unmount());
    window.removeEventListener(FROM_CHATS_EVENT, sent);
    host.remove();
    localStorage.removeItem(`kerr.experiments.${chatId}`);
  }
});
