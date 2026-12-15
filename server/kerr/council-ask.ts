// One member's reply to one prompt, bounded by a timeout and the run's stop signal, with 1 fast retry on transient errors.
import type { ChatMember } from "./engines.ts";
import { classifyError, interruptibleDelay } from "../drivers/retry.ts";

export type CallFn = (member: ChatMember, prompt: string, o: { signal: AbortSignal; timeoutMs: number; onDelta?: (delta: string) => void }) => Promise<string>;
export const MEMBER_TIMEOUT_MS = 120_000;
const TRANSIENT_RETRY_DELAY_MS = 550;
const MIN_RETRY_BUDGET_MS = 4_000;

class TimedOut extends Error {}

/** Never throws: a reply, or why there is none. */
export async function ask(call: CallFn, member: ChatMember, prompt: string, signal: AbortSignal, timeoutMs = MEMBER_TIMEOUT_MS, onDelta?: (delta: string) => void): Promise<{ text: string } | { failed: string }> {
  const startedAt = Date.now();
  for (let attempt = 0; attempt < 2; attempt++) {
    const remaining = Math.max(1_000, timeoutMs - (Date.now() - startedAt));
    const own = new AbortController();
    const stop = () => own.abort();
    signal.addEventListener("abort", stop, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sawDelta = false;
    const wrappedDelta = onDelta ? (delta: string) => { sawDelta = true; onDelta(delta); } : undefined;
    try {
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { own.abort(); reject(new TimedOut()); }, remaining); });
      const text = await Promise.race([call(member, prompt, { signal: own.signal, timeoutMs: remaining, ...(wrappedDelta ? { onDelta: wrappedDelta } : {}) }), timeout]);
      return typeof text === "string" && text.trim() ? { text: text.trim() } : { failed: "Empty reply" };
    } catch (error) {
      if (error instanceof TimedOut) return { failed: `Took over ${Math.round(timeoutMs / 1000)} s` };
      const msg = error instanceof Error && error.message ? error.message.slice(0, 200) : "Failed";
      const budgetLeft = timeoutMs - (Date.now() - startedAt);
      if (attempt === 0 && !signal.aborted && !sawDelta && budgetLeft > MIN_RETRY_BUDGET_MS && classifyError(error instanceof Error ? error : { text: msg }).transient) {
        const delayMs = TRANSIENT_RETRY_DELAY_MS + Math.floor(Math.random() * 250);
        const slept = await interruptibleDelay(delayMs, signal);
        if (slept && !signal.aborted) continue;
      }
      return { failed: msg };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    }
  }
  return { failed: "Failed" };
}
