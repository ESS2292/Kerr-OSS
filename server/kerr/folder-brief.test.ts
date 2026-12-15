import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { folderBriefPrompt } from "./folder-brief.ts";

describe("folderBriefPrompt", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("prefers AGENTS.md over HANDOFF.md in the working folder", () => {
    const root = mkdtempSync(join(tmpdir(), "kerr-brief-"));
    dirs.push(root);
    writeFileSync(join(root, ".git"), "");
    writeFileSync(join(root, "HANDOFF.md"), "handoff rules");
    writeFileSync(join(root, "AGENTS.md"), "agents rules");
    const out = folderBriefPrompt(root);
    expect(out).toContain("AGENTS.md");
    expect(out).toContain("agents rules");
    expect(out).not.toContain("handoff rules");
  });

  it("walks up to repo root to find HANDOFF.md and caps long files", () => {
    const root = mkdtempSync(join(tmpdir(), "kerr-brief-"));
    dirs.push(root);
    writeFileSync(join(root, ".git"), "");
    writeFileSync(join(root, "HANDOFF.md"), "Rule: ".repeat(1000));
    const sub = join(root, "server", "kerr");
    mkdirSync(sub, { recursive: true });
    const out = folderBriefPrompt(sub, 200);
    expect(out).toContain("HANDOFF.md");
    expect(out.length).toBeLessThan(300);
    expect(out.endsWith("…")).toBe(true);
  });

  it("returns empty string when no guide file exists", () => {
    const root = mkdtempSync(join(tmpdir(), "kerr-brief-"));
    dirs.push(root);
    writeFileSync(join(root, ".git"), "");
    expect(folderBriefPrompt(root)).toBe("");
  });
});
