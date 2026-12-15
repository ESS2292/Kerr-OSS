import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { changedTestFiles, measureImprovementCandidate, measureWorktreeCandidate, parseMetricValue, resolveCommit, validCandidateRef } from "./improvement-run.ts";
import { createSessionWorktree } from "./worktrees.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); });

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "kerr-improve-repo-"));
  dirs.push(dir);
  mkdirSync(join(dir, "src"));
  git(dir, "init");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "src", "a.txt"), "base\n");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "base");
  return dir;
}

describe("improvement measurement", () => {
  it("parses the last metric value and rejects unsafe refs", () => {
    expect(parseMetricValue("warmup 10\np95 141.5 ms\n")).toBe(141.5);
    expect(parseMetricValue('{"value":139}')).toBe(139);
    expect(parseMetricValue("no number")).toBeNull();
    expect(validCandidateRef("feature/search-cache")).toBe(true);
    expect(validCandidateRef("--upload-pack=evil")).toBe(false);
    expect(validCandidateRef("HEAD..other")).toBe(false);
  });

  it("detects changed test files", () => {
    expect(changedTestFiles(["src/a.ts", "src/a.test.ts"])).toBe(true);
    expect(changedTestFiles(["src/a.ts"])).toBe(false);
  });

  it("measures a committed candidate in an isolated worktree", async () => {
    const dir = repo();
    const data = mkdtempSync(join(tmpdir(), "kerr-improve-data-"));
    dirs.push(data);
    const baseCommit = await resolveCommit(dir, "HEAD");
    expect(baseCommit).toBeTruthy();
    git(dir, "checkout", "-b", "candidate");
    writeFileSync(join(dir, "src", "b.txt"), "candidate\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "candidate");
    git(dir, "checkout", "-");

    const measured = await measureImprovementCandidate({
      dataDir: data,
      repo: dir,
      baseCommit: baseCommit!,
      candidateRef: "candidate",
      label: "new-index",
      metricCommand: "node -e \"console.log(141.5)\"",
      testCommand: "node -e \"process.exit(0)\"",
    });
    expect(measured.value).toBe(141.5);
    expect(measured.testsPassed).toBe(true);
    expect(measured.changedTests).toBe(false);
    expect(measured.files).toEqual(["src/b.txt"]);
    expect(measured.worktree).toContain("improve-new-index");
    expect(measured.branch).toMatch(/^kerr\//);
  });

  it("measures tracked and untracked changes in the candidate worktree", async () => {
    const dir = repo();
    const data = mkdtempSync(join(tmpdir(), "kerr-improve-data-"));
    dirs.push(data);
    const baseCommit = await resolveCommit(dir, "HEAD");
    const made = await createSessionWorktree(data, dir, "draft-candidate", baseCommit!);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    writeFileSync(join(made.path, "src", "a.txt"), "changed\n");
    writeFileSync(join(made.path, "src", "new.txt"), "new\n");

    const measured = await measureWorktreeCandidate({
      dataDir: data,
      repo: dir,
      baseCommit: baseCommit!,
      worktree: made.path,
      branch: made.branch,
      label: "draft-candidate",
      metricCommand: "node -e \"console.log(90)\"",
      testCommand: "node -e \"process.exit(0)\"",
    });
    expect(measured.files.sort()).toEqual(["src/a.txt", "src/new.txt"]);
    expect(measured.value).toBe(90);
    expect(measured.testsPassed).toBe(true);
  });
});
