import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { writeFileAtomic } from "./atomic.ts";
import { isSkillName } from "../shared/skill-md.ts";
import {
  librarySkillDirectory,
  readLibrarySkillFile,
  readSkillLibraryIndex,
  skillsLibraryRoot,
  writeSkillLibraryIndex,
  type SkillLibraryEntry,
} from "./skill-library.ts";
import { skillLibraryEvents } from "./skill-library.ts";

export interface CuratorPolicy {
  staleAfterDays: number;
  archiveAfterDays: number;
}

export interface CuratorSignal {
  name: string;
  createdAt: number;
  lastUsedAt?: number;
  useCount: number;
  pinned: boolean;
  locked: boolean;
  routineReferenced: boolean;
}

/** Names a saved routine explicitly mentions. Matching is conservative, so a referenced skill is never auto-archived. */
export function routineSkillReferences(prompts: readonly string[], skillNames: readonly string[]): Set<string> {
  const found = new Set<string>();
  for (const name of skillNames) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const mention = new RegExp(`(?:^|[^a-z0-9-])${escaped}(?=$|[^a-z0-9-])`, "i");
    if (prompts.some((prompt) => mention.test(prompt))) found.add(name);
  }
  return found;
}

export type CuratorActionKind = "mark-stale" | "archive" | "restore" | "keep";

export interface CuratorAction {
  name: string;
  action: CuratorActionKind;
  reason: string;
}

const DAY = 86_400_000;

function daysSince(from: number, now: number): number {
  return Math.max(0, Math.floor((now - from) / DAY));
}

/** Pure maintenance policy. Pinned, locked, and routine-referenced skills are never touched. */
export function planCuratorActions(
  signals: readonly CuratorSignal[],
  policy: CuratorPolicy,
  now: number,
): CuratorAction[] {
  const actions: CuratorAction[] = [];
  for (const signal of signals) {
    if (signal.pinned || signal.locked || signal.routineReferenced) continue;
    const lastUsed = signal.lastUsedAt ?? (signal.useCount === 0 ? signal.createdAt : undefined);
    if (lastUsed === undefined) continue;
    const days = daysSince(lastUsed, now);
    if (days >= policy.archiveAfterDays) actions.push({ name: signal.name, action: "archive", reason: `unused for ${days} days` });
    else if (days >= policy.staleAfterDays) actions.push({ name: signal.name, action: "mark-stale", reason: `unused for ${days} days` });
  }
  return actions.sort((a, b) => a.name.localeCompare(b.name));
}

export interface CuratorLedgerEntry {
  id: string;
  at: number;
  actor: "curator" | "agent" | "user";
  action: "archive" | "restore" | "mark-stale" | "keep";
  name: string;
  before: SkillLibraryEntry;
  archiveSha256: string;
  inverseOf?: string;
}

interface CuratorLedgerFile {
  version: 1;
  entries: CuratorLedgerEntry[];
  telemetry: Record<string, { useCount: number; viewCount: number; patchCount: number; lastUsedAt?: number }>;
}

function emptyLedger(): CuratorLedgerFile {
  return { version: 1, entries: [], telemetry: {} };
}

function readFile(path: string): CuratorLedgerFile {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<CuratorLedgerFile>;
    if (parsed && parsed.version === 1 && Array.isArray(parsed.entries) && parsed.telemetry && typeof parsed.telemetry === "object") {
      return { version: 1, entries: parsed.entries, telemetry: parsed.telemetry };
    }
  } catch { /* first run */ }
  return emptyLedger();
}

export interface CuratorLedger {
  list(name?: string): CuratorLedgerEntry[];
  record(entry: Omit<CuratorLedgerEntry, "at"> & { at?: number }): CuratorLedgerEntry;
  noteUse(name: string, kind: "use" | "view" | "patch", at: number, _ignoredText?: string): void;
  telemetryFor(name: string): { useCount: number; viewCount: number; patchCount: number; lastUsedAt?: number };
}

/** Append-only maintenance history plus aggregate usage counters. Prompt text is never accepted into the file. */
export function createCuratorLedger(path: string): CuratorLedger {
  let state = readFile(path);
  const save = () => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileAtomic(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  };
  return {
    list: (name) => state.entries.filter((entry) => !name || entry.name === name),
    record(entry) {
      const saved: CuratorLedgerEntry = { ...entry, at: entry.at ?? Date.now() };
      state.entries = [...state.entries, saved];
      save();
      return saved;
    },
    noteUse(name, kind, at, _ignoredText) {
      const current = state.telemetry[name] ?? { useCount: 0, viewCount: 0, patchCount: 0 };
      const next = {
        useCount: current.useCount + (kind === "use" ? 1 : 0),
        viewCount: current.viewCount + (kind === "view" ? 1 : 0),
        patchCount: current.patchCount + (kind === "patch" ? 1 : 0),
        ...(kind === "use" ? { lastUsedAt: at } : current.lastUsedAt ? { lastUsedAt: current.lastUsedAt } : {}),
      };
      state.telemetry = { ...state.telemetry, [name]: next };
      save();
    },
    telemetryFor: (name) => state.telemetry[name] ?? { useCount: 0, viewCount: 0, patchCount: 0 },
  };
}

