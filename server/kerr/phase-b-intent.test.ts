import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SendTurnInput } from "../contracts.ts";
import { buildSafeHostCompression, keptAfterSummary, summaryInstructions } from "../host/warm-summary-host.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createKerrHandoffRoutes } from "../routes/kerr-handoffs.ts";
import type { RouteContext } from "../routes/table.ts";
import type { Message } from "../store.ts";
import type { Chat } from "./chats.ts";
import { sidePrompt as chatSidePrompt } from "./chats-side.ts";
import {
  deliverPacket,
  diffPackets,
  hasPacketDiff,
  previousPacket,
  readPackets,
  settlePacket,
  sourceRevisions,
  verifyDownstreamPacketDelivery,
} from "./handoff-packets.ts";
import {
  acknowledgeThreadDecision,
  buildWorkerIntentContext,
  canWorkerRunDependentStep,
  checkCancelledAction,
  evaluateActionAgainstIntentLedger,
  listPendingAcknowledgements,
  readThreadDecisions,
  recordExplicitDecision,
  replaceThreadDecision,
  retireThreadDecision,
  syncThreadDecisions,
  wrapToolAdapterWithIntentGuard,
} from "./intent-ledger.ts";
import {
  applyTurnToolSelection,
  buildHostDispatchPreview,
  compactLocalTurn,
  selectTurnTools,
  verifyHostDispatchManifest,
} from "./local-model-fit.ts";
import { createManagerQueueDispatcher, createManagerQueueStore } from "./manager-queue.ts";
import { resolveProjectGuidanceForTask, writeRules } from "./project-rules.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "kerr-phase-b-"));
  dirs.push(d);
  return d;
};

function makeRouteCtx(path: string, method: string, body?: unknown, scopes: string[] = ["admin", "client"]) {
  const sent: { status?: number; body?: any } = {};
  const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false });
  const context = {
    req: {} as RouteContext["req"],
    res: res as unknown as RouteContext["res"],
    url: new URL(`http://x${path}`),
    path: new URL(`http://x${path}`).pathname,
    method,
    auth: { kind: "loopback", scopes } as RequestAuth,
    json: ((_res: unknown, status: number, value: unknown) => {
      sent.status = status;
      sent.body = value;
      res.writableEnded = true;
      res.writableFinished = true;
    }) as unknown as RouteContext["json"],
    readBody: (async () => body) as unknown as RouteContext["readBody"],
  } as RouteContext;
  return { context, sent };
}

function mockIntegrations(): NonNullable<SendTurnInput["integrations"]> {
  return {
    agents: { command: "node", args: ["agents.js"], env: {} },
    browser: { command: "node", args: ["browser.js"], env: {} },
    localComputer: { command: "node", args: ["cua.js"], env: {} },
    data: { command: "node", args: ["data.js"], env: {} },
    email: { command: "node", args: ["email.js"], env: {} },
    composio: { command: "node", args: ["composio.js"], env: {} },
  };
}

