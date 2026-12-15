import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { evaluateQueuedTask } from "../../shared/manager-queue.ts";
import { createManagerQueueDispatcher, createManagerQueueStore } from "./manager-queue.ts";
import { createKerrManagerQueueRoutes, KERR_MANAGER_QUEUE_PATH } from "../routes/kerr-manager-queue.ts";
import type { RouteContext } from "../routes/pass.ts";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kerr-mq-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function routeReq(path: string, method: string, body?: unknown, scopes: string[] = ["admin"]) {
  const sent: { status: number; body: unknown }[] = [];
  const context = {
    path,
    method,
    url: new URL(`http://127.0.0.1${path}`),
    req: {} as IncomingMessage,
    res: { setHeader() {} } as unknown as ServerResponse,
    auth: { kind: "loopback", scopes } as RouteContext["auth"],
    readBody: async () => body,
    json: (_res: ServerResponse, status: number, payload: unknown) => {
      sent.push({ status, body: payload });
    },
  } as unknown as RouteContext;
  return { context, sent };
}

describe("server-backed manager queue", () => {
  it("defaults to after-success, retains tasks across failed sends and restarts, and records one receipt per accepted action", () => {
    const dir = tempDir();
    let clock = 1_000;
    const store1 = createManagerQueueStore(dir, () => clock);

    const task = store1.enqueue({
      threadId: "t-follow",
      profileId: "bot-1",
      afterThreadId: "t-dep",
      prompt: "Run follow-up build",
      afterBaselineAt: 1_000,
    });
    expect(task.trigger).toBe("after-success");
    expect(task.status).toBe("queued");
    expect(task.sendId).toMatch(/^[A-Za-z0-9_-]{16,80}$/);

    // Attempt 1: claimed, then send is rejected -> stays queued on disk with error preserved.
    clock = 2_000;
    const claim1 = store1.claim(task.id, clock);
    expect(claim1.ok).toBe(true);
    store1.recordFailure(task.id, "503 upstream unavailable", { now: clock });
    expect(store1.list().tasks).toHaveLength(1);
    expect(store1.list().tasks[0]).toMatchObject({
      id: task.id,
      status: "queued",
      attempts: 1,
      lastError: "503 upstream unavailable",
    });

    // Simulate crash mid-dispatch followed by server restart.
    clock = 3_000;
    const claim2 = store1.claim(task.id, clock);
    expect(claim2.ok).toBe(true);
    const storeAfterRestart = createManagerQueueStore(dir, () => clock + 100);
    const recovered = storeAfterRestart.list().tasks;
    expect(recovered).toHaveLength(1);
    expect(recovered[0]).toMatchObject({ id: task.id, status: "queued", sendId: task.sendId });

    // Reconnect #1: claim, accept, acknowledge -> exactly one receipt.
    const claim3 = storeAfterRestart.claim(task.id, clock + 200);
    expect(claim3.ok).toBe(true);
    storeAfterRestart.acknowledge(task.id, "msg-receipt-1", clock + 250);
    expect(storeAfterRestart.list().tasks).toHaveLength(0);
    expect(storeAfterRestart.list().receipts).toHaveLength(1);
    expect(storeAfterRestart.list().receipts[0]).toMatchObject({
      id: task.id,
      status: "dispatched",
      receiptId: "msg-receipt-1",
    });

    // Reconnect #2: cannot re-claim an already dispatched task; duplicate ack keeps one receipt.
    const claim4 = storeAfterRestart.claim(task.id, clock + 500);
    expect(claim4).toMatchObject({ ok: false, code: "already_dispatched" });
    storeAfterRestart.acknowledge(task.id, "msg-receipt-1", clock + 600);
    expect(storeAfterRestart.list().receipts).toHaveLength(1);
  });

  it("persists failed prerequisite turn outcomes across restarts so after-success stays paused", () => {
    const dir = tempDir();
    const store1 = createManagerQueueStore(dir, () => 1_000);
    const task = store1.enqueue({
      threadId: "t-follow",
      profileId: "bot-1",
      afterThreadId: "t-dep",
      prompt: "Ship after green",
      afterBaselineAt: 1_000,
    });
    store1.noteTurnCompleted("t-dep", { turnId: "turn-9", ok: false, at: 2_000, stopReason: "exit 1" });

    // After restart, even if the UI session briefly looks idle, server outcome proves the prerequisite failed.
    const store2 = createManagerQueueStore(dir, () => 3_000);
    const snap = store2.list();
    const verdict = evaluateQueuedTask(
      task,
      { threadId: "t-dep", state: "idle", updatedAt: 2_000 },
      snap.outcomes["t-dep"],
      undefined,
      3_000,
    );
    expect(verdict.action).toBe("pause");
    expect(verdict.reason).toMatch(/failed/i);
  });

  it("allows cleanup after any outcome only when explicitly selected", () => {
    const dir = tempDir();
    const store = createManagerQueueStore(dir, () => 1_000);
    const cleanup = store.enqueue({
      threadId: "t-clean",
      profileId: "bot-1",
      afterThreadId: "t-dep",
      prompt: "Clean temp dir",
      trigger: "after-any",
      afterBaselineAt: 1_000,
    });

    // Missing or waiting prerequisites still never fire even for after-any.
    expect(evaluateQueuedTask(cleanup, undefined, undefined, undefined, 2_000).action).toBe("pause");
    expect(evaluateQueuedTask(cleanup, { threadId: "t-dep", state: "needs-you", updatedAt: 2_000 }, undefined, undefined, 2_000).action).toBe("wait");

    // Failed prerequisite fires when after-any was explicitly selected.
    expect(evaluateQueuedTask(cleanup, { threadId: "t-dep", state: "failed", updatedAt: 2_000 }, undefined, undefined, 2_000).action).toBe("dispatch");
  });

  it("exposes admin-gated HTTP routes for enqueue, claim, fail, ack, and cancel", async () => {
    const dir = tempDir();
    const store = createManagerQueueStore(dir);
    const route = createKerrManagerQueueRoutes({ store });

    const forbidden = routeReq(KERR_MANAGER_QUEUE_PATH, "GET", undefined, ["read"]);
    await route(forbidden.context);
    expect(forbidden.sent[0]!.status).toBe(403);

    const created = routeReq(KERR_MANAGER_QUEUE_PATH, "POST", {
      threadId: "t2",
      profileId: "b1",
      afterThreadId: "t1",
      prompt: "Follow up",
    });
    await route(created.context);
    expect(created.sent[0]!.status).toBe(200);
    const id = (created.sent[0]!.body as { task: { id: string } }).task.id;

    const claimed = routeReq(`${KERR_MANAGER_QUEUE_PATH}/${id}/claim`, "POST", {});
    await route(claimed.context);
    expect(claimed.sent[0]!.status).toBe(200);

    const failed = routeReq(`${KERR_MANAGER_QUEUE_PATH}/${id}/fail`, "POST", { error: "rejected" });
    await route(failed.context);
    expect(failed.sent[0]!.status).toBe(200);

    const listed = routeReq(KERR_MANAGER_QUEUE_PATH, "GET");
    await route(listed.context);
    expect((listed.sent[0]!.body as { tasks: Array<{ id: string; lastError: string }> }).tasks[0]).toMatchObject({
      id,
      lastError: "rejected",
    });

    const cancelled = routeReq(`${KERR_MANAGER_QUEUE_PATH}/${id}`, "DELETE");
    await route(cancelled.context);
    expect(cancelled.sent[0]!.status).toBe(200);
  });

  it("1.3 & 1.4: refuses bare idle without outcome, binds to named attempt, dispatches on server, and reconciles interrupted claimant without duplicates", async () => {
    const dir = tempDir();
    let clock = 1_000;
    const store = createManagerQueueStore(dir, () => clock);

    const task = store.enqueue({
      id: "q-bound",
      threadId: "t-follow",
      profileId: "bot-1",
      afterThreadId: "t-dep",
      afterAttemptId: "turn-target",
      prompt: "Deploy verified build",
      afterBaselineAt: 1_000,
    });

    // Bare idle with newer timestamp and NO explicit terminal outcome MUST wait!
    expect(evaluateQueuedTask(task, { threadId: "t-dep", state: "idle", updatedAt: 2_500 }, undefined, [], 3_000).action).toBe("wait");

    // Different attempt settling does NOT release a task bound to "turn-target".
    expect(evaluateQueuedTask(
      task,
      { threadId: "t-dep", state: "idle", updatedAt: 2_500 },
      { turnId: "turn-other", ok: true, at: 2_500 },
      [],
      3_000,
    ).action).toBe("wait");

    // Two claimants race: claimant 1 is interrupted AFTER host accepts message but BEFORE ack!
    const acceptedOnHost = new Map<string, string>();
    let sendCount = 0;

    // Step A: Claimant 1 claims, host accepts sendId -> receipt "msg-orig-1", but claimant 1 crashes before ack.
    clock = 5_000;
    const claim1 = store.claim(task.id, clock);
    expect(claim1.ok).toBe(true);
    if (!claim1.ok) return;
    sendCount += 1;
    acceptedOnHost.set(claim1.task.sendId, "msg-orig-1");

    // Step B: Lease expires -> server-owned dispatcher runs on restart / terminal outcome!
    clock = 40_000;
    const dispatcher = createManagerQueueDispatcher({
      store,
      getSession: (tid) => (tid === "t-dep" ? { threadId: "t-dep", state: "idle", updatedAt: 4_000 } : undefined),
      reconcileReceipt: async (t) => acceptedOnHost.get(t.sendId) ?? null,
      dispatchTask: async (t) => {
        sendCount += 1;
        const id = `msg-dup-${sendCount}`;
        acceptedOnHost.set(t.sendId, id);
        return { receiptId: id };
      },
      now: () => clock,
    });

    const pass = await dispatcher.onTurnCompleted("t-dep", { turnId: "turn-target", ok: true, at: 4_000 });
    expect(pass.reconciled).toEqual(["q-bound"]);
    expect(pass.dispatched).toEqual([]);
    expect(sendCount).toBe(1); // ZERO duplicate sends!
    expect(store.list().receipts).toHaveLength(1);
    expect(store.list().receipts[0]!.receiptId).toBe("msg-orig-1");

    // Fencing check on a second task: expired claimant 1 cannot ack or fail after claimant 2 took over.
    const t2 = store.enqueue({
      id: "q-fence",
      threadId: "t-follow",
      profileId: "bot-1",
      afterThreadId: "t-dep",
      prompt: "Fence check",
      afterBaselineAt: 1_000,
    });
    const c1 = store.claim(t2.id, 50_000);
    expect(c1.ok).toBe(true);
    if (!c1.ok) return;
    const c2 = store.claim(t2.id, 90_000); // lease expired; claimant 2 claims
    expect(c2.ok).toBe(true);
    if (!c2.ok) return;
    const staleAck = store.acknowledge(t2.id, "stale-receipt", 91_000, c1.claimToken);
    expect(staleAck).toMatchObject({ ok: false, code: "stale_claim" });
    const validAck = store.acknowledge(t2.id, "valid-receipt", 92_000, c2.claimToken);
    expect(validAck.ok).toBe(true);
    expect(store.get(t2.id)?.receiptId).toBe("valid-receipt");
  });
});
