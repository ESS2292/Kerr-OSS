import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  compareFrozenPaths,
  createGoalGateStore,
  runGoalGates,
  snapshotFrozenPaths,
  type GoalGateSpec,
} from "./goal-gates.ts";

const dirs: string[] = [];
function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function gate(overrides: Partial<GoalGateSpec> = {}): GoalGateSpec {
  return {
    id: "tests",
    command: `node -e "process.exit(0)"`,
    cwd: process.cwd(),
    timeoutMs: 5_000,
    retries: 0,
    freezePaths: [],
    createdAt: 1,
    ...overrides,
  };
}

describe("frozen verification inputs", () => {
  it("detects changed, added, and removed files while ignoring cache directories", () => {
    const root = temp("kerr-freeze-");
    mkdirSync(join(root, "tests", "fixtures"), { recursive: true });
    mkdirSync(join(root, "tests", "__pycache__"), { recursive: true });
    writeFileSync(join(root, "tests", "auth.test.ts"), "expect(true).toBe(true)\n");
    writeFileSync(join(root, "tests", "fixtures", "user.json"), "{}\n");
    writeFileSync(join(root, "tests", "__pycache__", "auth.pyc"), "cache");

    const manifest = snapshotFrozenPaths(root, ["tests"]);
    writeFileSync(join(root, "tests", "auth.test.ts"), "expect(true).toBe(false)\n");
    writeFileSync(join(root, "tests", "fixtures", "extra.json"), "{}\n");
    rmSync(join(root, "tests", "fixtures", "user.json"));
    writeFileSync(join(root, "tests", "__pycache__", "auth.pyc"), "changed cache");

    const changes = compareFrozenPaths(manifest);
    expect(changes).toEqual([
      { path: "tests/auth.test.ts", kind: "changed" },
      { path: "tests/fixtures/extra.json", kind: "added" },
      { path: "tests/fixtures/user.json", kind: "removed" },
    ]);
  });

  it("refuses missing paths and paths outside the root", () => {
    const root = temp("kerr-freeze-root-");
    expect(() => snapshotFrozenPaths(root, ["missing"])).toThrow(/does not exist/i);
    expect(() => snapshotFrozenPaths(root, [".."])).toThrow(/outside/i);
  });
});

describe("goal gate execution", () => {
  it("passes a zero exit and keeps a bounded output tail", async () => {
    const result = await runGoalGates([
      gate({ command: `node -e "console.log('a'.repeat(5000)); console.log('done')"` }),
    ], { outputTailChars: 40 });
    expect(result[0]).toMatchObject({ id: "tests", status: "passed", exitCode: 0, attempts: 1 });
    expect(result[0]!.outputTail.length).toBeLessThanOrEqual(40);
    expect(result[0]!.outputTail).toContain("done");
  });

  it("retries a failing gate and reports the real exit code", async () => {
    const root = temp("kerr-gate-fail-");
    writeFileSync(join(root, "fail.cjs"), "console.error('nope'); process.exit(7);\n");
    const result = await runGoalGates([
      gate({ cwd: root, command: "node fail.cjs", retries: 2 }),
    ], { outputTailChars: 200 });
    expect(result[0]).toMatchObject({ status: "failed", exitCode: 7, attempts: 3 });
    expect(result[0]!.outputTail).toContain("nope");
  });

  it("fails a changed freeze without running the command", async () => {
    const root = temp("kerr-freeze-run-");
    writeFileSync(join(root, "check.txt"), "original");
    const spec = gate({ cwd: root, freezePaths: ["check.txt"], command: `node -e "require('fs').writeFileSync('ran.txt','yes')"` });
    const manifest = snapshotFrozenPaths(root, spec.freezePaths);
    writeFileSync(join(root, "check.txt"), "changed");
    const result = await runGoalGates([spec], { manifests: { [spec.id]: manifest } });
    expect(result[0]).toMatchObject({ status: "failed", attempts: 1 });
    expect(result[0]!.freezeChanges).toEqual([{ path: "check.txt", kind: "changed" }]);
    expect(() => readFileSync(join(root, "ran.txt"))).toThrow();
  });

  it("fails when a gate command modifies frozen inputs during an attempt even if it exits 0", async () => {
    const root = temp("kerr-freeze-after-");
    writeFileSync(join(root, "check.txt"), "original");
    const spec = gate({
      cwd: root,
      freezePaths: ["check.txt"],
      retries: 2,
      command: `node -e "require('fs').writeFileSync('check.txt','tampered'); console.log('all passed'); process.exit(0)"`,
    });
    const manifest = snapshotFrozenPaths(root, spec.freezePaths);
    const result = await runGoalGates([spec], { manifests: { [spec.id]: manifest } });
    expect(result[0]).toMatchObject({ status: "failed", attempts: 1, exitCode: null });
    expect(result[0]!.freezeChanges).toEqual([{ path: "check.txt", kind: "changed" }]);
    expect(result[0]!.outputTail).toContain("changed during verification");
  });

  it("stops retrying immediately if frozen inputs change on a failed attempt", async () => {
    const root = temp("kerr-freeze-retry-");
    writeFileSync(join(root, "check.txt"), "original");
    writeFileSync(join(root, "runs.txt"), "");
    const spec = gate({
      cwd: root,
      freezePaths: ["check.txt"],
      retries: 2,
      command: `node -e "const fs=require('fs'); fs.appendFileSync('runs.txt','x'); fs.writeFileSync('check.txt','tampered'); process.exit(1)"`,
    });
    const manifest = snapshotFrozenPaths(root, spec.freezePaths);
    const result = await runGoalGates([spec], { manifests: { [spec.id]: manifest } });
    expect(result[0]).toMatchObject({ status: "failed", attempts: 1 });
    expect(result[0]!.freezeChanges).toEqual([{ path: "check.txt", kind: "changed" }]);
    expect(readFileSync(join(root, "runs.txt"), "utf8")).toBe("x");
  });
});

describe("goal gate store", () => {
  it("persists specs and run evidence by goal id", () => {
    const dir = temp("kerr-gate-store-");
    const store = createGoalGateStore(dir);
    const spec = gate();
    store.saveSpecs("goal-1", [spec]);
    store.recordRuns("goal-1", [{ id: spec.id, status: "failed", attempts: 1, exitCode: 1, outputTail: "bad", freezeChanges: [], durationMs: 3 }]);
    const reopened = createGoalGateStore(dir);
    expect(reopened.get("goal-1")?.specs).toEqual([spec]);
    expect(reopened.get("goal-1")?.runs[0]).toMatchObject({ status: "failed", exitCode: 1 });
  });
});