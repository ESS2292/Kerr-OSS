import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  WORK_LEDGER_ARTIFACTS,
  WORK_LEDGER_EVENTS,
  WORK_LEDGER_REJECTED,
  WORK_LEDGER_SNAPSHOT_CHARS,
  type WorkLedgerEvent,
  type WorkLedgerPatch,
  type WorkLedgerRecord,
} from "../../shared/work-ledger.ts";
import { writeFileAtomic } from "../atomic.ts";

export interface WorkLedgerIdentity {
  botId: string;
  threadId: string;
  jobId?: string;
  projectId?: string;
}

export type WorkLedgerUpdate =
  | { ok: true; revision: number; record: WorkLedgerRecord }
  | { ok: false; error: "stale" | "event_required" | "storage" | "invalid"; message?: string };

interface WorkLedgerFile {
  version: 1;
  records: Record<string, WorkLedgerRecord>;
}

function keyOf(identity: WorkLedgerIdentity): string {
  return `${identity.botId}:${identity.threadId}`;
}

function bounded(text: unknown, max: number): string {
  return typeof text === "string" ? text.trim().slice(0, max) : "";
}

function cleanRecord(identity: WorkLedgerIdentity, raw: unknown): WorkLedgerRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Partial<WorkLedgerRecord>;
  if (record.botId !== identity.botId || record.threadId !== identity.threadId) return null;
  if (typeof record.revision !== "number" || !Number.isInteger(record.revision) || record.revision < 0) return null;
  return {
    botId: identity.botId,
    threadId: identity.threadId,
    ...(typeof (record as { jobId?: unknown }).jobId === "string" ? { jobId: bounded((record as { jobId?: unknown }).jobId, 120) } : {}),
    ...(typeof (record as { projectId?: unknown }).projectId === "string" ? { projectId: bounded((record as { projectId?: unknown }).projectId, 160) } : {}),
    revision: record.revision,
    goal: bounded(record.goal, 2_000),
    phase: bounded(record.phase, 200),
    next: bounded(record.next, 2_000),
    rejected: Array.isArray(record.rejected) ? record.rejected.filter((item): item is string => typeof item === "string").slice(-WORK_LEDGER_REJECTED) : [],
    artifacts: record.artifacts && typeof record.artifacts === "object" && !Array.isArray(record.artifacts)
      ? Object.fromEntries(Object.entries(record.artifacts).filter((entry): entry is [string, string] => typeof entry[1] === "string").slice(-WORK_LEDGER_ARTIFACTS))
      : {},
    events: Array.isArray(record.events)
      ? record.events.filter((event): event is WorkLedgerEvent => Boolean(event) && typeof event === "object" && typeof event.at === "number" && typeof event.phase === "string" && typeof event.detail === "string").slice(-WORK_LEDGER_EVENTS)
      : [],
    updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0,
  };
}

export interface WorkLedger {
  get(identity: WorkLedgerIdentity): WorkLedgerRecord | null;
  update(identity: WorkLedgerIdentity, patch: WorkLedgerPatch, expectedRevision?: number): WorkLedgerUpdate;
  list(): WorkLedgerRecord[];
}

