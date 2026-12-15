import { describe, expect, it, vi } from "vitest";

import { claudePrestartTools } from "./claude-prestart.ts";
import { awaitMatchingSpare, createSpareLaunch } from "./prestart-guard.ts";

describe("prestart launch guard", () => {
  it("waits for an in-flight pre-start when its launch key matches", async () => {
    const guard = createSpareLaunch<string>();
    guard.setKey("model:sonnet");
    let finished = false;
    let release!: () => void;
    const promise = new Promise<boolean>((resolve) => {
      release = () => { finished = true; resolve(true); };
    });
    const onCancel = vi.fn();
    guard.onCancel(onCancel);

    const waiting = awaitMatchingSpare({ guard, promise }, (key) => key === "model:sonnet");
    await Promise.resolve();
    expect(finished).toBe(false);
    release();
    await waiting;
    expect(finished).toBe(true);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("cancels and skips waiting when the launch key does not match", async () => {
    const guard = createSpareLaunch<string>();
    guard.setKey("model:sonnet");
    const neverResolves = new Promise<boolean>(() => {});
    const onCancel = vi.fn();
    const onMismatch = vi.fn();
    guard.onCancel(onCancel);

    await awaitMatchingSpare({ guard, promise: neverResolves }, (key) => key === "model:opus", onMismatch);

    expect(guard.cancelled).toBe(true);
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onMismatch).toHaveBeenCalledOnce();
  });

  it("waits briefly for keyReady then cancels without waiting for the slow spawn when mismatched", async () => {
    const guard = createSpareLaunch<string>();
    const neverResolves = new Promise<boolean>(() => {});
    const onCancel = vi.fn();
    guard.onCancel(onCancel);

    const waiting = awaitMatchingSpare({ guard, promise: neverResolves }, (key) => key === "model:opus");
    guard.setKey("model:sonnet");
    await waiting;

    expect(guard.cancelled).toBe(true);
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("does not hang if the pre-start finishes before setting a key", async () => {
    const guard = createSpareLaunch<string>();
    const waiting = awaitMatchingSpare({ guard, promise: new Promise<boolean>(() => {}) }, () => true);
    guard.finish();
    await waiting;
    expect(guard.cancelled).toBe(true);
  });

  it("waitReady waits for an in-flight Claude pre-start instead of reporting not-ready immediately", async () => {
    let finishStart!: (ok: boolean) => void;
    const started = new Promise<boolean>((resolve) => { finishStart = resolve; });
    const tools = claudePrestartTools().forProcess({ reconnectMcpServer: async () => {} }, started);
    expect(tools.ready).toBe(false);
    const waiting = tools.waitReady();
    finishStart(true);
    expect(await waiting).toBe(true);
  });
});
