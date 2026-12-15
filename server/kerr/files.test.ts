import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { listDir, readText, writeText, MAX_READ } from "./files.ts";

let root = "", outside = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kerr-files-"));
  outside = mkdtempSync(join(tmpdir(), "kerr-outside-"));
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "node_modules"));
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(root, "README.md"), "# hi\n");
  writeFileSync(join(root, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
  writeFileSync(join(outside, "secret.txt"), "nope");
});

describe("files inside a session folder", () => {
  it("lists one folder, folders first, without .git and node_modules", () => {
    const out = listDir(root, "");
    expect(out.ok && out.entries.map((e) => `${e.kind}:${e.name}`)).toEqual(["dir:src", "file:logo.png", "file:README.md"]);
    const sub = listDir(root, "src");
    expect(sub.ok && sub.entries.map((e) => e.path)).toEqual(["src/a.ts"]);
  });

  it("refuses paths that leave the folder, including through a link", () => {
    expect(listDir(root, "..").ok).toBe(false);
    expect(readText(root, "../" + outside.split(/[\\/]/).pop() + "/secret.txt").ok).toBe(false);
    symlinkSync(outside, join(root, "escape"), "junction");
    expect(readText(root, "escape/secret.txt").ok).toBe(false);
    expect(listDir(root, "escape").ok).toBe(false);
  });

  it("reads text, refuses binary and files over the limit", () => {
    const text = readText(root, "src/a.ts");
    expect(text).toEqual({ ok: true, text: "export const a = 1;\n" });
    const bin = readText(root, "logo.png");
    expect(bin.ok === false && bin.error).toMatch(/not a text file/);
    writeFileSync(join(root, "big.txt"), "x".repeat(MAX_READ + 1));
    const big = readText(root, "big.txt");
    expect(big.ok === false && big.error).toMatch(/too large/);
  });

  it("saves only when the file is still what the editor loaded", () => {
    expect(writeText(root, "src/a.ts", "export const a = 2;\n", "export const a = 1;\n")).toEqual({ ok: true });
    expect(readFileSync(join(root, "src", "a.ts"), "utf8")).toBe("export const a = 2;\n");
    const stale = writeText(root, "src/a.ts", "export const a = 3;\n", "export const a = 1;\n");
    expect(stale).toEqual({ ok: false, error: "The file changed since you opened it", status: 409 });
    expect(writeText(root, "src/new.ts", "x\n", null)).toEqual({ ok: true });
    expect(writeText(root, "src/new.ts", "y\n", null).ok).toBe(false);
    expect(writeText(root, "../x.ts", "y", null).ok).toBe(false);
  });
});
