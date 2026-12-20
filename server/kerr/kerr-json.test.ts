import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  findProjectScript,
  KERR_JSON_FILENAME,
  readKerrProjectConfig,
  settleScripts,
  validateKerrProjectConfig,
  worktreeCreateScripts,
} from "./kerr-json.ts";
import { createScratchWorkspace, isScratchWorkspace, listProjects } from "./projects.ts";

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("kerr.json project config", () => {
  it("returns found=false when kerr.json is absent", () => {
    const dir = tempDir("kerr-json-absent-");
    const res = readKerrProjectConfig(dir);
    expect(res.found).toBe(false);
    expect(res.config).toBeNull();
  });

  it("parses valid kerr.json, auto-generates unique script ids, and filters lifecycle hooks", () => {
    const dir = tempDir("kerr-json-valid-");
    writeFileSync(
      join(dir, KERR_JSON_FILENAME),
      JSON.stringify({
        iconPath: "assets/logo.svg",
        defaultWorktreeMode: "worktree",
        scripts: [
          { name: "Setup", command: "pnpm install", icon: "configure", runOnWorktreeCreate: true, async: false },
          { name: "Dev Server", command: "pnpm dev", icon: "play", previewUrl: "http://127.0.0.1:5173", stopOnSettle: true },
          { name: "Dev Server", command: "pnpm dev:alt", icon: "play" },
          { name: "Test", command: "pnpm test", icon: "test", runOnSettle: true },
        ],
      }),
    );

    const res = readKerrProjectConfig(dir);
    expect(res.found).toBe(true);
    if (!res.found) return;
    expect(res.error).toBeUndefined();
    expect(res.config?.defaultWorktreeMode).toBe("worktree");
    expect(res.config?.scripts.map((s) => s.id)).toEqual(["setup", "dev-server", "dev-server-2", "test"]);
    expect(findProjectScript(res.config!, "dev-server")?.previewUrl).toBe("http://127.0.0.1:5173");
    expect(worktreeCreateScripts(res.config).map((s) => s.id)).toEqual(["setup"]);
    expect(settleScripts(res.config).map((s) => s.id)).toEqual(["test"]);
  });

  it("rejects path traversal in iconPath/ignoreRepositories and unsafe previewUrl schemes", () => {
    expect(validateKerrProjectConfig({ iconPath: "../secret.png" }).ok).toBe(false);
    expect(validateKerrProjectConfig({ ignoreRepositories: ["../../outside"] }).ok).toBe(false);
    expect(
      validateKerrProjectConfig({
        scripts: [{ name: "Bad", command: "echo hi", previewUrl: "javascript:alert(1)" }],
      }).ok,
    ).toBe(false);
    expect(validateKerrProjectConfig({ unknownField: 123 }).ok).toBe(false);
  });

  it("reports parse errors without throwing", () => {
    const dir = tempDir("kerr-json-bad-");
    writeFileSync(join(dir, KERR_JSON_FILENAME), "{ broken json");
    const res = readKerrProjectConfig(dir);
    expect(res.found).toBe(true);
    if (!res.found) return;
    expect(res.config).toBeNull();
    expect(res.error).toBeTruthy();
  });
});

describe("No project scratch workspaces", () => {
  it("creates an isolated scratch directory under dataDir/kerr/scratch and lists it as scratch", async () => {
    const dataDir = tempDir("kerr-scratch-data-");
    mkdirSync(dataDir, { recursive: true });
    const created = createScratchWorkspace(dataDir, "Quick Brainstorm");
    expect(created.ok).toBe(true);
    expect(isScratchWorkspace(created.path, dataDir)).toBe(true);
    expect(created.name).toContain("Scratch");

    const listed = await listProjects(dataDir, []);
    const found = listed.find((p) => p.path === created.path);
    expect(found).toBeDefined();
    expect(found?.scratch).toBe(true);
    expect(found?.git).toBe(false);
  });
});
