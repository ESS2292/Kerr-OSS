// @vitest-environment happy-dom
import { flushSync } from "react-dom";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { RoutinesTab } from "./RoutinesTab";
import type { Profile } from "./client";
import type { RoutineItem, RoutineRunItem } from "./routines-client";

const agent: Profile = {
  id: "agent", name: "Harper", section: "Operations", engine: "fixture", model: "local", approvalMode: "full",
  chief: false, title: "", description: "", look: { color: "blue" }, mainThread: "agent", preview: "",
};
const routine: RoutineItem = {
  id: "daily", name: "Daily report", prompt: "Write a summary", botId: "agent", enabled: false,
  schedule: { type: "daily", time: "08:00", weekdays: [1, 2, 3, 4, 5] }, nextRunAt: null,
};
const saved = { name: "Original report", prompt: "Collect links", schedule: { ...routine.schedule, time: "09:00" } };
const run: RoutineRunItem = {
  id: "done", routineId: "daily", botId: "agent", status: "completed", startedAt: 1700000000000, finishedAt: 1700000100000, threadId: "report-thread",
};

afterEach(() => vi.unstubAllGlobals());

it("opens a linked routine and stages a historical definition without changing its schedule or runs", async () => {
  const writes: { path: string; method: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") writes.push({ path, method, body: JSON.parse(String(init?.body)) });
    if (path === "/api/routines/daily/versions") return Response.json({ expectedRevision: 40, versions: [
      { number: 2, at: 40, definition: { name: routine.name, prompt: routine.prompt, schedule: routine.schedule } },
      { number: 1, at: 30, definition: saved },
    ] });
    if (path === "/api/routines/daily" && method === "PATCH") return Response.json({ routine: { ...routine, ...saved } });
    if (path.startsWith("/api/routines?")) return Response.json({ routines: [routine], runs: [run] });
    if (path === "/api/kerr/settings") return Response.json({ settings: { billing: "subscriptions-only" } });
    if (path === "/api/instances") return Response.json({ instances: [] });
    return Response.json({});
  });

  const opened: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const button = (label: string) => [...host.querySelectorAll("button")].find(item => item.textContent?.trim() === label);
  try {
    flushSync(() => root.render(createElement(RoutinesTab, { initialRoutineId: "daily", profiles: [agent], onOpen: (id: string) => opened.push(id) })));
    await vi.waitFor(() => expect(host.querySelector('[aria-label="Routine map"]')).toBeTruthy());
    await vi.waitFor(() => expect(host.textContent).toContain("Collect links"));
    flushSync(() => button("Step list")!.click());
    expect(host.querySelector('[aria-label="Routine steps"]')).toBeTruthy();
    flushSync(() => button("Restore as draft")!.click());
    expect(host.querySelector<HTMLTextAreaElement>('[aria-label="Draft instructions"]')?.value).toBe("Collect links");
    expect(writes).toEqual([]);
    expect(host.textContent).toContain("Weekdays · 08:00");
    expect(host.textContent).toContain("Completed");
    button("Open run output")!.click();
    expect(opened).toEqual(["report-thread"]);
    flushSync(() => button("Save as new revision")!.click());
    await vi.waitFor(() => expect(writes).toEqual([{ path: "/api/routines/daily", method: "PATCH", body: {
      expectedRevision: 40, name: "Original report", prompt: "Collect links", schedule: { type: "daily", time: "09:00", weekdays: [1, 2, 3, 4, 5] },
    } }]));
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
});
