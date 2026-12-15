import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { SkillLibraryEntry, LibraryReviewState } from "../skill-library.ts";
import { readSkillLibraryIndex, retireLibrarySkill, skillsLibraryRoot } from "../skill-library.ts";
import { createCuratorLedger, planCuratorActions, restoreRetiredLibrarySkill, type CuratorAction, type CuratorPolicy, type CuratorSignal } from "../skill-curator.ts";
import { isSkillName } from "../../shared/skill-md.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const KERR_CURATOR_PATH = "/api/kerr/curator";
export const KERR_CURATOR_ACTION_PATH = "/api/kerr/curator/action";
export const KERR_CURATOR_RESTORE_PATH = "/api/kerr/curator/restore";

export interface CuratorDeps {
  dataDir: string;
  routineSkills(): ReadonlySet<string>;
  telemetry(): Record<string, { useCount: number; viewCount: number; patchCount: number; lastUsedAt?: number }>;
  noteTelemetry(name: string, kind: "view" | "use" | "patch", at: number): void;
}

const DEFAULT_POLICY: CuratorPolicy = { staleAfterDays: 14, archiveAfterDays: 30 };

function paths(dataDir: string) {
  return {
    root: skillsLibraryRoot(dataDir),
    ledgerPath: `${skillsLibraryRoot(dataDir)}/.curator-ledger.json`,
  };
}

function signalFor(entry: { name: string; importedAt: string }, telemetry: Record<string, { useCount?: number; lastUsedAt?: number }>, routineSkills: ReadonlySet<string>, stored: Record<string, CuratorFlags>): CuratorSignal {
  const flags = stored[entry.name] ?? {};
  const stats = telemetry[entry.name] ?? {};
  const imported = Date.parse(entry.importedAt);
  return {
    name: entry.name,
    createdAt: Number.isFinite(imported) ? imported : 0,
    lastUsedAt: stats.lastUsedAt,
    useCount: stats.useCount ?? 0,
    pinned: flags.pinned === true,
    locked: flags.locked === true,
    routineReferenced: routineSkills.has(entry.name),
  };
}

interface CuratorFlags {
  pinned?: boolean;
  locked?: boolean;
  stale?: boolean;
  archived?: boolean;
  archivedSha256?: string;
  archivedAt?: number;
}

