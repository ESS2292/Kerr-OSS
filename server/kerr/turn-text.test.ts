import { describe, expect, it } from "vitest";
import { textViaTurn, type TurnAdapter } from "./turn-text.ts";

type Listener = (e: Record<string, unknown>) => void;
function fakeAdapter(script: (threadId: string, emit: (e: Record<string, unknown>) => void, input: Record<string, unknown>) => void) {
  const listeners = new Set<Listener>();
  const calls: { sent: Record<string, unknown>[]; answered: unknown[]; interrupted: string[] } = { sent: [], answered: [], interrupted: [] };
  const adapter: TurnAdapter = {
    onEvent: (l) => { listeners.add(l as unknown as Listener); return () => listeners.delete(l as unknown as Listener); },
    sendTurn: async (input) => {
      calls.sent.push(input as unknown as Record<string, unknown>);
      setTimeout(() => script(input.threadId, (e) => listeners.forEach((l) => l({ threadId: input.threadId, ...e })), input as unknown as Record<string, unknown>), 1);
      return { turnId: "t1" };
    },
    respondToRequest: async (_t, id, d) => { calls.answered.push([id, d.behavior]); return "rejected"; },
    interruptTurn: async (t) => { calls.interrupted.push(t); },
  };
  return { adapter, calls, listeners };
}

describe("textViaTurn", () => {
  it("runs one fresh, unsaved turn on the model asked for and returns its reply", async () => {
    const usage: unknown[] = [];
    const { adapter, calls, listeners } = fakeAdapter((_t, emit) => {
      emit({ type: "content.delta", itemId: "a", streamKind: "assistant_text", delta: "Hel" });
      emit({ type: "item.completed", itemId: "a", itemType: "assistant_text", text: "Hello" });
      emit({ type: "thread.token-usage.updated", input: 12, output: 3 });
      emit({ type: "turn.completed", ok: true });
    });
    const text = await textViaTurn(adapter, "Say hello", { model: "muse-wonder-1.0", timeoutMs: 1000, onUsage: (u) => usage.push(u) });
    expect(text).toBe("Hello");
    expect(calls.sent[0]).toMatchObject({ text: "Say hello", model: "muse-wonder-1.0", approvalMode: "ask", ephemeral: true, sessionReset: true });
    expect(String(calls.sent[0]!.threadId)).toMatch(/^kerr-chats-/);
    expect(usage).toEqual([{ model: "muse-wonder-1.0", input: 12, output: 3 }]);
    expect(listeners.size).toBe(0);
  });

  it("refuses every tool or question the engine asks for, so a one-off answer never acts", async () => {
    const { adapter, calls } = fakeAdapter((_t, emit) => {
      emit({ type: "request.opened", requestId: "r1", requestType: "permission" });
      emit({ type: "item.completed", itemId: "a", itemType: "assistant_text", text: "Done without tools" });
      emit({ type: "turn.completed", ok: true });
    });
    expect(await textViaTurn(adapter, "x", { timeoutMs: 1000 })).toBe("Done without tools");
    expect(calls.answered).toEqual([["r1", "deny"]]);
  });

  it("fails with the engine's error, and stops the turn when time runs out", async () => {
    const failing = fakeAdapter((_t, emit) => { emit({ type: "runtime.error", message: "Sign in to Muse Code" }); emit({ type: "turn.completed", ok: false }); });
    await expect(textViaTurn(failing.adapter, "x", { timeoutMs: 1000 })).rejects.toThrow("Sign in to Muse Code");
    const silent = fakeAdapter(() => {});
    await expect(textViaTurn(silent.adapter, "x", { timeoutMs: 30 })).rejects.toThrow(/timed out/);
    expect(silent.calls.interrupted).toHaveLength(1);
  });
});
