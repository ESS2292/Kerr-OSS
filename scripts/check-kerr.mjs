#!/usr/bin/env node
// One-command local verification gate for Kerr (since GitHub CI is paused).
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bin = (name) => join(root, "node_modules", ".bin", process.platform === "win32" ? `${name}.cmd` : name);

const steps = [
  ["oxlint", bin("oxlint"), ["--deny-warnings", "."]],
  ["tsc (app)", bin("tsc"), ["-b"]],
  ["tsc (server)", bin("tsc"), ["-p", "tsconfig.server.json", "--noEmit"]],
  ["contrast (skins + Kerr Slate/Noir/Ice/Graphite/Obsidian/Alabaster)", process.execPath, [join(root, "scripts", "check-skin-contrast.mjs")]],
  ["vitest (kerr-ui)", bin("vitest"), ["run", "kerr-ui", "--reporter=dot"]],
];

for (const [label, cmd, args] of steps) {
  console.log(`\n=== ${label} ===`);
  const useShell = process.platform === "win32" && cmd.endsWith(".cmd");
  const res = spawnSync(cmd, args, { cwd: root, stdio: "inherit", shell: useShell, env: { ...process.env, OMB_VITEST_WORKERS: process.env.OMB_VITEST_WORKERS || "4" } });
  if (res.status !== 0) {
    console.error(`\nFAILED: ${label} (exit ${res.status ?? 1})`);
    process.exit(res.status ?? 1);
  }
}

console.log("\nALL KERR CHECKS PASSED.");
