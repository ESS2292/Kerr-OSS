#!/usr/bin/env node
// OSS repository hygiene gate: verifies public licensing files, clean naming, no prohibited paths,
// no shipped @cursor runtime dependencies, no leaked real home paths in public surfaces, and
// POSIX executable bits on shipped scripts.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const errors = [];

const REQUIRED_FILES = [
  "LICENSE",
  "NOTICE",
  "TRADEMARK.md",
  "AGENTS.md",
  "README.md",
  "package.json",
  "docs/schemas/kerr.json",
  "scripts/kerr-cli.mjs",
  "scripts/install.sh",
  "scripts/install.ps1",
];

for (const rel of REQUIRED_FILES) {
  if (!existsSync(resolve(ROOT, rel))) {
    errors.push(`Missing required public OSS file: ${rel}`);
  }
}

const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8"));
if (pkg.name !== "kerr") errors.push(`Expected package.json name "kerr", got "${pkg.name}"`);
if (!pkg.bin || !pkg.bin.kerr) errors.push("package.json is missing bin.kerr entry");

// Runtime dependencies must never bundle proprietary @cursor packages.
const runtimeDeps = { ...pkg.dependencies, ...pkg.optionalDependencies };
for (const dep of Object.keys(runtimeDeps)) {
  if (dep.startsWith("@cursor/")) errors.push(`Prohibited proprietary runtime dependency in package.json: ${dep}`);
}

const tracked = execFileSync("git", ["ls-files", "-s"], { cwd: ROOT, encoding: "utf8" })
  .split(/\r?\n/)
  .filter(Boolean)
  .map((line) => {
    const [meta, path] = line.split("\t");
    const [mode] = meta.split(" ");
    return { mode, path };
  });

const PROHIBITED_PATH = /^(enterprise\/|\.kerr\/|\.skillfoundry\/)|(^|\/)(credentials\.bin|mcp-oauth\.json)$/;
for (const { path } of tracked) {
  if (PROHIBITED_PATH.test(path)) {
    errors.push(`Prohibited tracked path: ${path}`);
  }
}

const MUST_BE_EXECUTABLE = [
  "scripts/install.sh",
  "scripts/kerr-cli.mjs",
  "scripts/verify-eager-chunks.mjs",
  "scripts/check-changed.mjs",
  "scripts/verify-oss-hygiene.mjs",
];

const modeByPath = new Map(tracked.map((t) => [t.path, t.mode]));
for (const rel of MUST_BE_EXECUTABLE) {
  const mode = modeByPath.get(rel);
  if (mode && mode !== "100755") {
    errors.push(`Expected POSIX mode 100755 on tracked script ${rel} (got ${mode}). Run: git update-index --chmod=+x ${rel}`);
  }
}

// Scan public root docs, packaging manifests, workflows, and installers for real local home paths.
const PUBLIC_SURFACE = /^(README\.md|AGENTS\.md|TRADEMARK\.md|NOTICE|package\.json|packaging\/|scripts\/(install\.|kerr-cli\.|verify-|check-changed)|\.github\/workflows\/)/;
const PLACEHOLDER_USER = /^(you|user|username|your_user|<user>|alice|bob|me|dev|example|test|ubuntu|runner|kerr|openmausbot|cua|\.\.\.)$/i;
const HOME_PATH_RE = /(?:[A-Za-z]:\\Users\\|\/Users\/|\/home\/)([^\\/\s"'`<>()]+)/g;

for (const { path } of tracked) {
  if (!PUBLIC_SURFACE.test(path)) continue;
  if (path === "scripts/verify-oss-hygiene.mjs") continue;
  const text = readFileSync(resolve(ROOT, path), "utf8");
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    for (const m of lines[i].matchAll(HOME_PATH_RE)) {
      const userSeg = m[1];
      if (!PLACEHOLDER_USER.test(userSeg)) {
        errors.push(`Possible personal home path (${userSeg}) in ${path}:${i + 1}`);
        break;
      }
    }
  }
}

if (errors.length > 0) {
  for (const e of errors) console.error(`[verify:hygiene] FAIL: ${e}`);
  process.exit(1);
}

console.log(`[verify:hygiene] OK (${tracked.length} tracked files checked)`);
