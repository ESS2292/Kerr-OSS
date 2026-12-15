import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RequestAuth } from "../request-auth.ts";
import { createKerrSpecPlanRoutes } from "../routes/kerr-spec-plan.ts";
import type { RouteContext } from "../routes/table.ts";
import { applySpecModePermissionLock, createSpecModeGate } from "./spec-mode-gate.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "kerr-spec-gate-"));
  dirs.push(d);
  return d;
};

function makeCtx(path: string, method: string, body?: unknown) {
  const sent: { status?: number; body?: any } = {};
  const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false });
  const context = {
    req: {} as RouteContext["req"],
    res: res as unknown as RouteContext["res"],
    url: new URL(`http://127.0.0.1${path}`),
    path: new URL(`http://127.0.0.1${path}`).pathname,
    method,
    auth: { kind: "loopback", scopes: ["admin", "client"] } as RequestAuth,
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

describe("spec-mode-gate", () => {
  it("forces manual ask approval mode while Spec Mode is active and restores base mode after explicit approval", () => {
    const gate = createSpecModeGate();
    expect(gate.approvalModeFor("t1", "full")).toBe("full");

    const hold = gate.enable("t1", { project: "/repo", planText: "Step 1: edit index.ts" });
    expect(gate.isActive("t1")).toBe(true);
    expect(gate.approvalModeFor("t1", "full")).toBe("ask");
    expect(gate.approvalModeFor("t1", "auto")).toBe("ask");
    expect(gate.approvalModeFor("t2", "full")).toBe("full");

    const approved = gate.approve("t1", { expectedRevision: hold.revision, expectedDigest: hold.planDigest });
    expect(approved.ok).toBe(true);
    expect(gate.isActive("t1")).toBe(false);
    expect(gate.approvalModeFor("t1", "full")).toBe("full");
  });

  it("blocks auto-approval of edit/write/shell tools while allowing read-only planning tools", () => {
    const lockedWrite = applySpecModePermissionLock(true, {
      effectiveApprovalMode: "full",
      requiresExplicitApproval: false,
      commandAllowed: true,
      toolAllowed: true,
      toolName: "Bash",
      summary: "rm -rf build",
    });
    expect(lockedWrite).toEqual({
      effectiveApprovalMode: "ask",
      requiresExplicitApproval: true,
      commandAllowed: false,
      toolAllowed: false,
    });

    // Read-only planning stays permitted under Spec Mode.
    const allowedRead = applySpecModePermissionLock(true, {
      effectiveApprovalMode: "full",
      requiresExplicitApproval: false,
      commandAllowed: true,
      toolAllowed: true,
      toolName: "Read",
      summary: "Read src/index.ts",
    });
    expect(allowedRead.effectiveApprovalMode).toBe("full");
    expect(allowedRead.toolAllowed).toBe(true);

    const unlocked = applySpecModePermissionLock(false, {
      effectiveApprovalMode: "full",
      requiresExplicitApproval: false,
      commandAllowed: true,
      toolAllowed: true,
    });
    expect(unlocked).toEqual({
      effectiveApprovalMode: "full",
      requiresExplicitApproval: false,
      commandAllowed: true,
      toolAllowed: true,
    });
  });

  it("S4: persists plan hold across restarts, rejects stale approvals, invalidates on edit, and abandons pending mutations on cancel", async () => {
    const dir = tempDir();
    const gate1 = createSpecModeGate(dir);
    const rev1 = gate1.enable("thread-plan", { project: "C:\\repo\\kerr", planText: "1. Update route\n2. Run tests" });
    expect(rev1.revision).toBe(1);
    expect(rev1.decision).toBe("pending");
    expect(gate1.canExecuteMutation("thread-plan").allowed).toBe(false);

    // Simulate server restart: a brand-new gate loaded from disk still holds the thread!
    const gate2 = createSpecModeGate(dir);
    expect(gate2.isActive("thread-plan")).toBe(true);
    expect(gate2.getHold("thread-plan")?.planDigest).toBe(rev1.planDigest);
    expect(gate2.canExecuteMutation("thread-plan").allowed).toBe(false);

    // Editing / replacing the plan bumps revision and invalidates prior digest.
    const rev2 = gate2.updatePlan("thread-plan", { planText: "1. Update route + guard\n2. Run tests" });
    expect(rev2.revision).toBe(2);
    expect(rev2.planDigest).not.toBe(rev1.planDigest);

    // Stale approval for revision 1 or old digest MUST fail with HTTP 409 via the real route!
    const routes = createKerrSpecPlanRoutes({ runner: null, specModeGate: gate2, bots: () => [] });
    const staleRev = makeCtx("/api/kerr/spec-mode", "POST", {
      action: "approve",
      threadId: "thread-plan",
      expectedRevision: 1,
      expectedDigest: rev1.planDigest,
    });
    await routes(staleRev.context);
    expect(staleRev.sent.status).toBe(409);
    expect(gate2.isActive("thread-plan")).toBe(true);

    // Matching approval for revision 2 releases ONLY revision 2.
    const goodApprove = makeCtx("/api/kerr/spec-mode", "POST", {
      action: "approve",
      threadId: "thread-plan",
      expectedRevision: 2,
      expectedDigest: rev2.planDigest,
    });
    await routes(goodApprove.context);
    expect(goodApprove.sent.status).toBe(200);
    expect(gate2.canExecuteMutation("thread-plan", { revision: 2, planDigest: rev2.planDigest }).allowed).toBe(true);
    expect(gate2.canExecuteMutation("thread-plan", { revision: 1, planDigest: rev1.planDigest }).allowed).toBe(false);

    // Another restart preserves the approved state for revision 2.
    const gate3 = createSpecModeGate(dir);
    expect(gate3.canExecuteMutation("thread-plan", { revision: 2, planDigest: rev2.planDigest }).allowed).toBe(true);

    // Editing the plan AFTER approval invalidates approval immediately.
    const rev3 = gate3.updatePlan("thread-plan", { planText: "1. Different plan" });
    expect(rev3.revision).toBe(3);
    expect(gate3.isActive("thread-plan")).toBe(true);
    expect(gate3.canExecuteMutation("thread-plan").allowed).toBe(false);

    // Cancelling the plan abandons its pending actions and keeps mutations blocked even across restart.
    const routes3 = createKerrSpecPlanRoutes({ runner: null, specModeGate: gate3, bots: () => [] });
    const cancelled = makeCtx("/api/kerr/spec-mode", "POST", { action: "cancel", threadId: "thread-plan" });
    await routes3(cancelled.context);
    expect(cancelled.sent.status).toBe(200);
    const gate4 = createSpecModeGate(dir);
    expect(gate4.getHold("thread-plan")?.decision).toBe("cancelled");
    expect(gate4.canExecuteMutation("thread-plan").allowed).toBe(false);
    expect(gate4.approve("thread-plan", { expectedRevision: 3, expectedDigest: rev3.planDigest }).status).toBe(409);
  });
});