function archivedDirectory(root: string, name: string, sha256: string): string | null {
  const base = join(root, "archive", "retired", `${name}.${sha256}`);
  if (existsSync(base)) return base;
  let suffix = 1;
  while (existsSync(`${base}.${suffix}`)) {
    const candidate = `${base}.${suffix}`;
    // The newest matching archive is the one a restore should use.
    suffix += 1;
    if (!existsSync(`${base}.${suffix}`) && !existsSync(`${base}.${suffix + 1}`)) return candidate;
  }
  return null;
}

/** Restores exact archived bytes by moving them back, then re-adds the index entry. */
export function restoreRetiredLibrarySkill(
  name: string,
  archiveSha256: string,
  root: string = skillsLibraryRoot(),
  ledger?: CuratorLedger,
  ledgerEntryId?: string,
): { restored: true; entry: SkillLibraryEntry } | { error: string } | { stale: true } {
  if (!isSkillName(name)) return { error: "invalid skill name" };
  const index = readSkillLibraryIndex(root);
  if (index[name]) return { error: "a skill with that name is already in the library" };
  const source = archivedDirectory(root, name, archiveSha256);
  if (!source) return { error: "the archived skill bytes were not found" };
  const skillMd = join(source, "SKILL.md");
  if (!existsSync(skillMd)) return { error: "the archived skill is incomplete" };
  const target = librarySkillDirectory(root, name);
  if (existsSync(target)) return { error: "a skill folder with that name already exists" };
  let entry: SkillLibraryEntry | undefined;
  const original = ledger?.list(name).find((item) => item.id === ledgerEntryId)?.before
    ?? ledger?.list(name).filter((item) => item.action === "archive").at(-1)?.before;
  if (original && original.sha256 === archiveSha256) entry = original;
  if (!entry) return { error: "the archive has no matching library record" };
  try {
    mkdirSync(join(root, "skills"), { recursive: true, mode: 0o700 });
    renameSync(source, target);
  } catch (error) {
    return { error: `could not restore the archive: ${error instanceof Error ? error.message : String(error)}` };
  }
  const restored: SkillLibraryEntry = { ...entry, name, reviewState: "disabled" };
  try {
    const next = { ...readSkillLibraryIndex(root), [name]: restored };
    writeSkillLibraryIndex(root, next);
  } catch (error) {
    try { renameSync(target, source); } catch { /* leave bytes for manual recovery */ }
    return { error: `could not update the skills library index: ${error instanceof Error ? error.message : String(error)}` };
  }
  skillLibraryEvents.emit("invalidate", { kind: "restore", name });
  ledger?.record({
    id: `restore-${randomUUID()}`,
    actor: "user",
    action: "restore",
    name,
    before: restored,
    archiveSha256,
    inverseOf: ledgerEntryId,
  });
  return { restored: true, entry: restored };
}

/** Read-only helper for the UI, so a stale row can be explained without exposing bytes. */
export function archivedSkillExists(name: string, sha256: string, root: string = skillsLibraryRoot()): boolean {
  return Boolean(archivedDirectory(root, name, sha256));
}

export const readArchivedSkill = (name: string, sha256: string, root: string = skillsLibraryRoot()): string | null => {
  const source = archivedDirectory(root, name, sha256);
  if (!source) return null;
  try { return readFileSync(join(source, "SKILL.md"), "utf8"); } catch { return null; }
};

export { readLibrarySkillFile };

// Keep a reference for callers that need to check a restored entry's current bytes.
export const librarySkillDirectoryFor = librarySkillDirectory;

export interface CuratorTelemetryStore {
  all(): Record<string, { useCount: number; viewCount: number; patchCount: number; lastUsedAt?: number }>;
  note(name: string, kind: "view" | "use" | "patch", at: number): void;
}

/** Standalone aggregate counters, shared by the route and any instrumentation callers. */
export function createCuratorTelemetry(path: string): CuratorTelemetryStore {
  let state: Record<string, { useCount: number; viewCount: number; patchCount: number; lastUsedAt?: number }> = {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [name, value] of Object.entries(parsed)) {
        if (!value || typeof value !== "object") continue;
        const row = value as Record<string, unknown>;
        state[name] = {
          useCount: typeof row.useCount === "number" ? row.useCount : 0,
          viewCount: typeof row.viewCount === "number" ? row.viewCount : 0,
          patchCount: typeof row.patchCount === "number" ? row.patchCount : 0,
          ...(typeof row.lastUsedAt === "number" ? { lastUsedAt: row.lastUsedAt } : {}),
        };
      }
    }
  } catch { /* first run */ }
  const save = () => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileAtomic(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  };
  return {
    all: () => ({ ...state }),
    note(name, kind, at) {
      if (!isSkillName(name)) return;
      const current = state[name] ?? { useCount: 0, viewCount: 0, patchCount: 0 };
      state[name] = {
        useCount: current.useCount + (kind === "use" ? 1 : 0),
        viewCount: current.viewCount + (kind === "view" ? 1 : 0),
        patchCount: current.patchCount + (kind === "patch" ? 1 : 0),
        ...(kind === "use" ? { lastUsedAt: at } : current.lastUsedAt ? { lastUsedAt: current.lastUsedAt } : {}),
      };
      save();
    },
  };
}