function readFlags(dataDir: string): Record<string, CuratorFlags> {
  try {
    const parsed = JSON.parse(readFileSync(`${skillsLibraryRoot(dataDir)}/.curator-flags.json`, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, CuratorFlags> : {};
  } catch { return {}; }
}

function writeFlags(dataDir: string, flags: Record<string, CuratorFlags>): void {
  const path = `${skillsLibraryRoot(dataDir)}/.curator-flags.json`;
  mkdirSync(skillsLibraryRoot(dataDir), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(flags, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

function curatorEntries(dataDir: string, telemetry: Record<string, { useCount: number; viewCount: number; patchCount: number; lastUsedAt?: number }>, routineSkills: ReadonlySet<string>) {
  const { root } = paths(dataDir);
  const flags = readFlags(dataDir);
  const index = readSkillLibraryIndex(root);
  const active = Object.values(index).map((entry) => {
    const signal = signalFor(entry, telemetry, routineSkills, flags);
    const state = flags[entry.name]?.stale ? "stale" : "active";
    return { name: entry.name, description: entry.description, state, pinned: signal.pinned, locked: signal.locked, routineReferenced: signal.routineReferenced, useCount: signal.useCount, lastUsedAt: signal.lastUsedAt, sha256: entry.sha256 };
  });
  const archived = Object.entries(flags)
    .filter(([, flag]) => flag.archived)
    .map(([name, flag]) => ({ name, description: "", state: "archived", pinned: flag.pinned === true, locked: flag.locked === true, routineReferenced: routineSkills.has(name), useCount: telemetry[name]?.useCount ?? 0, lastUsedAt: telemetry[name]?.lastUsedAt, sha256: flag.archivedSha256 ?? "" }));
  return { active, archived, flags };
}

function policySuggestions(dataDir: string, telemetry: Record<string, { useCount?: number; lastUsedAt?: number }>, routineSkills: ReadonlySet<string>): CuratorAction[] {
  const { root } = paths(dataDir);
  const flags = readFlags(dataDir);
  const index = readSkillLibraryIndex(root);
  const signals = Object.values(index).map((entry) => signalFor(entry, telemetry, routineSkills, flags));
  return planCuratorActions(signals, DEFAULT_POLICY, Date.now());
}

export function createKerrCuratorRoutes(deps: CuratorDeps): RouteHandler {
  const { root, ledgerPath } = paths(deps.dataDir);
  const ledger = createCuratorLedger(ledgerPath);
  return async ({ path, method, json, res, readBody, req }) => {
    if (path === KERR_CURATOR_PATH && method === "GET") {
      const telemetry = deps.telemetry();
      const routineSkills = deps.routineSkills();
      const { active, archived } = curatorEntries(deps.dataDir, telemetry, routineSkills);
      for (const entry of active) deps.noteTelemetry(entry.name, "view", Date.now());
      return json(res, 200, {
        entries: [...active, ...archived],
        policy: DEFAULT_POLICY,
        dryRun: true,
        suggestions: policySuggestions(deps.dataDir, telemetry, routineSkills),
      });
    }
    if (path === KERR_CURATOR_ACTION_PATH && method === "POST") {
      let raw: unknown;
      try { raw = await readBody(req, 8_192); } catch { return json(res, 400, { error: "Send a curator action." }); }
      const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const name = typeof body.name === "string" ? body.name : "";
      const action = body.action;
      if (action === "apply-policy") {
        const suggestions = policySuggestions(deps.dataDir, deps.telemetry(), deps.routineSkills());
        const flags = readFlags(deps.dataDir);
        const index = readSkillLibraryIndex(root);
        const applied: CuratorAction[] = [];
        for (const suggestion of suggestions) {
          const entry = index[suggestion.name];
          if (!entry) continue;
          if (suggestion.action === "mark-stale") {
            flags[suggestion.name] = { ...flags[suggestion.name], stale: true };
            ledger.record({ id: `stale-${Date.now()}-${suggestion.name}`, actor: "curator", action: "mark-stale", name: suggestion.name, before: entry, archiveSha256: entry.sha256 });
            applied.push(suggestion);
          } else if (suggestion.action === "archive") {
            const retired = retireLibrarySkill(suggestion.name, entry.sha256, root);
            if (!("retired" in retired)) continue;
            flags[suggestion.name] = { ...flags[suggestion.name], stale: false, archived: true, archivedSha256: entry.sha256, archivedAt: Date.now() };
            ledger.record({ id: `archive-${Date.now()}-${suggestion.name}`, actor: "curator", action: "archive", name: suggestion.name, before: entry, archiveSha256: entry.sha256 });
            applied.push(suggestion);
          }
        }
        writeFlags(deps.dataDir, flags);
        return json(res, 200, { applied });
      }
      if (!isSkillName(name)) return json(res, 400, { error: "invalid skill name" });
      const { flags } = curatorEntries(deps.dataDir, deps.telemetry(), deps.routineSkills());
      const entry = readSkillLibraryIndex(root)[name];
      if (!entry) return json(res, 404, { error: "no such library skill" });
      if (action === "pin" || action === "unpin" || action === "lock" || action === "unlock") {
        flags[name] = { ...flags[name], ...(action === "pin" ? { pinned: true } : action === "unpin" ? { pinned: false } : action === "lock" ? { locked: true } : { locked: false }) };
        writeFlags(deps.dataDir, flags);
        return json(res, 200, { ok: true });
      }
      if (action === "keep") {
        flags[name] = { ...flags[name], stale: false };
        writeFlags(deps.dataDir, flags);
        ledger.record({ id: `keep-${Date.now()}`, actor: "user", action: "keep", name, before: entry, archiveSha256: entry.sha256 });
        return json(res, 200, { ok: true });
      }
      if (action === "archive") {
        const retired = retireLibrarySkill(name, entry.sha256, root);
        if ("stale" in retired) return json(res, 409, { error: "the skill changed; reload first" });
        if ("error" in retired) return json(res, 400, { error: retired.error });
        flags[name] = { ...flags[name], stale: false, archived: true, archivedSha256: entry.sha256, archivedAt: Date.now() };
        writeFlags(deps.dataDir, flags);
        ledger.record({ id: `archive-${Date.now()}`, actor: "user", action: "archive", name, before: entry, archiveSha256: entry.sha256 });
        return json(res, 200, { ok: true });
      }
      return json(res, 400, { error: "unknown curator action" });
    }
    if (path === KERR_CURATOR_RESTORE_PATH && method === "POST") {
      let raw: unknown;
      try { raw = await readBody(req, 4_096); } catch { return json(res, 400, { error: "Send a skill name." }); }
      const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const name = typeof body.name === "string" ? body.name : "";
      if (!isSkillName(name)) return json(res, 400, { error: "invalid skill name" });
      const flags = readFlags(deps.dataDir);
      const flag = flags[name];
      if (!flag?.archived || !flag.archivedSha256) return json(res, 404, { error: "no archived skill with that name" });
      const restored = restoreRetiredLibrarySkill(name, flag.archivedSha256, root, ledger);
      if ("error" in restored) return json(res, 400, { error: restored.error });
      if ("stale" in restored) return json(res, 409, { error: "the archive changed" });
      flags[name] = { ...flags[name], archived: false, stale: false };
      writeFlags(deps.dataDir, flags);
      return json(res, 200, { ok: true, name });
    }
    return PASS;
  };
}

// Ensure a type-only import stays meaningful when the route wires review state elsewhere.
export type CuratorReviewState = LibraryReviewState;
export type CuratorEntry = SkillLibraryEntry;
export type { CuratorAction, CuratorSignal };