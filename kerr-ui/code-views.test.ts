import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hashWorkspacePaths } from "../server/kerr/content-hash";
import {
  beginSpecAttempt, computeOutputVersion, emptySpec, evaluateQueuedTask, evaluateSpecTurnSettlement, extractSpec,
  groupOf, hookPrompt, invalidateSpecOnOutputChange, nextTask, recordSpecHumanReview, relTime, runManagerQueuePass,
  stageOf, todoProgress,
  type ManagerQueueApi, type QueuedTask, type SpecPlan, type SpecRowLike,
} from "./code-views";

const plan: SpecPlan = { title: "Pins", requirements: "r", design: "d", tasks: [
  { id: "a", title: "Storage" }, { id: "b", title: "Button", dependsOn: ["a"] }, { id: "c", title: "Filter", dependsOn: ["b"] },
] };

describe("spec flow", () => {
  it("pulls the spec out of a reply", () => {
    const reply = "Sure, here it is.\n\n# Pins\n\n## Requirements\nx\n\n## Design\ny\n\n## Tasks\n- id: a\n  title: t";
    expect(extractSpec(reply)?.startsWith("# Pins")).toBe(true);
    expect(extractSpec("no spec here")).toBeNull();
  });
  it("walks tasks in dependency order and moves through the stages", () => {
    expect(nextTask(plan, [])?.id).toBe("a");
    expect(nextTask(plan, ["a"])?.id).toBe("b");
    expect(nextTask(plan, ["a", "b", "c"])).toBeNull();
    const s = emptySpec();
    expect(stageOf(s)).toBe("requirements");
    expect(stageOf({ ...s, plan })).toBe("design");
    expect(stageOf({ ...s, plan, approved: true })).toBe("tasks");
    expect(stageOf({ ...s, plan, approved: true, done: ["a", "b", "c"] })).toBe("verify");
    // Bare historical `verified: true` without matching host check evidence MUST stay in "verify".
    expect(stageOf({ ...s, plan, approved: true, done: ["a", "b", "c"], verified: true })).toBe("verify");
    // Only a matching host-issued passing verification record unlocks manual "ship".
    expect(stageOf({
      ...s,
      plan,
      approved: true,
      done: ["a", "b", "c"],
      verified: true,
      verifiedVersion: "cp:1111aaaa|diff:main:1:1:0",
      verification: {
        status: "ready-for-review",
        detail: "Passed",
        attemptId: "att-1",
        turnId: "turn-1",
        outputVersion: "cp:1111aaaa|diff:main:1:1:0",
        checkedAt: 100,
        requiredCheckIds: ["tsc"],
        checks: [{
          checkId: "tsc",
          label: "tsc --noEmit",
          jobId: "job-1",
          taskId: "verify",
          attemptId: "att-1",
          turnId: "turn-1",
          outputDigest: "cp:1111aaaa|diff:main:1:1:0",
          checkedAt: 100,
          status: "passed",
          exitCode: 0,
          issuedBy: "host",
        }],
      },
    })).toBe("ship");
  });
  it("folds enabled hooks into one follow-up", () => {
    expect(hookPrompt(["tests-after-task", "typecheck-after-task"], "after-task")?.split("\n")).toHaveLength(2);
    expect(hookPrompt(["changelog-before-ship"], "after-task")).toBeNull();
  });

  it("never marks verify passed on a failed turn, permission ask, bare idle, late attempt, or failed verifier", () => {
    const base = { ...emptySpec(), goal: "Ship", plan, approved: true, done: ["a", "b", "c"] };
    const v1 = computeOutputVersion([{ hash: "1111aaaa2222bbbb", at: 100 }], { branch: "main", files: 2, added: 10, removed: 2 });
    const started = beginSpecAttempt(base, { jobId: "job-1", taskId: "verify", rows: [], outputVersion: v1, attemptId: "att-1", now: 100 });

    // 1. Approval / question requested -> Waiting, keeps verify open.
    const askRows: SpecRowLike[] = [{ kind: "ask", id: "ask-1", at: 110, requestId: "r1", summary: "Run pnpm test?", question: false } as unknown as SpecRowLike];
    const waiting = evaluateSpecTurnSettlement({ spec: started, session: { threadId: "job-1", state: "needs-you" }, rows: askRows, outputVersion: v1 });
    expect(waiting.status).toBe("waiting");
    expect(waiting.passed).toBe(false);
    expect(waiting.next.verified).toBe(false);
    expect(waiting.next.current).toBe("verify");
    expect(stageOf(waiting.next)).toBe("verify");

    // 2. Failed turn -> Blocked, never passes.
    const failedRows: SpecRowLike[] = [{ kind: "turn", id: "turn-1", at: 120, ok: false }];
    const failed = evaluateSpecTurnSettlement({ spec: started, session: { threadId: "job-1", state: "failed" }, rows: failedRows, outputVersion: v1 });
    expect(failed.status).toBe("blocked");
    expect(failed.passed).toBe(false);
    expect(failed.next.verified).toBe(false);
    expect(stageOf(failed.next)).toBe("verify");

    // 3. Bare idle without any completed turn -> Unchecked, never passes.
    const bareIdle = evaluateSpecTurnSettlement({ spec: started, session: { threadId: "job-1", state: "idle" }, rows: [], outputVersion: v1 });
    expect(bareIdle.status).toBe("unchecked");
    expect(bareIdle.passed).toBe(false);
    expect(bareIdle.next.verified).toBe(false);
    expect(stageOf(bareIdle.next)).toBe("verify");

    // 4. Late result from an earlier attempt or wrong job -> ignored!
    const lateAttempt = evaluateSpecTurnSettlement({
      spec: started,
      session: { threadId: "job-1", state: "idle" },
      rows: [{ kind: "turn", id: "turn-2", at: 130, ok: true }],
      outputVersion: v1,
      event: { attemptId: "att-0", turnId: "turn-2", ok: true },
    });
    expect(lateAttempt.ignored).toBe("stale-attempt");
    expect(lateAttempt.next.verified).toBe(false);

    // 5. Agent prose claims "Verification passed" while real verifier failed -> Blocked with errors kept visible!
    const falseClaimRows: SpecRowLike[] = [
      { kind: "agent", id: "m1", at: 125, text: "Verification passed! Everything is green." },
      { kind: "turn", id: "turn-3", at: 130, ok: true },
    ];
    const blockedByVerifier = evaluateSpecTurnSettlement({
      spec: started,
      session: { threadId: "job-1", state: "idle" },
      rows: falseClaimRows,
      outputVersion: v1,
      realVerify: { ok: false, status: "failed", command: "tsc --noEmit", errorCount: 1, errors: ["app.ts(1,1): TS2322"] },
    });
    expect(blockedByVerifier.status).toBe("blocked");
    expect(blockedByVerifier.passed).toBe(false);
    expect(blockedByVerifier.next.verified).toBe(false);
    expect(blockedByVerifier.next.verification?.errors).toContain("app.ts(1,1): TS2322");

    // 5b. File read + skipped verifier or missing result or client-forged pass -> Unchecked (never unlocks Ship).
    const readOnlyRows: SpecRowLike[] = [
      { kind: "tool", id: "read-1", at: 124, tool: { id: "read-1", title: "Read file", summary: "app.ts", input: "", done: true, ok: true } },
      { kind: "turn", id: "turn-3b", at: 129, ok: true },
    ];
    const skippedAfterRead = evaluateSpecTurnSettlement({
      spec: started,
      session: { threadId: "job-1", state: "idle" },
      rows: readOnlyRows,
      outputVersion: v1,
      realVerify: { ok: false, status: "skipped", skipped: "No verifier configured", issuedBy: "host" },
    });
    expect(skippedAfterRead.status).toBe("unchecked");
    expect(skippedAfterRead.passed).toBe(false);
    expect(stageOf(skippedAfterRead.next)).toBe("verify");

    const missingResult = evaluateSpecTurnSettlement({
      spec: started,
      session: { threadId: "job-1", state: "idle" },
      rows: readOnlyRows,
      outputVersion: v1,
      realVerify: null,
    });
    expect(missingResult.status).toBe("unchecked");
    expect(missingResult.passed).toBe(false);

    const forgedPass = evaluateSpecTurnSettlement({
      spec: started,
      session: { threadId: "job-1", state: "idle" },
      rows: readOnlyRows,
      outputVersion: v1,
      realVerify: { ok: true, status: "passed", command: "tsc --noEmit", issuedBy: "client", jobId: "job-1", taskId: "verify", attemptId: "att-1", outputDigest: v1 },
    });
    expect(forgedPass.status).toBe("unchecked");
    expect(forgedPass.passed).toBe(false);

    // Human review alone stays at verify and never unlocks Ship.
    const humanOnly = recordSpecHumanReview(base, { reviewer: "Emilio", note: "Looks good", at: 135, outputVersion: v1 });
    expect(stageOf(humanOnly)).toBe("verify");

    // 6. Matching host-issued checks passed -> Ready for review, then same-line-count file edit invalidates to Out of date!
    const passingRows: SpecRowLike[] = [
      { kind: "tool", id: "tool-1", at: 125, tool: { id: "tool-1", title: "Run tests", summary: "ok", input: "", done: true, ok: true } },
      { kind: "turn", id: "turn-4", at: 130, ok: true },
    ];
    const tmp = mkdtempSync(join(tmpdir(), "kerr-hash-"));
    try {
      writeFileSync(join(tmp, "app.ts"), "export const answer = 42;\n");
      const h1 = hashWorkspacePaths(tmp, { planSpec: JSON.stringify(plan) }).digest;
      const v1Hashed = computeOutputVersion([{ hash: "1111aaaa2222bbbb", at: 100 }], { branch: "main", files: 1, added: 1, removed: 0 }, h1);
      const startedHashed = beginSpecAttempt(base, {
        jobId: "job-1",
        taskId: "verify",
        rows: [],
        outputVersion: v1Hashed,
        planDigest: "plan-v1",
        requiredCheckIds: ["tsc"],
        attemptId: "att-h1",
        now: 100,
      });
      const ready = evaluateSpecTurnSettlement({
        spec: startedHashed,
        session: { threadId: "job-1", state: "idle" },
        rows: passingRows,
        outputVersion: v1Hashed,
        realVerify: {
          ok: true,
          status: "passed",
          command: "tsc --noEmit",
          checkId: "tsc",
          jobId: "job-1",
          taskId: "verify",
          attemptId: "att-h1",
          turnId: "turn-4",
          planDigest: "plan-v1",
          outputDigest: v1Hashed,
          environment: "win32-x64",
          exitCode: 0,
          logRef: "verify:tsc:abc123",
          issuedBy: "host",
          errorCount: 0,
          errors: [],
        },
      });
      expect(ready.status).toBe("ready-for-review");
      expect(ready.passed).toBe(true);
      expect(ready.next.verified).toBe(true);
      expect(ready.next.verifiedVersion).toBe(v1Hashed);
      expect(stageOf(ready.next)).toBe("ship");

      // Same line count, same diff stat, different file bytes -> digest changes -> Out of date!
      writeFileSync(join(tmp, "app.ts"), "export const answer = 99;\n");
      const h2 = hashWorkspacePaths(tmp, { planSpec: JSON.stringify(plan) }).digest;
      expect(h2).not.toBe(h1);
      const v2SameLines = computeOutputVersion([{ hash: "1111aaaa2222bbbb", at: 100 }], { branch: "main", files: 1, added: 1, removed: 0 }, h2);
      const stale = invalidateSpecOnOutputChange(ready.next, v2SameLines);
      expect(stale.verified).toBe(false);
      expect(stale.verification?.status).toBe("out-of-date");
      expect(stageOf(stale)).toBe("verify");

      // Adding an untracked output file also changes the digest!
      writeFileSync(join(tmp, "untracked.log"), "generated\n");
      const h3 = hashWorkspacePaths(tmp, { planSpec: JSON.stringify(plan) }).digest;
      expect(h3).not.toBe(h2);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("manager queue acceptance (failure controls, rejected send, restart, and two reconnects)", () => {
  it("produces zero false passes, zero lost tasks, and exactly one receipt per accepted action", async () => {
    const persisted = {
      tasks: [] as QueuedTask[],
      receipts: [] as QueuedTask[],
      outcomes: {} as Record<string, { ok: boolean; at: number }>,
    };
    const fakeApi: ManagerQueueApi = {
      list: async () => ({
        tasks: persisted.tasks.filter((t) => t.status === "queued" || t.status === "paused" || t.status === "dispatching").map((t) => ({ ...t })),
        receipts: persisted.receipts.map((t) => ({ ...t })),
        outcomes: { ...persisted.outcomes },
      }),
      enqueue: async (input) => {
        const task: QueuedTask = {
          id: input.id ?? "q-1",
          threadId: input.threadId,
          profileId: input.profileId,
          afterThreadId: input.afterThreadId,
          prompt: input.prompt,
          at: input.at ?? 100,
          trigger: input.trigger ?? "after-success",
          status: "queued",
          sendId: input.sendId ?? "mq_1234567890abcdef1234",
          afterBaselineAt: input.afterBaselineAt ?? 100,
          attempts: 0,
        };
        persisted.tasks.push(task);
        return { ...task };
      },
      claim: async (id) => {
        const task = persisted.tasks.find((t) => t.id === id);
        if (!task) return { ok: false, code: "not_found" };
        if (task.status === "dispatched") return { ok: false, code: "already_dispatched", task: { ...task } };
        task.status = "dispatching";
        task.attempts += 1;
        return { ok: true, task: { ...task } };
      },
      ack: async (id, receiptId) => {
        const task = persisted.tasks.find((t) => t.id === id)!;
        task.status = "dispatched";
        task.receiptId = receiptId;
        task.acknowledgedAt = 500;
        if (!persisted.receipts.some((r) => r.id === id)) persisted.receipts.push({ ...task });
        return { ok: true, task: { ...task } };
      },
      fail: async (id, error) => {
        const task = persisted.tasks.find((t) => t.id === id)!;
        task.status = "queued";
        task.lastError = error;
        return { ok: true, task: { ...task } };
      },
      pause: async (id, reason) => {
        const task = persisted.tasks.find((t) => t.id === id)!;
        task.status = "paused";
        task.pauseReason = reason;
        return { ok: true, task: { ...task } };
      },
      cancel: async (id) => {
        const task = persisted.tasks.find((t) => t.id === id)!;
        task.status = "cancelled";
        return { ok: true };
      },
    };

    const task = await fakeApi.enqueue({
      id: "q-1",
      threadId: "t-next",
      profileId: "bot-a",
      afterThreadId: "t-dep",
      prompt: "Deploy staging",
      afterBaselineAt: 100,
    });

    // Failure controls: missing, waiting, failed, and bare idle without outcome must NEVER dispatch.
    expect(evaluateQueuedTask(task, undefined, undefined, undefined, 200).action).toBe("pause");
    expect(evaluateQueuedTask(task, { threadId: "t-dep", state: "needs-you", updatedAt: 200 }, undefined, undefined, 200).action).toBe("wait");
    expect(evaluateQueuedTask(task, { threadId: "t-dep", state: "failed", updatedAt: 200 }, undefined, undefined, 200).action).toBe("pause");
    expect(evaluateQueuedTask(task, { threadId: "t-dep", state: "idle", updatedAt: 250 }, undefined, [], 300).action).toBe("wait");

    // Record explicit terminal success outcome for prerequisite before passing.
    persisted.outcomes["t-dep"] = { ok: true, at: 250 };

    // Passing prerequisite + REJECTED send -> task stays on server, zero lost tasks.
    const sentCalls: string[] = [];
    let rejectNext = true;
    const sendWithReceipt = async (_p: string, _t: string, _prompt: string, sendId: string) => {
      sentCalls.push(sendId);
      if (rejectNext) {
        rejectNext = false;
        throw new Error("network rejected");
      }
      return { receiptId: `receipt-for-${sendId}` };
    };

    const pass1 = await runManagerQueuePass({
      sessions: [{ threadId: "t-dep", state: "idle", updatedAt: 250 }],
      queueApi: fakeApi,
      sendWithReceipt,
    });
    expect(pass1.failed).toEqual(["q-1"]);
    expect(pass1.dispatched).toEqual([]);
    expect(pass1.snapshot.tasks).toHaveLength(1);
    expect(pass1.snapshot.tasks[0]!.lastError).toBe("network rejected");

    // Reconnect #1 (after simulated restart): succeeds once with one receipt.
    const pass2 = await runManagerQueuePass({
      sessions: [{ threadId: "t-dep", state: "idle", updatedAt: 250 }],
      queueApi: fakeApi,
      sendWithReceipt,
    });
    expect(pass2.dispatched).toEqual(["q-1"]);
    expect(pass2.snapshot.tasks).toHaveLength(0);
    expect(pass2.snapshot.receipts).toHaveLength(1);
    expect(pass2.snapshot.receipts[0]!.receiptId).toBe(`receipt-for-${task.sendId}`);

    // Reconnect #2: no duplicate sends, still exactly one receipt.
    const pass3 = await runManagerQueuePass({
      sessions: [{ threadId: "t-dep", state: "idle", updatedAt: 250 }],
      queueApi: fakeApi,
      sendWithReceipt,
    });
    expect(pass3.dispatched).toEqual([]);
    expect(pass3.snapshot.receipts).toHaveLength(1);
    expect(sentCalls).toEqual([task.sendId, task.sendId]);
  });
});

describe("helpers", () => {
  it("groups the ten panels into four", () => {
    expect(groupOf("branches")).toBe("review");
    expect(groupOf("atlas")).toBe("context");
  });
  it("formats short times and todo progress", () => {
    expect(relTime(1_000_000, 1_000_000 + 5 * 60_000)).toBe("5m");
    expect(relTime(0, 3 * 3600_000)).toBe("3h");
    expect(todoProgress([{ content: "x", status: "completed" }, { content: "y", status: "in_progress" }])).toEqual({ done: 1, total: 2, now: "y" });
  });
});

describe("shortTitle", async () => {
  const { shortTitle } = await import("./CodeViews");
  it("keeps short first sentences and cuts long ones at a word", () => {
    expect(shortTitle("Fix the updater. Then ship it.")).toBe("Fix the updater");
    const t = shortTitle("Create a file named hello.txt containing the word hi and keep it short please");
    expect(t.endsWith("…")).toBe(true);
    expect(t).not.toMatch(/\sw…$/);
    expect(t.length).toBeLessThanOrEqual(49);
  });
});