describe("Phase B: Proposal 09 — Versioned owner decisions survive 9 messages, 2 compressions, restart, and worker switch", () => {
  it("Page 5 acceptance test: cancel an export, add 9 messages, compress twice, ask an aside, and switch workers", () => {
    const dir = tempDir();
    const threadId = "thread-export-cancel";

    // 1. Owner cancels the CSV export and sets a scope + constraint.
    const msg1 = { id: "m1", role: "user" as const, text: "Cancel the CSV export. Keep the opening paragraph unchanged.", at: 1 };
    const nineNewer = Array.from({ length: 9 }, (_, i) => ({
      id: `m${i + 2}`,
      role: (i % 2 === 0 ? "assistant" : "user") as "user" | "assistant",
      text: `Routine status update #${i + 1} discussing layout spacing.`,
      at: i + 2,
    }));

    syncThreadDecisions(dir, threadId, [msg1, ...nineNewer]);

    // 2. Compress twice (simulate two rounds of context compaction where only last 2 exchanges remain in transcript).
    const storeMessages: Message[] = [msg1, ...nineNewer].map((m) => ({
      id: m.id,
      at: m.at,
      role: m.role === "user" ? "user" : "bot",
      kind: "text",
      text: m.text,
    }) as Message);

    const persistedBeforeCompress = readThreadDecisions(dir, threadId);
    const comp1Instructions = summaryInstructions(storeMessages, persistedBeforeCompress);
    const comp1State = keptAfterSummary(storeMessages, "fork-1", undefined);
    expect(comp1Instructions).toContain("Cancel the CSV export.");
    expect(comp1Instructions).toContain("Keep the opening paragraph unchanged.");
    expect(comp1State.exchanges).toBe(2);

    // Second compression operates only on post-compaction tail (msg1 is no longer in raw message list),
    // yet persisted decisions outside the summary still preserve the cancellation verbatim!
    const tailOnly = storeMessages.slice(-4);
    const comp2Instructions = summaryInstructions(tailOnly, readThreadDecisions(dir, threadId));
    expect(comp2Instructions).toContain("Cancel the CSV export.");
    expect(comp2Instructions).toContain("Keep the opening paragraph unchanged.");

    // 3. Simulated restart: read fresh from disk via buildWorkerIntentContext + checkCancelledAction.
    const afterRestart = buildWorkerIntentContext(dir, threadId);
    expect(afterRestart.promptBlock).toContain("[v1 CANCELLATION] Cancel the CSV export.");
    expect(afterRestart.promptBlock).toContain("Keep the opening paragraph unchanged.");
    expect(checkCancelledAction(dir, threadId, "run CSV export").cancelled).toBe(true);
    expect(checkCancelledAction(dir, threadId, "export").cancelled).toBe(true);

    // 4. Switch workers via handoff packet on the same thread -> switched worker MUST see the cancellation.
    const handoff = deliverPacket(dir, {
      from: "head",
      to: "qa",
      thread: threadId,
      scope: "Finish review of the opening section",
      constraints: ["Check typography"],
      pinned: ["Keep the opening paragraph unchanged."],
    }, ["head", "qa"], 50);
    expect(handoff.ok).toBe(true);
    if (!handoff.ok) return;
    expect(handoff.packet.cancellations).toContain("Cancel the CSV export.");

    // 5. Chats side question also retains a cancellation from question 1 after 9 newer questions.
    const chat: Chat = {
      id: "chat-1",
      title: "Export check",
      createdAt: 0,
      updatedAt: 10,
      members: [{ instanceId: "a", model: "m", label: "Claude", engine: "claude", direct: true, seatName: "Claude" }],
      questions: [
        { id: "q0", text: "Cancel the CSV export.", at: 1, state: "done", step: "answer", votes: [], out: [], posts: [] },
        ...Array.from({ length: 9 }, (_, i) => ({
          id: `q${i + 1}`,
          text: `Follow-up status ${i + 1}`,
          at: i + 2,
          state: "done" as const,
          step: "answer" as const,
          votes: [],
          out: [],
          posts: [],
        })),
      ],
    };
    const aside = chatSidePrompt(chat, "a::m", "Should we run the CSV export now?");
    expect(aside).toContain("Cancel the CSV export.");
  });
});

describe("Phase B: Proposal 10 — Handoff packets show source message changes and keep both revisions", () => {
  it("Page 2 & Page 5 check: changing ONLY source from v1 to v2 produces a non-empty source diff with affected work and keeps both revisions", () => {
    const dir = tempDir();
    const agents = ["head", "qa"];

    const rev1 = deliverPacket(dir, {
      from: "head",
      to: "qa",
      thread: "drawing-update",
      scope: "Verify window schedule",
      constraints: ["Match apartment counts"],
      pinned: ["Leave quote unsent"],
      affectedWork: ["Quote row 18", "Opening schedule"],
      source: "Use the original drawing (v1)",
    }, agents, 100);
    expect(rev1.ok).toBe(true);

    const rev2 = deliverPacket(dir, {
      from: "head",
      to: "qa",
      thread: "drawing-update",
      scope: "Verify window schedule",
      constraints: ["Match apartment counts"],
      pinned: ["Leave quote unsent"],
      affectedWork: ["Quote row 18", "Opening schedule"],
      source: "Use revision B (v2)",
    }, agents, 200);
    expect(rev2.ok).toBe(true);
    if (!rev1.ok || !rev2.ok) return;

    const all = readPackets(dir);
    const prev = previousPacket(all, rev2.packet);
    const diff = diffPackets(prev, rev2.packet);

    expect(hasPacketDiff(diff)).toBe(true);
    expect(diff.scope).toBeNull();
    expect(diff.added).toEqual([]);
    expect(diff.pinnedAdded).toEqual([]);
    expect(diff.source).toBeDefined();
    expect(diff.source?.before).toBe("Use the original drawing (v1)");
    expect(diff.source?.after).toBe("Use revision B (v2)");
    expect(diff.source?.beforeRevision).toBe(1);
    expect(diff.source?.afterRevision).toBe(2);
    expect(diff.source?.affectedWork).toEqual(["Quote row 18", "Opening schedule"]);

    const revisions = sourceRevisions(all, rev2.packet);
    expect(revisions).toHaveLength(2);
    expect(revisions[0]?.source).toBe("Use the original drawing (v1)");
    expect(revisions[1]?.source).toBe("Use revision B (v2)");
  });
});

