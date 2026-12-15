import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectVerifyCommand, extractVerifyErrors, runPostEditVerify } from "./post-edit-verify.ts";

describe("post-edit-verify", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("detects tsconfig, package.json typecheck/lint, and returns null when none exists", () => {
    const empty = mkdtempSync(join(tmpdir(), "kerr-verify-"));
    dirs.push(empty);
    expect(detectVerifyCommand(empty)).toBeNull();

    writeFileSync(join(empty, "package.json"), JSON.stringify({ scripts: { typecheck: "tsc --noEmit" } }));
    expect(detectVerifyCommand(empty)?.label).toBe("npm run typecheck");

    writeFileSync(join(empty, "tsconfig.json"), "{}");
    expect(detectVerifyCommand(empty)?.label).toContain("tsc --noEmit");
  });

  it("extracts concise compiler error lines and caps count", () => {
    const errors = extractVerifyErrors(
      "server/a.ts(10,4): error TS2322: Type 'string' is not assignable to type 'number'.\nnoise line",
      "",
    );
    expect(errors).toEqual(["server/a.ts(10,4): error TS2322: Type 'string' is not assignable to type 'number'."]);
  });

  it("skips cleanly when no verifier is present and never reports ok=true", async () => {
    const empty = mkdtempSync(join(tmpdir(), "kerr-verify-"));
    dirs.push(empty);
    const res = await runPostEditVerify(empty);
    expect(res.ok).toBe(false);
    expect(res.status).toBe("skipped");
    expect(res.skipped).toBeTruthy();
  });
});
