// Deterministic post-edit verification hook: auto-detects the workspace's read-only typecheck/lint command
// and returns concise compiler/linter errors so bots and users verify edits without extra LLM guesswork.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { hashWorkspacePaths } from "./content-hash.ts";

export interface VerifyCommand {
  bin: string;
  args: string[];
  label: string;
}

export type VerifyStatus = "passed" | "failed" | "skipped";

export interface VerifyResult {
  ok: boolean;
  status: VerifyStatus;
  command: string;
  durationMs: number;
  errorCount: number;
  errors: string[];
  skipped?: string;
  exitCode?: number | null;
  checkedAt?: number;
  environment?: string;
  outputDigest?: string | null;
  logRef?: string;
  issuedBy?: "host";
}

const MAX_ERROR_LINES = 25;
const DEFAULT_TIMEOUT_MS = 25_000;

/** Detects a safe, read-only typecheck or lint command for `cwd`, or null if none applies. */
export function detectVerifyCommand(cwd: string, platform: NodeJS.Platform = process.platform): VerifyCommand | null {
  if (!cwd || !isAbsolute(cwd) || !existsSync(cwd)) return null;
  const root = resolve(cwd);
  const win = platform === "win32";

  if (existsSync(join(root, "tsconfig.json"))) {
    const localTsc = join(root, "node_modules", ".bin", win ? "tsc.cmd" : "tsc");
    if (existsSync(localTsc)) {
      return { bin: localTsc, args: ["--noEmit", "--pretty", "false"], label: "tsc --noEmit" };
    }
    return { bin: win ? "npx.cmd" : "npx", args: ["tsc", "--noEmit", "--pretty", "false"], label: "npx tsc --noEmit" };
  }

  const pkgPath = join(root, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, unknown> };
      const npm = win ? "npm.cmd" : "npm";
      if (typeof pkg.scripts?.typecheck === "string") return { bin: npm, args: ["run", "typecheck"], label: "npm run typecheck" };
      if (typeof pkg.scripts?.lint === "string") return { bin: npm, args: ["run", "lint"], label: "npm run lint" };
    } catch {}
  }

  if (existsSync(join(root, "Cargo.toml"))) return { bin: "cargo", args: ["check", "--message-format=short"], label: "cargo check" };
  if (existsSync(join(root, "go.mod"))) return { bin: "go", args: ["vet", "./..."], label: "go vet ./..." };
  if (existsSync(join(root, "pyproject.toml"))) return { bin: "ruff", args: ["check", "."], label: "ruff check ." };
  return null;
}

/** Extracts concise error lines from compiler/linter output, capped to `maxLines`. */
export function extractVerifyErrors(stdout: string, stderr: string, maxLines = MAX_ERROR_LINES): string[] {
  const combined = `${stdout}\n${stderr}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("> "));
  const prioritized = combined.filter((line) => /error\b|TS\d{4}|failed|:\d+:\d+/i.test(line));
  const pick = prioritized.length > 0 ? prioritized : combined;
  return pick.slice(0, maxLines).map((line) => (line.length > 240 ? `${line.slice(0, 239)}…` : line));
}

export async function runPostEditVerify(
  cwd: string,
  options?: { timeoutMs?: number; command?: VerifyCommand | null; planSpec?: string },
): Promise<VerifyResult> {
  const startedAt = Date.now();
  const environment = `${process.platform}-${process.arch}-node-${process.version}`;
  const outputDigest = existsSync(cwd) ? hashWorkspacePaths(cwd, { planSpec: options?.planSpec }).digest : null;
  const cmd = options?.command !== undefined ? options.command : detectVerifyCommand(cwd);
  if (!cmd) {
    return {
      ok: false,
      status: "skipped",
      command: "",
      durationMs: 0,
      errorCount: 0,
      errors: [],
      skipped: "No supported verifier found in folder.",
      exitCode: null,
      checkedAt: Date.now(),
      environment,
      outputDigest,
      issuedBy: "host",
    };
  }
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise<VerifyResult>((resolveResult) => {
    execFile(
      cmd.bin,
      cmd.args,
      { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024, shell: process.platform === "win32" && cmd.bin.endsWith(".cmd") },
      (error, stdout, stderr) => {
        const checkedAt = Date.now();
        const durationMs = checkedAt - startedAt;
        const logHash = createHash("sha256").update(`${stdout ?? ""}\n${stderr ?? ""}`).digest("hex").slice(0, 16);
        const logRef = `verify:${cmd.label}:${logHash}`;
        if (!error) {
          resolveResult({
            ok: true,
            status: "passed",
            command: cmd.label,
            durationMs,
            errorCount: 0,
            errors: [],
            exitCode: 0,
            checkedAt,
            environment,
            outputDigest,
            logRef,
            issuedBy: "host",
          });
          return;
        }
        const errors = extractVerifyErrors(String(stdout ?? ""), String(stderr ?? ""));
        if (errors.length === 0) errors.push(error.message || "Verification failed.");
        const code = typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : 1;
        resolveResult({
          ok: false,
          status: "failed",
          command: cmd.label,
          durationMs,
          errorCount: errors.length,
          errors,
          exitCode: code,
          checkedAt,
          environment,
          outputDigest,
          logRef,
          issuedBy: "host",
        });
      },
    );
  });
}