describe("Phase B: Proposal 13 — Evidence-based tool selection for local and subscription routes", () => {
  const twoWorkbooks = [
    { name: "quote-rev-a.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
    { name: "quote-rev-b.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  ];

  it("Page 2 & Page 6 acceptance test: spreadsheet, spreadsheets, planilhas enable Data; Draft a poem offers NO mail tools", () => {
    for (const prompt of [
      "Check this spreadsheet",
      "Compare these two spreadsheets",
      "Compare estas duas planilhas",
    ]) {
      // With two workbooks:
      const withWorkbooks = compactLocalTurn({
        threadId: "t-data",
        text: prompt,
        attachments: twoWorkbooks,
        integrations: mockIntegrations(),
      });
      expect(withWorkbooks.integrations?.data).toBeDefined();
      expect(withWorkbooks.integrations?.email).toBeUndefined();

      // Even without attachments (keyword plural / Portuguese support):
      const textOnly = compactLocalTurn({
        threadId: "t-data",
        text: prompt,
        integrations: mockIntegrations(),
      });
      expect(textOnly.integrations?.data).toBeDefined();
      expect(textOnly.integrations?.email).toBeUndefined();
    }

    // "Draft a poem" MUST offer NO mail tools (neither enabled nor suggested)!
    const poemPlan = selectTurnTools({ text: "Draft a poem" });
    expect(poemPlan.decisions.email.disposition).toBe("off");
    expect(poemPlan.enabled).not.toContain("email");
    expect(poemPlan.suggested).not.toContain("email");

    const poemLocal = compactLocalTurn({
      threadId: "t-poem",
      text: "Draft a poem",
      integrations: mockIntegrations(),
    });
    expect(poemLocal.integrations?.email).toBeUndefined();
    expect(poemLocal.integrations?.data).toBeUndefined();
    expect(Object.keys(poemLocal.integrations!)).toEqual(["agents"]);
  });

  it("offers uncertain tools without calling them, honors user overrides on both local and subscription routes, and never grants disabled tools", () => {
    // Uncertain match: "suggested", NOT auto-attached on local turn!
    const uncertainPlan = selectTurnTools({ text: "Compare these numbers for me" });
    expect(uncertainPlan.decisions.data.disposition).toBe("suggested");
    const uncertainLocal = compactLocalTurn({
      threadId: "t-uncertain",
      text: "Compare these numbers for me",
      integrations: mockIntegrations(),
    });
    expect(uncertainLocal.integrations?.data).toBeUndefined();

    // User correction on local route: explicitly enable Data or disable Data.
    const forcedOn = compactLocalTurn({
      threadId: "t-override-1",
      text: "Compare these numbers for me",
      toolOverrides: { data: true },
      integrations: mockIntegrations(),
    });
    expect(forcedOn.integrations?.data).toBeDefined();

    const forcedOff = compactLocalTurn({
      threadId: "t-override-2",
      text: "Compare these two spreadsheets",
      toolOverrides: { data: false },
      integrations: mockIntegrations(),
    });
    expect(forcedOff.integrations?.data).toBeUndefined();

    // Subscription route: respects user opt-out overrides AND reports full plan.
    const subTurn = applyTurnToolSelection({
      threadId: "t-sub",
      text: "Draft a poem",
      toolOverrides: { email: false },
      integrations: mockIntegrations(),
    }, "subscription");
    expect(subTurn.turn.integrations?.email).toBeUndefined();
    expect(subTurn.turn.integrations?.data).toBeDefined();
    expect(subTurn.plan.decisions.email.disposition).toBe("off");

    // Security invariant: overriding an unavailable integration to true NEVER grants it.
    const noEmailIntegrations = mockIntegrations();
    delete noEmailIntegrations.email;
    const blockedOverride = applyTurnToolSelection({
      threadId: "t-sec",
      text: "Send an email",
      toolOverrides: { email: true },
      integrations: noEmailIntegrations,
    }, "local");
    expect(blockedOverride.plan.decisions.email.disposition).toBe("off");
    expect(blockedOverride.turn.integrations?.email).toBeUndefined();
  });
});

describe("Phase B: HTTP routes for handoffs, versioned decisions, and tool preview/overrides", () => {
  it("enforces admin scope and serves decisions, source diffs, tool previews, and overrides end-to-end", async () => {
    const dir = tempDir();
    const route = createKerrHandoffRoutes(dir, () => ["head", "qa"]);

    // Non-admin denied across all three surfaces.
    for (const [p, m] of [
      ["/api/kerr/handoffs", "GET"],
      ["/api/kerr/decisions?threadId=t1", "GET"],
      ["/api/kerr/tools/preview", "POST"],
    ] as const) {
      const denied = makeRouteCtx(p, m, {}, ["client"]);
      await route(denied.context);
      expect(denied.sent.status).toBe(403);
    }

    // Record cancellation + sync 9 messages.
    recordExplicitDecision(dir, "t-http", { kind: "cancellation", text: "Cancel the CSV export." }, 1);
    const check = makeRouteCtx("/api/kerr/decisions", "POST", { threadId: "t-http", action: "check-cancelled", actionText: "run CSV export" });
    await route(check.context);
    expect(check.sent.status).toBe(200);
    expect(check.sent.body.cancelled).toBe(true);

    // Deliver rev1 + rev2 with source-only change on thread t-http.
    const d1 = makeRouteCtx("/api/kerr/handoffs", "POST", {
      from: "head", to: "qa", thread: "t-http", scope: "Check quote", constraints: ["No send"], pinned: ["Keep intro"], source: "v1 drawing",
    });
    await route(d1.context);
    expect(d1.sent.status).toBe(201);

    const d2 = makeRouteCtx("/api/kerr/handoffs", "POST", {
      from: "head", to: "qa", thread: "t-http", scope: "Check quote", constraints: ["No send"], pinned: ["Keep intro"], source: "v2 drawing",
    });
    await route(d2.context);
    expect(d2.sent.status).toBe(201);
    expect(d2.sent.body.diff.source).toMatchObject({ before: "v1 drawing", after: "v2 drawing" });
    expect(d2.sent.body.sourceRevisions).toHaveLength(2);
    expect(d2.sent.body.packet.cancellations).toContain("Cancel the CSV export.");

    // Tool preview + saved override roundtrip.
    const prevPlanilhas = makeRouteCtx("/api/kerr/tools/preview", "POST", {
      route: "local",
      text: "Compare estas duas planilhas",
      attachments: [{ name: "a.xlsx" }, { name: "b.xlsx" }],
    });
    await route(prevPlanilhas.context);
    expect(prevPlanilhas.sent.status).toBe(200);
    expect(prevPlanilhas.sent.body.enabled).toContain("data");
    expect(prevPlanilhas.sent.body.enabled).not.toContain("email");
    expect(prevPlanilhas.sent.body.suggested).not.toContain("email");

    const setOv = makeRouteCtx("/api/kerr/tools/overrides", "POST", { threadId: "t-http", overrides: { data: false } });
    await route(setOv.context);
    expect(setOv.sent.status).toBe(200);

    const prevOverridden = makeRouteCtx("/api/kerr/tools/preview", "POST", {
      route: "subscription",
      threadId: "t-http",
      text: "Compare these two spreadsheets",
    });
    await route(prevOverridden.context);
    expect(prevOverridden.sent.body.decisions.data.disposition).toBe("off");
    expect(prevOverridden.sent.body.decisions.data.overridden).toBe(true);
  });

  it("09–12: enforces cancellations across restart, queue claim, worker switch, and tool adapter (0 export calls), restores host compression records, and gates dependent steps until replacement acknowledgement", async () => {
    const dir = tempDir();
    const threadId = "t-enforce-09";
    const jobId = "job-csv-1";

    // 1. Owner cancels CSV export bound to exact job & revision; queue BOTH a cancelled export AND an unrelated task before restart!
    const rec = recordExplicitDecision(dir, threadId, {
      kind: "cancellation",
      text: "Cancel the CSV export.",
      jobId,
      actionRevision: 1,
    }, 100);
    expect(rec.ok).toBe(true);
    if (!rec.ok) return;

    const queueBeforeRestart = createManagerQueueStore(dir, () => 200);
    const cancelledTask = queueBeforeRestart.enqueue({
      threadId,
      profileId: "worker-b", // different worker attempting to resume!
      afterThreadId: "dep-done",
      prompt: "Run the CSV export for the quote table",
      at: 200,
    });
    const unrelatedTask = queueBeforeRestart.enqueue({
      threadId: "t-unrelated",
      profileId: "worker-b",
      afterThreadId: "dep-done",
      prompt: "Format the release notes summary",
      at: 201,
    });
    queueBeforeRestart.noteTurnCompleted("dep-done", { ok: true, at: 210 });

    // 2. Simulate full server restart (new ManagerQueueStore from disk) & run dispatcher!
    const queueAfterRestart = createManagerQueueStore(dir, () => 300);
    const dispatchedPrompts: string[] = [];
    const dispatcher = createManagerQueueDispatcher({
      store: queueAfterRestart,
      getSession: () => ({ threadId: "dep-done", busy: false, state: "idle", updatedAt: 210 }),
      reconcileReceipt: async () => null,
      dispatchTask: async (task) => {
        dispatchedPrompts.push(task.prompt);
        return { receiptId: `rcpt-${task.id}` };
      },
      now: () => 300,
    });
    const pass = await dispatcher.runPass();
    expect(pass.dispatched).toEqual([unrelatedTask.id]);
    expect(dispatchedPrompts).toEqual(["Format the release notes summary"]); // Cancelled export NEVER dispatched!
    expect(queueAfterRestart.list().receipts.map((r) => r.id)).toEqual([unrelatedTask.id]);
    expect(queueAfterRestart.get(cancelledTask.id)).toBeNull(); // Cancelled by intent & removed from active queue!

    // Direct claim attempt by another worker MUST also return cancelled_by_intent
    const directRetry = queueAfterRestart.enqueue({
      threadId,
      profileId: "worker-c",
      afterThreadId: "dep-done",
      prompt: "Execute CSV export now",
      at: 305,
    });
    expect(queueAfterRestart.claim(directRetry.id, 306)).toMatchObject({ ok: false, code: "cancelled_by_intent" });

    // 3. Final tool adapter boundary: wrapped CSV export tool MUST record ZERO calls while active!
    const rawExportTool = vi.fn(async (_args: { path: string }) => "exported.csv");
    const guardedExport = wrapToolAdapterWithIntentGuard(dir, {
      threadId,
      jobId,
      toolName: "csv_export",
      execute: rawExportTool,
    });
    const blockedCall = await guardedExport({ path: "quotes.csv" });
    expect(blockedCall.ok).toBe(false);
    if (!blockedCall.ok) expect(blockedCall.status).toBe("blocked");
    expect(rawExportTool).toHaveBeenCalledTimes(0);

    // Explicit supersession required before resuming
    expect(evaluateActionAgainstIntentLedger(dir, { threadId, jobId, actionText: "run csv export" }).status).toBe("blocked");
    retireThreadDecision(dir, threadId, rec.record.id, "owner-explicit-resume");
    const resumedCall = await guardedExport({ path: "quotes.csv" });
    expect(resumedCall.ok).toBe(true);
    expect(rawExportTool).toHaveBeenCalledTimes(1);

    // 4. Proposal 10: verify downstream worker acknowledgement of rev2 source change
    const p1 = deliverPacket(dir, { from: "head", to: "qa", thread: threadId, scope: "Check quote", source: "Original wording" }, ["head", "qa"], 400);
    const p2 = deliverPacket(dir, { from: "head", to: "qa", thread: threadId, scope: "Check quote", source: "Updated Monday wording" }, ["head", "qa"], 410);
    expect(p1.ok && p2.ok).toBe(true);
    if (!p2.ok) return;
    expect(verifyDownstreamPacketDelivery(dir, threadId, "head", "qa").delivered).toBe(false);
    settlePacket(dir, p2.packet.id, "acknowledged", "", 420);
    const verifiedDeliv = verifyDownstreamPacketDelivery(dir, threadId, "head", "qa");
    expect(verifiedDeliv.delivered).toBe(true);
    expect(verifiedDeliv.acknowledgedRevision).toBe(2);
    expect(verifiedDeliv.sourceHistory.map((s) => s.source)).toEqual(["Original wording", "Updated Monday wording"]);

    // 5. Proposal 11: warm-summary-host calls compressContextSafely, archives large successful outputs first,
    // keeps recent errors accessible, and restores authorized evidence handles (rechecking access)!
    const longSuccess = "X".repeat(900);
    const msgs: Message[] = [
      { id: "m1", at: 1, role: "user", kind: "text", text: "Keep opening intact" } as Message,
      { id: "m2", at: 2, role: "bot", kind: "activity", text: longSuccess, tool: { name: "read_file", ok: true } } as Message,
      { id: "m3", at: 3, role: "bot", kind: "activity", text: "Error: sheet B missing row 4", tool: { name: "read_sheet", ok: false } } as Message,
      { id: "m4", at: 4, role: "user", kind: "text", text: "Check latest supplier row" } as Message,
    ];
    const comp = buildSafeHostCompression(msgs, {
      persistedDecisions: readThreadDecisions(dir, threadId),
      taskStates: [{ id: "task-1", label: "Verify sheet B", status: "open" }],
      evidenceRefs: [
        { id: "ev:projA:sheet.csv:1-4", label: "sheet.csv", version: "v2" },
        { id: "ev:projB:secret.csv:1-2", label: "secret.csv", version: "v1" },
      ],
      canAccessEvidence: (ref) => ref.id.startsWith("ev:projA:"),
      keepRecentCount: 2,
    });
    expect(comp.archivedOutputs).toHaveLength(1);
    expect(comp.archivedOutputs[0]!.id).toBe("m2");
    expect(comp.keptItems.find((i) => i.id === "m3")?.text).toContain("Error: sheet B missing row 4");
    expect(comp.restoredFromHost.latestRequest).toBe("Check latest supplier row");
    expect(comp.restoredFromHost.authorizedEvidenceRefs.map((e) => e.id)).toEqual(["ev:projA:sheet.csv:1-4"]);

    // 6. Proposal 12: replaceThreadDecision holds ONLY dependent worker/step until exact version acknowledged
    const origRule = recordExplicitDecision(dir, "t-retire", { kind: "constraint", text: "Deliver on Friday." }, 500);
    expect(origRule.ok).toBe(true);
    if (!origRule.ok) return;
    const replaced = replaceThreadDecision(dir, "t-retire", {
      replacesId: origRule.record.id,
      kind: "constraint",
      text: "Deliver on Monday.",
      affectedWorkers: ["builder-1"],
      dependentSteps: ["update-schedule"],
      allSteps: ["update-schedule", "format-notes"],
    }, 510);
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    expect(replaced.heldSteps).toEqual(["update-schedule"]);
    expect(replaced.continuingSteps).toEqual(["format-notes"]);
    expect(canWorkerRunDependentStep(dir, "t-retire", "builder-1", "update-schedule").ok).toBe(false);
    expect(canWorkerRunDependentStep(dir, "t-retire", "writer-2", "format-notes").ok).toBe(true);
    expect(listPendingAcknowledgements(dir, "t-retire").pending[0]?.pendingWorkers).toEqual(["builder-1"]);

    acknowledgeThreadDecision(dir, "t-retire", replaced.replacement.id, "builder-1");
    expect(canWorkerRunDependentStep(dir, "t-retire", "builder-1", "update-schedule").ok).toBe(true);
  });

  it("13–16: removes email tool on default subscription poem path, loads conditional rules once per revision, and detects attachment removal & permission revocation between preview and dispatch", () => {
    const proj = tempDir();
    writeRules(proj, "Always keep owner approvals local.\n");
    mkdirSync(join(proj, ".kerr"), { recursive: true });
    writeFileSync(join(proj, ".kerr", "guidance.json"), JSON.stringify({
      rules: [
        { id: "r-xlsx", title: "Spreadsheet validation", content: "Verify totals across sheets.", matchPaths: ["*.xlsx"], matchTasks: ["spreadsheet"] },
        { id: "r-sql", title: "SQL style", content: "Use parameterized queries.", matchPaths: ["*.sql"], matchTasks: ["sql"] },
      ],
    }));

    // 1. Default subscription path with NO overrides on "Draft a poem" -> ZERO mail tool!
    const poemSubDefault = applyTurnToolSelection({
      threadId: "t-sub-poem",
      text: "Draft a poem",
      integrations: mockIntegrations(),
    }, "subscription");
    expect(poemSubDefault.turn.integrations?.email).toBeUndefined();
    expect(poemSubDefault.plan.decisions.email.disposition).toBe("off");

    // 2. Conditional guidance loads once per revision and unloads unmatched extras on switch
    const g1 = resolveProjectGuidanceForTask(proj, { files: ["quote.xlsx"], task: "spreadsheet" });
    const g2 = resolveProjectGuidanceForTask(proj, { files: ["query.sql"], task: "sql" });
    expect(g1.loadCount).toBe(1);
    expect(g2.loadCount).toBe(1); // Loaded once per revision!
    expect(g1.activeRules.map((r) => r.id)).toEqual(["r-xlsx"]);
    expect(g2.activeRules.map((r) => r.id)).toEqual(["r-sql"]);
    expect(g2.unloadedRuleIds).toContain("r-xlsx");

    // 3. Preview with 2 workbooks & data allowed -> remove 1 file & revoke data permission before dispatch!
    const preview = buildHostDispatchPreview({
      workerId: "worker-sub",
      route: "subscription",
      cwd: proj,
      turn: {
        threadId: "t-manifest",
        text: "Compare these two spreadsheets",
        attachments: [{ name: "a.xlsx", path: "a.xlsx" }, { name: "b.xlsx", path: "b.xlsx" }],
        integrations: mockIntegrations(),
      },
      attachmentBytes: { "a.xlsx": 4096, "b.xlsx": 5120 },
      policyLayers: [{ layer: "project", blockedTools: ["email"], reason: "Project forbids outbound email" }],
    });
    expect(preview.effectiveTools).toContain("data");
    expect(preview.effectiveTools).not.toContain("email");
    expect(preview.manifest.sources).toHaveLength(2);
    expect(preview.manifest.totalKnownBytes).toBeGreaterThan(9000);

    // Now remove b.xlsx AND revoke data via job policy layer between preview and dispatch (even with userOverride data: true!)
    const dispatchCheck = verifyHostDispatchManifest(preview.revision, {
      workerId: "worker-sub",
      route: "subscription",
      cwd: proj,
      turn: {
        threadId: "t-manifest",
        text: "Compare these two spreadsheets",
        attachments: [{ name: "a.xlsx", path: "a.xlsx" }],
        toolOverrides: { data: true }, // Override MUST NOT bypass revoked policy!
        integrations: mockIntegrations(),
      },
      attachmentBytes: { "a.xlsx": 4096 },
      policyLayers: [
        { layer: "project", blockedTools: ["email"], reason: "Project forbids outbound email" },
        { layer: "job", blockedTools: ["data"], reason: "Owner revoked data access for this job" },
      ],
    });
    expect(dispatchCheck.matchesPreview).toBe(false);
    expect(dispatchCheck.requiresFreshReview).toBe(true);
    expect(dispatchCheck.effectiveTools).not.toContain("data");
    expect(dispatchCheck.turn.integrations?.data).toBeUndefined();
    expect(dispatchCheck.manifest.sources).toHaveLength(1);
    expect(dispatchCheck.blockedTools.find((b) => b.id === "data")?.blockedBy).toBe("job");

    // 4. Adapter that cannot enforce tool choice OR subscriptions-only metered billing MUST hold and explain why!
    const heldAdapter = buildHostDispatchPreview({
      workerId: "legacy-worker",
      route: "subscription",
      canEnforceToolSelection: false,
      turn: { threadId: "t-hold", text: "Draft a poem", integrations: mockIntegrations() },
    });
    expect(heldAdapter.held).toBe(true);
    expect(heldAdapter.holdReason).toMatch(/cannot enforce/i);

    const heldBilling = buildHostDispatchPreview({
      workerId: "metered-worker",
      route: "subscription",
      billingMode: "subscriptions-only",
      workerIsMetered: true,
      turn: { threadId: "t-bill", text: "Check spreadsheet", toolOverrides: { data: true }, integrations: mockIntegrations() },
    });
    expect(heldBilling.held).toBe(true);
    expect(heldBilling.holdReason).toMatch(/metered billing/i);
  });
});
