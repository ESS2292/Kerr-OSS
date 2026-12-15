import { describe, expect, it } from "vitest";
import type { Row } from "./client";
import { isSideTitle, sidePrompt, SIDE_PREFIX } from "./side-chat";

describe("side chat", () => {
  it("primes the question with the session's latest messages, skipping tool rows", () => {
    const rows: Row[] = [
      { kind: "user", id: "1", at: 0, text: "Fix the end route" },
      { kind: "tool", id: "2", at: 0, tool: { id: "2", title: "Read", summary: "", input: "", done: true, ok: true } },
      { kind: "agent", id: "3", at: 0, text: "Working on\nRouteState" },
    ];
    expect(sidePrompt("Fix it", rows, " why RouteState? ")).toBe([
      'Side question about the session "Fix it". Answer it here only: do not change any files and do not continue the session\'s work.',
      "", "Latest in that session:", "- Person: Fix the end route", "- Agent: Working on RouteState",
      "", "Question: why RouteState?",
    ].join("\n"));
  });
  it("keeps the last eight messages and trims long ones", () => {
    const rows: Row[] = Array.from({ length: 12 }, (_, i) => ({ kind: "agent" as const, id: String(i), at: i, text: `m${i} ${"x".repeat(500)}` }));
    const out = sidePrompt("t", rows, "q");
    expect(out).not.toContain("m3 ");
    expect(out).toContain("m4 ");
    expect(out).toContain("…");
  });
  it("marks side threads by title", () => {
    expect(isSideTitle(`${SIDE_PREFIX}Fix it`)).toBe(true);
    expect(isSideTitle("Fix it")).toBe(false);
  });

  it("Page 2 & Page 5 check: keeps an early constraint and cancellation verbatim even after 8+ newer messages and compression", () => {
    const rows: Row[] = [
      { kind: "user", id: "u0", at: 0, text: "Cancel the CSV export. Never send outbound email without approval." },
      ...Array.from({ length: 9 }, (_, i) => ({
        kind: (i % 2 === 0 ? "agent" : "user") as "agent" | "user",
        id: `m${i + 1}`,
        at: i + 1,
        text: `Later update ${i + 1}`,
      })),
    ];

    const out = sidePrompt("Quote session", rows, "Can we export the CSV now?");
    expect(out).toContain("Active owner decisions (verbatim, outside summary):");
    expect(out).toContain("Cancel the CSV export.");
    expect(out).toContain("Never send outbound email without approval.");

    // Simulate post-compression where older rows were dropped from memory, relying on persisted server decisions.
    const compressedRows = rows.slice(-2);
    const outCompressed = sidePrompt("Quote session", compressedRows, "Is the export still cancelled?", [
      {
        id: "dec-v1",
        threadId: "t1",
        version: 1,
        kind: "cancellation",
        text: "Cancel the CSV export.",
        target: "csv export",
        at: 0,
        active: true,
      },
    ]);
    expect(outCompressed).toContain("Cancel the CSV export.");
  });
});