/** One atomic JSON store for durable per-session work state, keyed by exact bot and thread. */
export function createWorkLedger(dataDir: string): WorkLedger {
  const file = join(dataDir, "work-ledger.json");
  let records: Record<string, WorkLedgerRecord> = {};
  let loadFailed = false;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<WorkLedgerFile>;
    if (parsed?.version === 1 && parsed.records && typeof parsed.records === "object") {
      for (const [key, raw] of Object.entries(parsed.records)) {
        const separator = key.indexOf(":");
        if (separator < 1) continue;
        const identity = { botId: key.slice(0, separator), threadId: key.slice(separator + 1) };
        const record = cleanRecord(identity, raw);
        if (record) records[key] = record;
      }
    } else {
      loadFailed = true;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") loadFailed = true;
  }

  const save = () => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileAtomic(file, `${JSON.stringify({ version: 1, records } satisfies WorkLedgerFile, null, 2)}\n`, { mode: 0o600 });
  };

  return {
    get: (identity) => records[keyOf(identity)] ?? null,
    list: () => Object.values(records),
    update(identity, patch, expectedRevision) {
      if (loadFailed) return { ok: false, error: "storage", message: "the work ledger could not be read" };
      const key = keyOf(identity);
      const current = records[key] ?? {
        botId: identity.botId,
        threadId: identity.threadId,
        revision: 0,
        goal: "",
        phase: "",
        next: "",
        rejected: [],
        artifacts: {},
        events: [],
        updatedAt: 0,
      };
      if (expectedRevision !== undefined && expectedRevision !== current.revision) return { ok: false, error: "stale" };
      const phase = patch.phase !== undefined ? bounded(patch.phase, 200) : current.phase;
      const event = bounded(patch.event, 1_000);
      if (patch.phase !== undefined && phase !== current.phase && !event) return { ok: false, error: "event_required" };
      const opId = bounded((patch as { operationId?: unknown }).operationId, 160);
      const alreadyApplied = Boolean(opId && current.events.some((ev) => (ev as { operationId?: string }).operationId === opId));
      if (alreadyApplied) return { ok: true, revision: current.revision, record: current };
      const next: WorkLedgerRecord = {
        ...current,
        ...(identity.jobId ? { jobId: identity.jobId } : {}),
        ...(identity.projectId ? { projectId: identity.projectId } : {}),
        revision: current.revision + 1,
        goal: patch.goal !== undefined ? bounded(patch.goal, 2_000) : current.goal,
        phase,
        next: patch.next !== undefined ? bounded(patch.next, 2_000) : current.next,
        rejected: patch.rejected !== undefined
          ? patch.rejected.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).slice(-WORK_LEDGER_REJECTED)
          : current.rejected,
        artifacts: patch.artifacts !== undefined
          ? Object.fromEntries(Object.entries(patch.artifacts).filter((entry): entry is [string, string] => typeof entry[1] === "string").slice(-WORK_LEDGER_ARTIFACTS))
          : current.artifacts,
        events: event
          ? [...current.events, { at: Date.now(), phase, detail: event, ...(opId ? { operationId: opId } : {}) }].slice(-WORK_LEDGER_EVENTS)
          : current.events,
        updatedAt: Date.now(),
      };
      const before = records[key];
      records[key] = next;
      try {
        save();
      } catch (error) {
        if (before) records[key] = before;
        else delete records[key];
        return { ok: false, error: "storage", message: error instanceof Error ? error.message : String(error) };
      }
      return { ok: true, revision: next.revision, record: next };
    },
  };
}

/** A post-compaction prompt prefix. Empty when there is no live next step to carry. */
export function workLedgerTurnPrefix(record: WorkLedgerRecord | null): string {
  if (!record || !record.next || record.phase === "done" || record.phase === "completed") return "";
  return `[Work state]\n${workLedgerSnapshot(record)}\n\n`;
}

/** A bounded text snapshot for the next cycle's prompt. */
export function workLedgerSnapshot(record: WorkLedgerRecord, maxChars = WORK_LEDGER_SNAPSHOT_CHARS): string {
  const lines = [
    `Goal: ${record.goal}`,
    `Phase: ${record.phase}`,
    `Next: ${record.next}`,
    record.rejected.length ? `Rejected approaches: ${record.rejected.join(" | ")}` : "",
    Object.keys(record.artifacts).length ? `Artifacts: ${Object.entries(record.artifacts).map(([key, value]) => `${key}=${value}`).join(", ")}` : "",
    record.events.length ? `Recent events: ${record.events.slice(-5).map((event) => `${event.phase}: ${event.detail}`).join(" | ")}` : "",
  ].filter(Boolean);
  return lines.join("\n").slice(0, Math.max(0, maxChars));
}