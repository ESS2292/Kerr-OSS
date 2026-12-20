#!/usr/bin/env node
// Fast local pre-push gate: inspects git-changed files and runs targeted lint + tests + typecheck.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const PNPM = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

function gitChangedFiles() {
  const out = new Set();
  for (const args of [
    ["diff", "--name-only", "--diff-filter=ACMRTUXB", "HEAD"],
    ["ls-files", "--others", "--exclude-standard"],
  ]) {
    try {
      const text = execFileSync("git", args, { cwd: ROOT, encoding: "utf8" });
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) out.add(trimmed);
      }
    } catch {
      // Ignore if HEAD doesn't exist yet.
    }
  }
  return [...out].sort();
}

function run(cmd, args) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32" && cmd.endsWith(".cmd"),
  });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

const changed = gitChangedFiles();
if (changed.length === 0) {
  console.log("[check:changed] No modified files detected.");
  process.exit(0);
}

console.log(`[check:changed] Inspecting ${changed.length} changed file(s)...`);

const lintable = changed.filter((f) => /\.(ts|tsx|js|mjs|cjs)$/.test(f) && existsSync(resolve(ROOT, f)));
if (lintable.length > 0) {
  console.log(`[check:changed] Linting ${lintable.length} file(s)...`);
  run(PNPM, ["exec", "oxlint", "--deny-warnings", ...lintable]);
}

const relatedTests = new Set();
for (const file of changed) {
  if (/\.test\.(ts|tsx)$/.test(file) && existsSync(resolve(ROOT, file))) {
    relatedTests.add(file);
    continue;
  }
  const sibling = file.replace(/\.(ts|tsx)$/, ".test.$1");
  if (sibling !== file && existsSync(resolve(ROOT, sibling))) {
    relatedTests.add(sibling);
  }
}

if (relatedTests.size > 0) {
  console.log(`[check:changed] Running ${relatedTests.size} related vitest file(s)...`);
  run(PNPM, ["exec", "vitest", "run", ...relatedTests]);
}

const hasTs = changed.some((f) => /\.(ts|tsx)$/.test(f));
if (hasTs) {
  console.log("[check:changed] Running typecheck...");
  run(PNPM, ["typecheck"]);
}

console.log("[check:changed] All changed-file checks passed.");
