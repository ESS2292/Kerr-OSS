import { describe, expect, it } from "vitest";
import { deriveBrainReplayState } from "./DayScrubber";
import { briefRows, contextPayload, freshnessLabel, prioritizeBriefRows, saveCapture, topPendingDecision, type BriefInput, type ContextSource } from "./operating-brief";

const at = 1_800_000_000_000;
const input: BriefInput = {
  now: at,
  loaded: true,
  profiles: [{ id: "lead", name: "Lead" }],
  sessions: [
    { threadId: "active", title: "Prepare the release", profileId: "lead", state: "running", updatedAt: at - 200 },
    { threadId: "approval", title: "Review the attachment", profileId: "lead", state: "needs-you", updatedAt: at - 400 },
    { threadId: "finished", title: "Compare sources", profileId: "lead", state: "idle", updatedAt: at - 800 },
  ],
  finished: [
    { threadId: "finished", ok: true, at: at - 800 },
    { threadId: "active", ok: true, at: at - 1000 },
    { threadId: "private", ok: true, at: at - 800 },
  ],
  goals: [],
  routines: { state: "unavailable", lastVerifiedAt: at - 2500 },
  signals: { scannedAt: at - 200, sources: [{ name: "Feeds", available: false }], showingPrevious: true, lastSuccessfulAt: at - 5000 },
};

