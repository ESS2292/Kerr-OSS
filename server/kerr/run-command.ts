// The composer's `!command`: one shell command in the session folder, as Claude Code's bash mode does. PowerShell on
// Windows, sh elsewhere; stops after a timeout; output is capped.
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";

export const OUTPUT_LIMIT = 20_000;
export type RunResult = { code: number | null; output: string; timedOut: boolean; truncated: boolean };

export function runCommand(cwd: string, command: string, { timeoutMs = 120_000 } = {}): Promise<RunResult> {
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) return Promise.reject(new Error("That folder does not exist"));
  const win = process.platform === "win32";
  const child = win
    ? spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `${command}\nexit $LASTEXITCODE`], { cwd, windowsHide: true })
    : spawn("/bin/sh", ["-c", command], { cwd, detached: true, windowsHide: true });
  let output = "", truncated = false, timedOut = false;
  const take = (chunk: Buffer) => {
    if (output.length >= OUTPUT_LIMIT) { truncated = true; return; }
    const text = chunk.toString("utf8");
    output += text.slice(0, OUTPUT_LIMIT - output.length);
    if (output.length >= OUTPUT_LIMIT && text.length > 0) truncated = true;
  };
  child.stdout.on("data", take);
  child.stderr.on("data", take);
  child.stdin.end();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      timedOut = true;
      try { if (win) spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true }); else process.kill(-child.pid!, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output: truncated ? `${output}\n… output cut at ${OUTPUT_LIMIT.toLocaleString()} characters` : output, timedOut, truncated });
    });
    child.on("error", (error) => { clearTimeout(timer); resolve({ code: null, output: error.message, timedOut, truncated }); });
  });
}
