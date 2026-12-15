// The chain of command for work that moves between agents (spec 7.2). The work itself goes straight to the target
// through MausBot's own handoffs, so no hop costs a model turn; Kerr records the path it travels (member, own head,
// Chief of Staff, target head, target) so every manager on it is informed and the person can follow it from the Chief.
import { appendFileSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { chainBetween, readOrg, type OrgBot } from "./org.ts";

export type ChainEntry = { id: string; at: number; from: string; to: string; hops: string[]; thread: string; kind: "handoff" | "ask" | "to-code" | "answer"; note: string };
const file = (dir: string) => join(dir, "kerr", "chain.jsonl");

type CachedChain = { mtimeMs: number; size: number; maxKept: number; entries: ChainEntry[] };
const chainCache = new Map<string, CachedChain>();
const DEFAULT_KEEP = 1_500;

export function readChain(dir: string, limit = 300): ChainEntry[] {
  const path = file(dir);
  try {
    const st = statSync(path);
    const hit = chainCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size && (limit <= hit.maxKept || hit.entries.length < hit.maxKept)) {
      return hit.entries.slice(0, limit).map((e) => ({ ...e, hops: [...e.hops] }));
    }
    const keep = Math.max(DEFAULT_KEEP, limit);
    const entries = readFileSync(path, "utf8").split("\n").filter(Boolean).slice(-keep)
      .flatMap((l) => { try { return [JSON.parse(l) as ChainEntry]; } catch { return []; } }).reverse();
    chainCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, maxKept: keep, entries });
    return entries.slice(0, limit).map((e) => ({ ...e, hops: [...e.hops] }));
  } catch {
    chainCache.delete(path);
    return [];
  }
}

/** Records one piece of work moving from `from` to `to`; the same move on the same thread is recorded once. */
export function recordChain(dir: string, input: unknown, bots: OrgBot[]): { ok: true; entry: ChainEntry; duplicate: boolean } | { ok: false; error: string } {
  const i = input as { from?: unknown; to?: unknown; thread?: unknown; kind?: unknown; note?: unknown } | null;
  const ids = new Set(bots.map((b) => b.id));
  if (typeof i?.from !== "string" || typeof i.to !== "string" || !ids.has(i.from) || !ids.has(i.to) || i.from === i.to) return { ok: false, error: "from and to must be two different agents" };
  const kind = (["handoff", "ask", "to-code", "answer"] as const).find((k) => k === i.kind) ?? "handoff";
  const thread = typeof i.thread === "string" ? i.thread.slice(0, 80) : "";
  const existing = readChain(dir, 1000).find((e) => e.from === i.from && e.to === i.to && e.thread === thread && e.kind === kind);
  if (existing && thread) return { ok: true, entry: existing, duplicate: true };
  const entry: ChainEntry = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: Date.now(), from: i.from, to: i.to,
    hops: chainBetween(i.from, i.to, readOrg(dir), bots), thread, kind, note: typeof i.note === "string" ? i.note.slice(0, 300) : "",
  };
  mkdirSync(join(dir, "kerr"), { recursive: true });
  const path = file(dir);
  appendFileSync(path, `${JSON.stringify(entry)}\n`);
  try {
    const st = statSync(path);
    const prev = chainCache.get(path);
    if (prev) {
      const nextEntries = [{ ...entry, hops: [...entry.hops] }, ...prev.entries].slice(0, prev.maxKept);
      chainCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, maxKept: prev.maxKept, entries: nextEntries });
    }
  } catch {
    chainCache.delete(path);
  }
  return { ok: true, entry, duplicate: false };
}
