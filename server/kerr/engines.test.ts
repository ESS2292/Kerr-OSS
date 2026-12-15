import { describe, expect, it, vi } from "vitest";
import { textCall, usableMembers, type KerrEngineInstance, type KerrEngines } from "./engines.ts";

const inst = (id: string, extra: Partial<KerrEngineInstance> = {}): KerrEngineInstance => ({
  instanceId: id, driverKind: id, displayName: id.toUpperCase(), enabled: true,
  models: { default: `${id}-big`, options: [{ id: `${id}-big`, label: `${id} Big` }, { id: `${id}-small`, label: "" }] }, ...extra,
});
const engines = (list: KerrEngineInstance[], access: Record<string, "subscription" | "api" | "custom"> = {}, signed: Record<string, boolean> = {}): KerrEngines => ({
  instances: () => list, access: (id) => access[id] ?? "subscription", signedIn: (id) => signed[id], book: () => undefined,
});

describe("Chats members", () => {
  it("lists one member per enabled engine that can make a one-off text call, on its default model", () => {
    const list = [
      inst("claude", { generateText: async () => "x" }),
      inst("qwen", { generateMemoryText: async () => "x" }),
      inst("tools-only"),
      inst("off", { enabled: false, generateText: async () => "x" }),
    ];
    const out = usableMembers(engines(list), "subscriptions-only");
    expect(out.map((m) => [m.instanceId, m.model, m.direct, m.usable])).toEqual([["claude", "claude-big", true, true], ["qwen", "qwen-big", false, true]]);
    expect(out[0]!.label).toBe("claude Big");
    expect(out[0]!.models).toEqual([{ id: "claude-big", label: "claude Big", payer: "plan" }, { id: "claude-small", label: "claude-small", payer: "plan" }]);
  });

  it("leaves per-token engines out unless metered billing is on", () => {
    const list = [inst("paid", { generateText: async () => "x" })];
    expect(usableMembers(engines(list, { paid: "api" }), "subscriptions-only")).toEqual([]);
    expect(usableMembers(engines(list, { paid: "api" }), "allow-metered")).toHaveLength(1);
  });

  it("keeps only catalog-confirmed local models on a mixed custom connection", () => {
    const e = engines([inst("mixed", { generateText: async () => "unused", models: { options: [
      { id: "unknown" }, { id: "ollama::installed", local: { bytes: 2000 } }, { id: "ollama::missing" },
    ] } })], { mixed: "custom" });
    expect(usableMembers(e, "subscriptions-only")[0]?.models.map(m => [m.id, m.payer])).toEqual([["ollama::installed", "local"]]);
    expect(usableMembers(e, "allow-metered")[0]?.models.map(m => m.payer)).toEqual(["unknown", "local", "unknown"]);
  });

  it("greys a signed-out engine with its reason", () => {
    const [m] = usableMembers(engines([inst("codex", { generateText: async () => "x" })], {}, { codex: false }), "subscriptions-only");
    expect(m).toMatchObject({ usable: false, reason: "Signed out" });
  });

  it("greys an engine that is out of quota, with when it comes back", () => {
    const list = [inst("qwen", { generateMemoryText: async () => "x" }), inst("claude", { generateText: async () => "x" })];
    const at = Date.UTC(2026, 11, 7, 12);
    const out = usableMembers({ ...engines(list), outUntil: (id) => (id === "qwen" ? at : null) }, "subscriptions-only");
    expect(out.map((m) => [m.instanceId, m.usable, m.reason, m.outUntil])).toEqual([["qwen", false, "Out of quota", at], ["claude", true, undefined, undefined]]);
  });

  it("calls the direct text call first, the one-shot otherwise, with the member's model", async () => {
    const direct = vi.fn(async () => "d"), memory = vi.fn(async () => "m");
    const e = engines([inst("a", { generateText: direct, generateMemoryText: memory }), inst("b", { generateMemoryText: memory }), inst("c")]);
    const o = { signal: new AbortController().signal, timeoutMs: 5, onUsage: () => undefined };
    expect(await textCall(e, { instanceId: "a", model: "m1", label: "", engine: "", direct: true })!("hi", o)).toBe("d");
    expect(direct).toHaveBeenCalledWith("hi", expect.objectContaining({ model: "m1" }));
    expect(await textCall(e, { instanceId: "b", model: "m2", label: "", engine: "", direct: false })!("hi", o)).toBe("m");
    expect(memory).toHaveBeenCalledWith("hi", expect.objectContaining({ model: "m2" }));
    expect(textCall(e, { instanceId: "c", model: "x", label: "", engine: "", direct: false })).toBeNull();
    expect(textCall(e, { instanceId: "gone", model: "x", label: "", engine: "", direct: false })).toBeNull();
  });

  it("lets Muse Code answer through one agent turn, since it has no one-off text call", async () => {
    const listeners = new Set<(e: unknown) => void>();
    const adapter = {
      onEvent: (l: (e: unknown) => void) => { listeners.add(l); return () => listeners.delete(l); },
      sendTurn: async (input: { threadId: string }) => {
        setTimeout(() => { for (const l of listeners) { l({ threadId: input.threadId, type: "item.completed", itemId: "a", itemType: "assistant_text", text: "Muse here" }); l({ threadId: input.threadId, type: "turn.completed", ok: true }); } }, 1);
        return { turnId: "t" };
      },
      respondToRequest: async () => "rejected" as const,
      interruptTurn: async () => undefined,
    };
    const list = [inst("museCode", { adapter } as unknown as Partial<KerrEngineInstance>), inst("other", { adapter } as unknown as Partial<KerrEngineInstance>)];
    const e = engines(list);
    expect(usableMembers(e, "subscriptions-only").map((m) => [m.instanceId, m.driver, m.direct])).toEqual([["museCode", "museCode", false]]);
    const call = textCall(e, { instanceId: "museCode", model: "museCode-big", label: "", engine: "", direct: false })!;
    expect(await call("hi", { signal: new AbortController().signal, timeoutMs: 1000, onUsage: () => undefined })).toBe("Muse here");
  });
});

