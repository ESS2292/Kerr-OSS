// One-off text from an engine that only runs whole agent turns (Muse Code): Chats sends one fresh, unsaved turn in an
// empty folder, refuses every tool or question the engine asks for, and returns the reply's text.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ProviderAdapter } from "../contracts.ts";
import type { TextCallUsage } from "./engines.ts";

export type TurnAdapter = Pick<ProviderAdapter, "sendTurn" | "onEvent" | "respondToRequest" | "interruptTurn">;
type Options = { model?: string; signal?: AbortSignal; timeoutMs?: number; onUsage?: (u: TextCallUsage) => void; onDelta?: (delta: string) => void };

export function textViaTurn(adapter: TurnAdapter, prompt: string, o: Options = {}): Promise<string> {
  const threadId = `kerr-chats-${randomUUID()}`;
  const cwd = mkdtempSync(join(tmpdir(), "kerr-chats-turn-"));
  const parts = new Map<string, string>();
  let usage: { input: number; output: number; cachedInput?: number } | null = null;
  let error = "";
  let off = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<string>((resolve, reject) => {
    const stop = (why: string) => { void adapter.interruptTurn(threadId).catch(() => undefined); reject(new Error(why)); };
    timer = setTimeout(() => stop(`The engine timed out after ${Math.round((o.timeoutMs ?? 120_000) / 1000)} s`), o.timeoutMs ?? 120_000);
    o.signal?.addEventListener("abort", () => stop("Stopped"), { once: true });
    off = adapter.onEvent((raw) => {
      const e = raw as unknown as Record<string, unknown>;
      if (e.threadId !== threadId) return;
      switch (e.type) {
        case "content.delta":
          if (e.streamKind === "assistant_text" && typeof e.itemId === "string") {
            const delta = String(e.delta ?? "");
            parts.set(e.itemId, (parts.get(e.itemId) ?? "") + delta);
            if (delta) o.onDelta?.(delta);
          }
          return;
        case "item.completed":
          if (e.itemType === "assistant_text" && typeof e.itemId === "string" && typeof e.text === "string") parts.set(e.itemId, e.text);
          return;
        case "request.opened":
          if (typeof e.requestId === "string") void adapter.respondToRequest(threadId, e.requestId, { behavior: "deny" }).catch(() => undefined);
          return;
        case "thread.token-usage.updated":
          if (typeof e.input === "number") usage = { input: e.input, output: Number(e.output) || 0, ...(typeof e.cachedInput === "number" ? { cachedInput: e.cachedInput } : {}) };
          return;
        case "runtime.error":
          error = String(e.message ?? "The engine failed");
          return;
        case "turn.completed": {
          const text = [...parts.values()].join("\n\n").trim();
          if (e.ok && text) resolve(text);
          else reject(new Error(error || (e.ok ? "The engine answered with nothing" : "The engine did not finish")));
        }
      }
    });
    adapter.sendTurn({ threadId, text: prompt, cwd, ...(o.model ? { model: o.model } : {}), approvalMode: "ask", ephemeral: true, sessionReset: true })
      .catch((e: unknown) => reject(e instanceof Error ? e : new Error(String(e))));
  });
  return done.then((text) => {
    if (usage) o.onUsage?.({ model: o.model ?? "", ...usage });
    return text;
  }).finally(() => {
    clearTimeout(timer);
    off();
    try { rmSync(cwd, { recursive: true, force: true }); } catch { /* best effort */ }
  });
}
