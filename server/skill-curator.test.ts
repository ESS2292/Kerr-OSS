import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { installLibrarySkill, readLibrarySkillFile, readSkillLibraryIndex, retireLibrarySkill } from "./skill-library.ts";
import {
  createCuratorLedger,
  restoreRetiredLibrarySkill,
  routineSkillReferences,
  planCuratorActions,
  type CuratorSignal,
} from "./skill-curator.ts";

const dirs: string[] = [];
function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const NOW = Date.parse("2026-12-08T00:00:00Z");
const DAY = 86_400_000;

function skill(root: string, name: string, body = "Do the thing."): string {
  const installed = installLibrarySkill({
    name,
    instructions: `---\nname: ${name}\ndescription: ${name}\n---\n\n${body}\n`,
    source: "test",
    root,
  });
  if ("error" in installed) throw new Error(installed.error);
  return installed.sha256;
}

function signal(over: Partial<CuratorSignal> = {}): CuratorSignal {
  return {
    name: "weekly-summary",
    createdAt: NOW - 60 * DAY,
    lastUsedAt: NOW - 40 * DAY,
    useCount: 0,
    pinned: false,
    locked: false,
    routineReferenced: false,
    ...over,
  };
}

describe("curator policy", () => {
  it("finds skills named in saved routine prompts without matching longer words", () => {
    const prompts = ["Run the weekly-summary skill, then deploy.", "Use deploy-checks after release."];
    expect([...routineSkillReferences(prompts, ["weekly-summary", "deploy", "unused"])]).toEqual(["weekly-summary", "deploy"]);
  });

  it("marks stale after 14 days and archives after 30 days", () => {
    const actions = planCuratorActions([
      signal({ name: "fresh", lastUsedAt: NOW - 2 * DAY, useCount: 4 }),
      signal({ name: "stale", lastUsedAt: NOW - 20 * DAY }),
      signal({ name: "old", lastUsedAt: NOW - 40 * DAY }),
    ], { staleAfterDays: 14, archiveAfterDays: 30 }, NOW);
    expect(actions).toEqual([
      { name: "old", action: "archive", reason: "unused for 40 days" },
      { name: "stale", action: "mark-stale", reason: "unused for 20 days" },
    ]);
  });

  it("protects pinned, locked, and routine-referenced skills", () => {
    const actions = planCuratorActions([
      signal({ name: "pinned", pinned: true }),
      signal({ name: "locked", locked: true }),
      signal({ name: "routine", routineReferenced: true }),
    ], { staleAfterDays: 14, archiveAfterDays: 30 }, NOW);
    expect(actions).toEqual([]);
  });

  it("gives a never-used skill a grace period before archiving", () => {
    const actions = planCuratorActions([
      signal({ name: "new", createdAt: NOW - 10 * DAY, lastUsedAt: undefined, useCount: 0 }),
    ], { staleAfterDays: 14, archiveAfterDays: 30 }, NOW);
    expect(actions).toEqual([]);
  });
});

describe("curator archive and restore", () => {
  it("archives exact bytes and restores them", () => {
    const root = temp("kerr-curator-");
    const sha = skill(root, "weekly-summary", "Original instructions.");
    const ledger = createCuratorLedger(join(temp("kerr-curator-ledger-"), "ledger.json"));
    const entry = readSkillLibraryIndex(root)["weekly-summary"]!;
    const retired = retireLibrarySkill("weekly-summary", entry.sha256, root);
    expect(retired).toEqual({ retired: true });
    ledger.record({
      id: "entry-1",
      at: NOW,
      actor: "curator",
      action: "archive",
      name: "weekly-summary",
      before: entry,
      archiveSha256: sha,
    });
    const restored = restoreRetiredLibrarySkill("weekly-summary", sha, root, ledger, "entry-1");
    expect(restored).toMatchObject({ restored: true });
    expect(readLibrarySkillFile("weekly-summary", root)).toContain("Original instructions.");
    expect(ledger.list()[0]).toMatchObject({ action: "archive", name: "weekly-summary" });
    expect(ledger.list()[0]!.inverseOf).toBeUndefined();
    expect(ledger.list()[1]).toMatchObject({ action: "restore", name: "weekly-summary", inverseOf: "entry-1" });
  });

  it("refuses to restore a name that is already present", () => {
    const root = temp("kerr-curator-");
    const sha = skill(root, "weekly-summary");
    expect(restoreRetiredLibrarySkill("weekly-summary", sha, root, createCuratorLedger(join(temp("kerr-curator-ledger-"), "ledger.json")), "missing"))
      .toEqual({ error: "a skill with that name is already in the library" });
  });

  it("refuses a stale archive hash", () => {
    const root = temp("kerr-curator-");
    const sha = skill(root, "weekly-summary");
    const entry = readSkillLibraryIndex(root)["weekly-summary"]!;
    retireLibrarySkill("weekly-summary", entry.sha256, root);
    const result = restoreRetiredLibrarySkill("weekly-summary", `${sha}00`, root, createCuratorLedger(join(temp("kerr-curator-ledger-"), "ledger.json")), "missing");
    expect(result).toEqual({ error: "the archived skill bytes were not found" });
  });

  it("records telemetry without prompt text", () => {
    const root = temp("kerr-curator-");
    const file = join(root, "telemetry.json");
    const ledger = createCuratorLedger(file);
    ledger.noteUse("weekly-summary", "use", NOW, "private prompt text must not be stored");
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("private prompt text");
    expect(JSON.parse(text).telemetry["weekly-summary"]).toMatchObject({ useCount: 1, lastUsedAt: NOW });
  });
});