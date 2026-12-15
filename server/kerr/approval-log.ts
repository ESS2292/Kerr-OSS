// Every approval a manager gives on someone's behalf is logged (spec 7.4): who asked, what, which class, who approved.
import { appendFileSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export type ApprovalEntry = { at: number; bot: string; thread: string; tool: string; summary: string; class: string; by: string; level: string; decision: "allow" };
const file = (dir: string) => join(dir, "kerr", "approvals.jsonl");

type CachedApprovals = { mtimeMs: number; size: number; maxKept: number; entries: ApprovalEntry[] };
const approvalCache = new Map<string, CachedApprovals>();
const DEFAULT_KEEP = 500;

export function logApproval(dir: string, entry: unknown): { ok: true; entry: ApprovalEntry } | { ok: false; error: string } {
  const e = entry as Partial<ApprovalEntry> | null;
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  if (!e || !str(e.bot, 80) || !str(e.by, 80) || !["routine", "most", "everything"].includes(str(e.class, 20))) return { ok: false, error: "Not an approval entry" };
  const clean: ApprovalEntry = { at: Date.now(), bot: str(e.bot, 80), thread: str(e.thread, 80), tool: str(e.tool, 120), summary: str(e.summary, 600), class: str(e.class, 20), by: str(e.by, 80), level: str(e.level, 20), decision: "allow" };
  mkdirSync(join(dir, "kerr"), { recursive: true });
  const path = file(dir);
  appendFileSync(path, `${JSON.stringify(clean)}\n`);
  try {
    const st = statSync(path);
    const prev = approvalCache.get(path);
    if (prev) {
      approvalCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, maxKept: prev.maxKept, entries: [{ ...clean }, ...prev.entries].slice(0, prev.maxKept) });
    }
  } catch {
    approvalCache.delete(path);
  }
  return { ok: true, entry: clean };
}

export function readApprovals(dir: string, limit = 200): ApprovalEntry[] {
  const path = file(dir);
  try {
    const st = statSync(path);
    const hit = approvalCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size && (limit <= hit.maxKept || hit.entries.length < hit.maxKept)) {
      return hit.entries.slice(0, limit).map((e) => ({ ...e }));
    }
    const keep = Math.max(DEFAULT_KEEP, limit);
    const entries = readFileSync(path, "utf8").split("\n").filter(Boolean).slice(-keep)
      .flatMap((line) => { try { return [JSON.parse(line) as ApprovalEntry]; } catch { return []; } }).reverse();
    approvalCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, maxKept: keep, entries });
    return entries.slice(0, limit).map((e) => ({ ...e }));
  } catch {
    approvalCache.delete(path);
    return [];
  }
}
