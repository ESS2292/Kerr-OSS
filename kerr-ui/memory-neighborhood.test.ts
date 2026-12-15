import { expect, it } from "vitest";
import { linkedSources } from "./memory-neighborhood";

it("links only to visible projects, decisions and handoffs with an unavailable state for missing sources", () => {
  const sessions = [
    { threadId: "one", profileId: "lead", title: "Prepare release", cwd: "C:/Work/Release", state: "needs-you" as const, updatedAt: 100 },
    { threadId: "two", profileId: "reviewer", title: "Review notes", cwd: null, state: "idle" as const, updatedAt: 90 },
  ];
  const chain = [
    { id: "handoff", at: 85, from: "lead", to: "reviewer", thread: "two", kind: "handoff" as const, hops: [], note: "Included the evidence" },
    { id: "private", at: 84, from: "lead", to: "reviewer", thread: "hidden", kind: "handoff" as const, hops: [], note: "Private text" },
  ];
  const items = linkedSources("lead", sessions, chain, [{ id: "lead", name: "Lead" }, { id: "reviewer", name: "Reviewer" }]);
  expect(items.map(item => [item.kind, item.title])).toEqual([
    ["project", "Release"], ["decision", "Prepare release"], ["summary", "Review notes"], ["summary", "Source unavailable"],
  ]);
  expect(items[2]?.destination).toEqual({ threadId: "two" });
  expect(items[3]?.destination).toBeUndefined();
  expect(JSON.stringify(items)).not.toMatch(/Private text|hidden/);
});
