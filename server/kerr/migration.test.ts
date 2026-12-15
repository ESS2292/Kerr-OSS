import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readMigrationCandidate, scanMigrationSources } from "./migration.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function home(): string {
  const root = mkdtempSync(join(tmpdir(), "kerr-migration-"));
  roots.push(root);
  return root;
}

describe("migration sources", () => {
  it("finds markdown from Claude Code, Codex and Cursor without reading config secrets", () => {
    const root = home();
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(join(root, ".claude", "CLAUDE.md"), "Use pnpm.");
    writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ apiKey: "secret" }));
    mkdirSync(join(root, ".codex"), { recursive: true });
    writeFileSync(join(root, ".codex", "AGENTS.md"), "Run the tests.");
    mkdirSync(join(root, ".cursor", "rules"), { recursive: true });
    writeFileSync(join(root, ".cursor", "rules", "style.mdc"), "Use two spaces.");

    const found = scanMigrationSources(root);
    const byTitle = Object.fromEntries(found.map((c) => [c.title, c]));
    expect(byTitle.CLAUDE).toMatchObject({ harness: "Claude Code", kind: "memory", content: "Use pnpm." });
    expect(byTitle["AGENTS.md"] ?? byTitle.AGENTS).toMatchObject({ harness: "Codex", kind: "memory" });
    expect(byTitle.style).toMatchObject({ harness: "Cursor", kind: "memory" });
    expect(byTitle.settings).toMatchObject({ harness: "Claude Code", kind: "config" });
    expect(byTitle.settings?.content).toBeUndefined();
    expect(JSON.stringify(found)).not.toContain("secret");
  });

  it("reads a candidate by id and refuses unknown ids", () => {
    const root = home();
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(join(root, ".claude", "CLAUDE.md"), "Use pnpm.");
    const [candidate] = scanMigrationSources(root);
    expect(readMigrationCandidate(root, candidate!.id)?.content).toBe("Use pnpm.");
    expect(readMigrationCandidate(root, "not-real")).toBeNull();
  });

  it("reads only files offered by the scan, never arbitrary markdown beside a harness", () => {
    const root = home();
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(join(root, ".claude", "CLAUDE.md"), "Use pnpm.");
    writeFileSync(join(root, ".claude", "private-notes.md"), "apiKey: secret");
    const id = Buffer.from(".claude/private-notes.md", "utf8").toString("base64url");
    expect(readMigrationCandidate(root, id)).toBeNull();
    expect(JSON.stringify(scanMigrationSources(root))).not.toContain("private-notes");
  });

  it("returns nothing when no harness files exist", () => {
    expect(scanMigrationSources(home())).toEqual([]);
  });
});
