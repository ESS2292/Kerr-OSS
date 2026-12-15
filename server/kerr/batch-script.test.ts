import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runBatchScript } from "./batch-script.ts";

describe("runBatchScript", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("batches listDir, grep, and readFile in a single sandboxed call", () => {
    const root = mkdtempSync(join(tmpdir(), "kerr-ptc-"));
    dirs.push(root);
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "a.ts"), "export const magic = 42;\n");
    writeFileSync(join(root, ".env"), "SECRET_KEY=do-not-read\n");

    const res = runBatchScript(root, `
      const files = listDir("src");
      const hits = grep("magic", "src");
      const content = readFile("src/a.ts", 5);
      return { count: files.length, hits, content };
    `);
    expect(res.ok).toBe(true);
    expect(res.output).toEqual({
      count: 1,
      hits: [{ file: "src/a.ts", line: 1, text: "export const magic = 42;" }],
      content: "export const magic = 42;\n",
    });
  });

  it("blocks path traversal, secret files, and Node globals like process/require", () => {
    const root = mkdtempSync(join(tmpdir(), "kerr-ptc-"));
    dirs.push(root);
    writeFileSync(join(root, ".env"), "SECRET=1\n");

    expect(runBatchScript(root, `return readFile("../outside.txt");`).ok).toBe(false);
    expect(runBatchScript(root, `return readFile(".env");`).ok).toBe(false);
    expect(runBatchScript(root, `return typeof process;`).output).toBe("undefined");
    expect(runBatchScript(root, `return typeof require;`).output).toBe("undefined");
  });
});