describe("operating brief", () => {
  it("uses visible records, prioritizes current work, and preserves last verified time on failure", () => {
    const rows = briefRows(input);
    expect(rows.filter(r => r.source.kind === "session").map(r => [r.source.id, r.group, r.owner])).toEqual([
      ["session:active", "moving", "Lead"], ["session:approval", "decision", "Lead"], ["session:finished", "done", "Lead"],
    ]);
    expect(rows.find(row => row.source.id === "routine:status")?.source).toMatchObject({ health: "unavailable", verifiedAt: at - 2500 });
    expect(rows.find(row => row.source.id === "signal:status")?.source).toMatchObject({ health: "stale", verifiedAt: at - 5000 });
    expect(freshnessLabel({ health: "ready", verifiedAt: at + 10 }, at)).toBe("Time unknown");
  });

  it("includes only the selected source and bounds the exact section that will be sent", () => {
    const context: ContextSource = { id: "one", kind: "project", title: "Website", detail: "Selected project summary", health: "ready", verifiedAt: at };
    expect(contextPayload("Keep the draft", null)).toBe("Keep the draft");
    expect(contextPayload("Keep the draft", context)).toBe("Keep the draft\n\nAttached project: Website\nSelected project summary");
    expect(contextPayload("Draft", { ...context, detail: "a".repeat(10000) })).not.toContain("a".repeat(5000));
  });

  it("never reports an unsaved note as saved when local storage rejects the write", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    expect(saveCapture(storage, "task", "Follow up", at)[0]).toMatchObject({ kind: "task", text: "Follow up", completed: false });
    expect(saveCapture(storage, "note", "Keep a note", at + 1).map(item => item.text)).toEqual(["Keep a note", "Follow up"]);
    expect(() => saveCapture({ ...storage, setItem: () => { throw Error("Storage denied"); } }, "note", "Keep editing", at)).toThrow("Storage denied");
  });

  it("keeps unstarted goals in draft without a Verified timestamp until a check passes", () => {
    const draftGoal = {
      id: "g1",
      title: "Launch checklist",
      goal: "Verify all 3 checks",
      checks: [
        { id: "c1", label: "Check 1", status: "pending" as const },
        { id: "c2", label: "Check 2", status: "pending" as const },
        { id: "c3", label: "Check 3", status: "pending" as const },
      ],
      maxTurns: 8,
      budget: 5,
      createdAt: at - 10_000,
    };
    const rows = briefRows({ ...input, goals: [draftGoal] });
    const row = rows.find((r) => r.source.id === "goal:g1");
    expect(row?.group).toBe("draft");
    expect(row?.source.verifiedAt).toBeUndefined();
    expect(row?.source.updatedAt).toBe(at - 10_000);
    const label = freshnessLabel(row!.source, at);
    expect(label).toContain("Not verified");
    expect(label).not.toMatch(/^Verified /);

    const passedGoal = {
      ...draftGoal,
      id: "g2",
      checks: [{ id: "c1", label: "Check 1", status: "passed" as const }],
    };
    const passedRow = briefRows({ ...input, goals: [passedGoal] }).find((r) => r.source.id === "goal:g2");
    expect(passedRow?.group).toBe("done");
    expect(passedRow?.source.verifiedAt).toBe(at - 10_000);
    expect(freshnessLabel(passedRow!.source, at)).toMatch(/^Verified /);
  });

  it("surfaces unresolved failed sends under Needs a decision", () => {
    const rows = briefRows({
      ...input,
      failedSend: { target: "Kerr", error: "503 Service Unavailable", prompt: "Check status", at: at - 500 },
    });
    const row = rows.find((r) => r.source.id.startsWith("failed-send:"));
    expect(row?.group).toBe("decision");
    expect(row?.source.title).toContain("Send failed");
    expect(row?.source.detail).toContain("503 Service Unavailable");
    expect(row?.source.evidence?.proof).toContain("503 Service Unavailable");
  });

  it("surfaces department charter gaps and reopened regressions with evidence links", () => {
    const rows = briefRows({
      ...input,
      charterGaps: [{
        department: "Operations",
        ownerBotId: "lead",
        kind: "over-budget",
        detail: "Operations exceeded budget ($30.00 / $20.00).",
        updatedAt: at - 1000,
      }],
      regressions: [{
        id: "reg-1",
        title: "Reply routed to Main",
        detail: "Must land in Orchid",
        status: "reopened",
        sourceThreadId: "active",
        goalId: "goal-1",
        undoCheckpointHash: "abcdef1234",
        updatedAt: at - 500,
      }],
    });
    const gapRow = rows.find((r) => r.source.id === "charter-gap:Operations:over-budget");
    expect(gapRow?.group).toBe("decision");
    expect(gapRow?.source.evidence?.needsYou).toContain("exceeded budget");
    expect(gapRow?.source.destination).toEqual({ drawer: "charters", id: "Operations" });

    const regRow = rows.find((r) => r.source.id === "regression:reg-1");
    expect(regRow?.group).toBe("decision");
    expect(regRow?.source.title).toContain("Reopened regression");
    expect(regRow?.source.evidence?.proof).toContain("abcdef1");
    expect(regRow?.source.destination).toEqual({ threadId: "active" });

    const opsRows = briefRows({
      ...input,
      opsEscalations: [{
        requestId: "ops-42",
        subject: "Bracket RFQ",
        customer: "Acme",
        kind: "missing-details",
        reason: "Missing required details: dimensions.",
        updatedAt: at - 200,
      }],
    });
    const opsRow = opsRows.find((r) => r.source.id === "ops-esc:ops-42");
    expect(opsRow?.group).toBe("decision");
    expect(opsRow?.source.destination).toEqual({ drawer: "ops", id: "ops-42" });

    // 2.6: Most important pending decision surfaces first and Brain replay derives nodes, links, and accessible list from ONE cursor.
    const prioritized = prioritizeBriefRows(briefRows({
      ...input,
      failedSend: { target: "Kerr", error: "502", prompt: "Send", at: at - 100 },
      opsEscalations: [{ requestId: "ops-1", subject: "Quote", kind: "needs-approval", reason: "Check", updatedAt: at - 200 }],
    }));
    expect(topPendingDecision(prioritized)?.source.id).toMatch(/^failed-send:/);

    const replay = deriveBrainReplayState({
      at: 10_000,
      profiles: [{ id: "a", name: "Alpha" } as never, { id: "b", name: "Beta" } as never],
      samples: [{ t: 10_000, run: { a: 1 }, need: ["b"] }],
      events: [
        { id: "e1", at: 10_000, kind: "handoff", label: "Alpha -> Beta", fromBotId: "a", toBotId: "b" },
        { id: "e-old", at: 10_000 - 3_600_000, kind: "handoff", label: "Old", fromBotId: "b", toBotId: "a" },
      ],
      liveNodes: [],
      liveSynapses: [{ id: "s1", from: "b", to: "a", kind: "ask", at: 50_000 }],
    });
    expect(replay.missingHistory).toBe(false);
    expect(replay.nodes.find((n) => n.profile.id === "a")?.running).toBe(1);
    expect(replay.nodes.find((n) => n.profile.id === "b")?.needsYou).toBe(true);
    expect(replay.links).toEqual([expect.objectContaining({ from: "a", to: "b", kind: "handoff" })]);
    expect(replay.accessibleEvents.map((e) => e.id)).toEqual(["e1"]);

    // Gap window (outside 15m replay window) with zero samples/events marks missingHistory explicitly.
    const gap = deriveBrainReplayState({
      at: 5_000_000,
      profiles: [{ id: "a", name: "Alpha" } as never],
      samples: [{ t: 10_000, run: { a: 1 }, need: [] }],
      events: [],
      liveNodes: [],
      liveSynapses: [],
    });
    expect(gap.missingHistory).toBe(true);
    expect(gap.links).toEqual([]);
  });
});
