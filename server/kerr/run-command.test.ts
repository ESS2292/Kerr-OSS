import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCommand, OUTPUT_LIMIT } from "./run-command.ts";

const dir = mkdtempSync(join(tmpdir(), "kerr-run-"));
writeFileSync(join(dir, "hello.txt"), "hi there\n");

describe("one shell command from the composer", () => {
  it("runs in the folder and returns its exit code and output", async () => {
    const out = await runCommand(dir, process.platform === "win32" ? "type hello.txt" : "cat hello.txt");
    expect(out).toMatchObject({ code: 0, timedOut: false });
    expect(out.output).toContain("hi there");
  });
  it("keeps a failing command's code and stderr", async () => {
    const out = await runCommand(dir, "node -e \"console.error('bad'); process.exit(3)\"");
    expect(out.code).toBe(3);
    expect(out.output).toContain("bad");
  });
  it("stops a command that runs too long", async () => {
    const out = await runCommand(dir, "node -e \"setTimeout(() => {}, 10000)\"", { timeoutMs: 300 });
    expect(out.timedOut).toBe(true);
  });
  it("cuts very long output and says so", async () => {
    const out = await runCommand(dir, `node -e "process.stdout.write('x'.repeat(${OUTPUT_LIMIT * 2}))"`);
    expect(out.output.length).toBeLessThanOrEqual(OUTPUT_LIMIT + 80);
    expect(out.truncated).toBe(true);
  });
  it("refuses a folder that does not exist", async () => {
    await expect(runCommand(join(dir, "missing"), "echo hi")).rejects.toThrow(/folder/);
  });
});
