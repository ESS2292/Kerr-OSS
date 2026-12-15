import { describe, expect, it } from "vitest";
import { agentNameFor, buildImportPlan, type MigrationCandidate } from "./migration-plan";

const candidate = (over: Partial<MigrationCandidate>): MigrationCandidate => ({
  id: "a", harness: "Claude Code", kind: "memory", title: "CLAUDE", path: "/home/me/.claude/CLAUDE.md",
  bytes: 12, preview: "Use pnpm", content: "Use pnpm for tests.", ...over,
});

describe("migration plan", () => {
  it("turns selected markdown into agent imports", () => {
    const plan = buildImportPlan([candidate({})]);
    expect(plan).toEqual([{
      sourceId: "a",
      name: "Claude Code · CLAUDE",
      section: "Imported",
      title: "Imported from Claude Code",
      description: "/home/me/.claude/CLAUDE.md",
      soul: "Use pnpm for tests.",
    }]);
  });

  it("skips config files so secrets are not imported", () => {
    const plan = buildImportPlan([candidate({ id: "b", kind: "config", title: "settings", content: undefined })]);
    expect(plan).toEqual([]);
  });

  it("sanitizes agent names", () => {
    expect(agentNameFor("Codex", " AGENTS.md ")).toBe("Codex · AGENTS.md");
  });
});
