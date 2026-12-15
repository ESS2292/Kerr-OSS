import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, symlinkSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { importEnginesFromOpenMausBot, lastImportReport } from "./engine-import.ts";

const roots: string[] = [];
function dirs() {
  const root = mkdtempSync(join(tmpdir(), "kerr-import-"));
  roots.push(root);
  const ombDir = join(root, ".openmausbot");
  const kerrDir = join(root, ".kerr");
  mkdirSync(kerrDir, { recursive: true });
  return { ombDir, kerrDir };
}
function put(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
function clis(start: Record<string, string> = {}) {
  const saved: Record<string, string> = { ...start };
  return {
    saved,
    currentCli: (id: string) => saved[id],
    setCli: (id: string, cli: string) => { saved[id] = cli; return true; },
  };
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("importEnginesFromOpenMausBot", () => {
  it("copies tools and providers Kerr does not have", async () => {
    const { ombDir, kerrDir } = dirs();
    put(join(ombDir, "tools", "npm", "codex.cmd"), "@node codex");
    put(join(ombDir, "providers", "codex-own", "abc", "codex", "auth.json"), "{}");
    const report = await importEnginesFromOpenMausBot({ ombDir, kerrDir, ...clis() });
    expect(readFileSync(join(kerrDir, "tools", "npm", "codex.cmd"), "utf8")).toBe("@node codex");
    expect(existsSync(join(kerrDir, "providers", "codex-own", "abc", "codex", "auth.json"))).toBe(true);
    expect(report.copied).toEqual(expect.arrayContaining(["tools/npm", "providers/codex-own"]));
  });

  it("leaves caches and models behind and never leaves a half copy", async () => {
    const { ombDir, kerrDir } = dirs();
    put(join(ombDir, "providers", "antigravity", "Profile", "big.bin"), "x");
    put(join(ombDir, "providers", "engine-models", "m.gguf"), "x");
    put(join(ombDir, "tools", "jdk17", "bin", "java"), "x");
    put(join(ombDir, "tools", "npm", "qwen.cmd"), "q");
    put(join(kerrDir, "tools", "npm.kerr-importing", "stale"), "half");
    const report = await importEnginesFromOpenMausBot({ ombDir, kerrDir, ...clis() });
    expect(report.copied).toEqual(["tools/npm"]);
    expect(existsSync(join(kerrDir, "providers", "antigravity"))).toBe(false);
    expect(existsSync(join(kerrDir, "tools", "jdk17"))).toBe(false);
    expect(existsSync(join(kerrDir, "tools", "npm.kerr-importing"))).toBe(false);
    expect(existsSync(join(kerrDir, "tools", "npm", "stale"))).toBe(false);
  });

  it("carries over CLI settings", async () => {
    const { ombDir, kerrDir } = dirs();
    put(join(ombDir, "config.json"), JSON.stringify({ instances: { qwen: { config: { cli: "C:/q/node.exe C:/q/cli.js" } } } }));
    const c = clis();
    const report = await importEnginesFromOpenMausBot({ ombDir, kerrDir, ...c });
    expect(c.saved.qwen).toBe("C:/q/node.exe C:/q/cli.js");
    expect(report.settings).toEqual(["qwen"]);
  });

  it("points copied CLI paths at Kerr's folder, never OpenMausBot's", async () => {
    const { ombDir, kerrDir } = dirs();
    put(join(ombDir, "config.json"), JSON.stringify({ instances: { codex: { config: { cli: `${join(ombDir, "tools", "npm", "codex.cmd")}` } } } }));
    const c = clis();
    await importEnginesFromOpenMausBot({ ombDir, kerrDir, ...c });
    expect(c.saved.codex).toBe(join(kerrDir, "tools", "npm", "codex.cmd"));
  });

  it("never overwrites", async () => {
    const { ombDir, kerrDir } = dirs();
    put(join(ombDir, "tools", "npm", "codex.cmd"), "omb");
    put(join(kerrDir, "tools", "npm", "codex.cmd"), "kerr");
    put(join(ombDir, "config.json"), JSON.stringify({ instances: { qwen: { config: { cli: "omb-qwen" } } } }));
    const c = clis({ qwen: "kerr-qwen" });
    const report = await importEnginesFromOpenMausBot({ ombDir, kerrDir, ...c });
    expect(readFileSync(join(kerrDir, "tools", "npm", "codex.cmd"), "utf8")).toBe("kerr");
    expect(c.saved.qwen).toBe("kerr-qwen");
    expect(report.skipped).toEqual(expect.arrayContaining([{ what: "tools/npm", why: "already present" }, { what: "qwen", why: "already set" }]));
  });

  it("skips what is missing", async () => {
    const { ombDir, kerrDir } = dirs();
    const report = await importEnginesFromOpenMausBot({ ombDir, kerrDir, ...clis() });
    expect(report).toMatchObject({ ran: true, copied: [], settings: [], skipped: [{ what: "OpenMausBot", why: "not found" }] });
  });

  it("is idempotent and remembers the last report", async () => {
    const { ombDir, kerrDir } = dirs();
    put(join(ombDir, "tools", "npm", "codex.cmd"), "x");
    await importEnginesFromOpenMausBot({ ombDir, kerrDir, ...clis() });
    const second = await importEnginesFromOpenMausBot({ ombDir, kerrDir, ...clis() });
    expect(second.copied).toEqual([]);
    expect(lastImportReport(kerrDir)).toEqual(second);
  });

  it("ignores an unreadable OpenMausBot config", async () => {
    const { ombDir, kerrDir } = dirs();
    put(join(ombDir, "config.json"), "{not json");
    const report = await importEnginesFromOpenMausBot({ ombDir, kerrDir, ...clis() });
    expect(report.skipped).toContainEqual({ what: "OpenMausBot settings", why: "unreadable" });
  });
  it("makes links again instead of failing on them, and drops dangling ones", async () => {
    const { ombDir, kerrDir } = dirs();
    const outside = join(dirname(ombDir), "dot-codex", ".sandbox");
    put(join(outside, "state"), "s");
    put(join(ombDir, "providers", "codex-own", "abc", "codex", "auth.json"), "{}");
    symlinkSync(outside, join(ombDir, "providers", "codex-own", "abc", "codex", ".sandbox"), "junction");
    symlinkSync(join(dirname(ombDir), "missing"), join(ombDir, "providers", "codex-own", "abc", "codex", "gone"), "junction");
    const report = await importEnginesFromOpenMausBot({ ombDir, kerrDir, ...clis() });
    const copied = join(kerrDir, "providers", "codex-own", "abc", "codex");
    expect(report.copied).toContain("providers/codex-own");
    expect(lstatSync(join(copied, ".sandbox")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(copied, ".sandbox", "state"), "utf8")).toBe("s");
    expect(existsSync(join(copied, "gone"))).toBe(false);
    expect(readFileSync(join(copied, "auth.json"), "utf8")).toBe("{}");
  });
});
