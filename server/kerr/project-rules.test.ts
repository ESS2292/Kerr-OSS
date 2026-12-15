import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readRules, writeRules } from "./project-rules.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const dir = () => { const d = mkdtempSync(join(tmpdir(), "kerr-rules-")); roots.push(d); return d; };

describe("project rules", () => {
  it("starts empty, writes AGENTS.md and a CLAUDE.md that imports it", () => {
    const d = dir();
    expect(readRules(d)).toEqual({ text: "", exists: false, claude: "missing" });
    expect(writeRules(d, "Use pnpm.\r\nRun tests.   ").ok).toBe(true);
    expect(readFileSync(join(d, "AGENTS.md"), "utf8")).toBe("Use pnpm.\nRun tests.\n");
    expect(readFileSync(join(d, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n");
    expect(readRules(d)).toEqual({ text: "Use pnpm.\nRun tests.\n", exists: true, claude: "linked" });
  });
  it("keeps a CLAUDE.md's own content and adds the import once", () => {
    const d = dir();
    writeFileSync(join(d, "CLAUDE.md"), "# Claude notes\nPrefer small commits.\n");
    expect(readRules(d)?.claude).toBe("own-content");
    writeRules(d, "Rules");
    writeRules(d, "Rules 2");
    expect(readFileSync(join(d, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n\n# Claude notes\nPrefer small commits.\n");
  });
  it("refuses a missing folder or a huge file", () => {
    expect(readRules(join(tmpdir(), "no-such-kerr-dir"))).toBeNull();
    expect(writeRules(dir(), "x".repeat(300 * 1024))).toEqual({ ok: false, reason: "The rules file is too long (256 KB at most)." });
  });
});
