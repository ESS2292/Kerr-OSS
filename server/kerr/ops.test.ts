import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { detectChecks, logTail, mainWorktreeOf, mergeWorktree, readStore, writeStore } from "./ops.ts";

const has = (names: string[]) => (name: string) => names.includes(name);

describe("the project's own checks", () => {
  it("reads package.json scripts with the right runner", () => {
    const pkg = JSON.stringify({ scripts: { typecheck: "tsc -b", lint: "oxlint", test: "vitest run" } });
    expect(detectChecks({ packageJson: pkg, has: has(["pnpm-lock.yaml"]) })).toEqual([
      { label: "Types", command: "pnpm typecheck" }, { label: "Lint", command: "pnpm lint" }, { label: "Tests", command: "pnpm test" },
    ]);
  });
  it("falls back to tsc and skips npm's placeholder test", () => {
    const pkg = JSON.stringify({ scripts: { test: "echo \"Error: no test specified\" && exit 1" } });
    expect(detectChecks({ packageJson: pkg, has: has(["tsconfig.json"]) })).toEqual([{ label: "Types", command: "npx --no-install tsc --noEmit" }]);
  });
  it("knows Rust, Go and Python projects, and nothing for a bare folder", () => {
    expect(detectChecks({ packageJson: null, has: has(["Cargo.toml"]) }).map((c) => c.command)).toEqual(["cargo check", "cargo test"]);
    expect(detectChecks({ packageJson: null, has: has(["go.mod"]) })[1]!.command).toBe("go test ./...");
    expect(detectChecks({ packageJson: null, has: has(["pyproject.toml"]) })[0]!.command).toBe("python -m pytest -q");
    expect(detectChecks({ packageJson: null, has: has([]) })).toEqual([]);
  });
});

describe("stores", () => {
  const dir = mkdtempSync(join(tmpdir(), "kerr-ops-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it("round-trips and refuses oversize values", () => {
    expect(readStore(dir, "queue")).toBeNull();
    expect(writeStore(dir, "queue", { items: [1] })).toEqual({ ok: true });
    const first = readStore(dir, "queue") as { items: number[] };
    expect(first).toEqual({ items: [1] });
    first.items.push(999);
    expect(readStore(dir, "queue")).toEqual({ items: [1] });
    writeFileSync(join(dir, "kerr", "ops-queue.json"), JSON.stringify({ items: [1, 2, 3], external: true }));
    expect(readStore(dir, "queue")).toEqual({ items: [1, 2, 3], external: true });
    expect(writeStore(dir, "queue", "x".repeat(1_000_001)).ok).toBe(false);
  });
});

describe("merge helper", () => {
  it("finds the main checkout and keeps log tails short", () => {
    expect(mainWorktreeOf("worktree C:/r/kerr\nHEAD abc\nbranch refs/heads/main\n\nworktree C:/r/kerr/.kerr-worktrees/x\n")).toBe("C:/r/kerr");
    expect(logTail("abcdef", 3)).toBe("…def");
  });
  it("merges a clean worktree branch into main by fast-forward, and leaves conflicts in the worktree", async () => {
    const root = mkdtempSync(join(tmpdir(), "kerr-merge-"));
    const g = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
    try {
      const main = join(root, "main");
      execFileSync("git", ["init", "-q", "-b", "main", main]);
      g(main, "config", "user.email", "t@t"); g(main, "config", "user.name", "t"); g(main, "config", "commit.gpgsign", "false");
      writeFileSync(join(main, "a.txt"), "one\n"); g(main, "add", "-A"); g(main, "commit", "-qm", "init");
      const wt = join(root, "wt");
      g(main, "worktree", "add", "-q", "-b", "feature", wt);
      writeFileSync(join(wt, "b.txt"), "new\n"); g(wt, "add", "-A"); g(wt, "commit", "-qm", "feature");
      const ok = await mergeWorktree(wt);
      expect(ok).toMatchObject({ ok: true, stage: "merged", into: "main", branch: "feature" });
      expect(readFileSync(join(main, "b.txt"), "utf8").trim()).toBe("new");

      // Now both sides change the same line: the conflict stays in the worktree; main is untouched.
      writeFileSync(join(main, "a.txt"), "main side\n"); g(main, "commit", "-qam", "main edit");
      writeFileSync(join(wt, "a.txt"), "feature side\n"); g(wt, "commit", "-qam", "feature edit");
      const conflict = await mergeWorktree(wt);
      expect(conflict).toMatchObject({ ok: false, stage: "conflicts", files: ["a.txt"] });
      expect(readFileSync(join(main, "a.txt"), "utf8").trim()).toBe("main side");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
