// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  contractProgress,
  contractPrompt,
  createGoalContract,
  GOAL_CONTRACTS_STORAGE_KEY,
  loadGoalContracts,
  saveGoalContracts,
  updateCheck,
  validateGoalContract,
  type GoalCheck,
  type GoalContract,
} from "./goal-contract";
import { GoalContractsPanel } from "./GoalContractsPanel";

const checks: GoalCheck[] = [
  { id: "one", label: "First check", status: "pending" },
  { id: "two", label: "Second check", status: "passed" },
  { id: "three", label: "Third check", status: "failed" },
  { id: "four", label: "Fourth check", status: "running" },
];

const fixture = (overrides: Partial<GoalContract> = {}): GoalContract => ({
  id: "goal-1",
  title: "Ship billing",
  goal: "Make checkout reliable",
  checks: checks.map((check) => ({ ...check })),
  maxTurns: 8,
  budget: 4.5,
  createdAt: 123,
  ...overrides,
});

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
    (element as HTMLElement).click();
  });
}

function setValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  act(() => {
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function button(label: string): HTMLButtonElement {
  const match = [...document.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

describe("goal contracts", () => {
  it("creates a normalized contract and validates its shape", () => {
    const contract = createGoalContract({
      id: "goal-1",
      title: "  Ship billing  ",
      goal: "  Make checkout reliable  ",
      checks: ["  First check  ", { id: "manual", label: "Manual review", status: "passed" }, ""],
      maxTurns: 8,
      budget: 4.5,
      threadId: "  thread-1  ",
      createdAt: 123,
    });

    expect(contract).toMatchObject({
      id: "goal-1",
      title: "Ship billing",
      goal: "Make checkout reliable",
      maxTurns: 8,
      budget: 4.5,
      threadId: "thread-1",
      createdAt: 123,
    });
    expect(contract.checks).toEqual([
      { id: "check-1", label: "First check", status: "pending" },
      { id: "manual", label: "Manual review", status: "passed" },
    ]);
    expect(validateGoalContract(contract)).toBe(true);
  });

  it("rejects broken contracts", () => {
    const valid = fixture();
    const invalid = [
      { ...valid, title: " " },
      { ...valid, goal: "" },
      { ...valid, checks: "not a list" },
      { ...valid, maxTurns: 0 },
      { ...valid, budget: -1 },
      { ...valid, checks: [{ id: "bad", label: "Bad", status: "unknown" }] },
    ];

    for (const candidate of invalid) expect(validateGoalContract(candidate)).toBe(false);
  });

  it("tracks progress and updates one check immutably", () => {
    const contract = fixture();
    expect(contractProgress(contract)).toBe(25);

    const updated = updateCheck(contract, "one", "passed");
    expect(updated).not.toBe(contract);
    expect(updated.checks.find((check) => check.id === "one")?.status).toBe("passed");
    expect(contract.checks.find((check) => check.id === "one")?.status).toBe("pending");
    expect(contractProgress(updated)).toBe(50);
    expect(updateCheck(contract, "missing", "passed")).toBe(contract);
  });

  it("builds a useful prompt and caps it at 6000 characters", () => {
    const prompt = contractPrompt(fixture());
    expect(prompt).toContain("Ship billing");
    expect(prompt).toContain("Make checkout reliable");
    expect(prompt).toContain("First check");
    expect(prompt).toContain("8");

    const long = fixture({ goal: "g".repeat(7000), checks: [{ id: "long", label: "l".repeat(7000), status: "pending" }] });
    expect(contractPrompt(long)).toHaveLength(6000);
  });

  it("loads corrupt storage safely and caps persisted contracts at 20", () => {
    expect(loadGoalContracts()).toEqual([]);

    localStorage.setItem(GOAL_CONTRACTS_STORAGE_KEY, "{not json");
    expect(loadGoalContracts()).toEqual([]);

    const valid = fixture();
    localStorage.setItem(GOAL_CONTRACTS_STORAGE_KEY, JSON.stringify([{ broken: true }, valid]));
    expect(loadGoalContracts()).toEqual([valid]);

    const many = Array.from({ length: 25 }, (_, index) => fixture({ id: `goal-${index}` }));
    const saved = saveGoalContracts(many);
    expect(saved).toHaveLength(20);
    expect(loadGoalContracts().map((contract) => contract.id)).toEqual(many.slice(0, 20).map((contract) => contract.id));
    expect(JSON.parse(localStorage.getItem(GOAL_CONTRACTS_STORAGE_KEY) ?? "[]")).toHaveLength(20);
  });

  it("renders an accessible form, progress, and start controls", () => {
    const contract = fixture();
    const html = renderToStaticMarkup(createElement(GoalContractsPanel, {
      contracts: [contract],
      onChange: () => undefined,
      onStart: () => undefined,
    }));

    expect(html).toContain("New goal contract");
    expect(html).toContain("Title");
    expect(html).toContain("Goal");
    expect(html).toContain("Checks");
    expect(html).toContain("Max turns");
    expect(html).toContain("Budget");
    expect(html).toContain("<progress");
    expect(html).toContain("25%");
    expect(html).toContain("Start");
    expect(html).toContain("Pause");
    expect(html).toContain("Stop");
  });

  it("creates a contract from the form and reports contract actions", () => {
    let changed: GoalContract[] = [];
    const actions: string[] = [];
    const contract = fixture();

    mount(createElement(GoalContractsPanel, {
      contracts: [contract],
      onChange: (next) => { changed = next; },
      onStart: (selected, action) => { actions.push(`${selected.id}:${action}`); },
    }));

    click(button("Start"));
    click(button("Pause"));
    click(button("Stop"));
    expect(actions).toEqual(["goal-1:start", "goal-1:pause", "goal-1:stop"]);

    setValue(document.querySelector('input[name="title"]')!, "New goal");
    setValue(document.querySelector('textarea[name="goal"]')!, "A new outcome");
    setValue(document.querySelector('textarea[name="checks"]')!, "First\nSecond");
    setValue(document.querySelector('input[name="maxTurns"]')!, "12");
    setValue(document.querySelector('input[name="budget"]')!, "3.25");
    act(() => {
      document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(changed).toHaveLength(2);
    expect(changed[0]).toMatchObject({
      title: "New goal",
      goal: "A new outcome",
      maxTurns: 12,
      budget: 3.25,
      checks: [
        { label: "First", status: "pending" },
        { label: "Second", status: "pending" },
      ],
    });
  });
});