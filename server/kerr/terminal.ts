// The Code tab's terminal (bottom panel, styled after the Codex and Claude Code desktop apps). A long-lived shell per
// panel, in the session's folder, fed line by line on stdin, its output kept in a bounded buffer the client polls.
// No PTY: commands, builds, tests and git work and `cd` persists; full-screen programs (vim, top) do not.
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

const MAX_TERMINALS = 8;
const MAX_BUFFER = 512 * 1024;
const IDLE_MS = 30 * 60_000;
const SWEEP_MS = 60_000;

type Terminal = { id: string; cwd: string; child: ChildProcessWithoutNullStreams; out: string; dropped: number; alive: boolean; exitCode: number | null; touched: number; waiters: Set<() => void>; closed: Promise<void> };
export type ReadResult = { output: string; next: number; alive: boolean; exitCode: number | null; truncated: boolean };

/** Absolute paths first: the server's PATH can be narrower than a login shell's. */
function shellFor(platform: NodeJS.Platform): { cmd: string; args: string[] } {
  if (platform === "win32") {
    const full = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    return { cmd: existsSync(full) ? full : "powershell.exe", args: ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "-"] };
  }
  const own = process.env.SHELL && /\/(bash|zsh)$/.test(process.env.SHELL) && existsSync(process.env.SHELL) ? process.env.SHELL : null;
  return { cmd: own ?? (existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh"), args: ["-s"] };
}

export function createTerminals(opts: { platform?: NodeJS.Platform; now?: () => number } = {}) {
  const platform = opts.platform ?? process.platform;
  const now = opts.now ?? Date.now;
  const terminals = new Map<string, Terminal>();
  const pendingCloses = new Set<Promise<void>>();
  let sweepTimer: ReturnType<typeof setInterval> | null = null;

  const stopSweep = () => {
    if (sweepTimer && terminals.size === 0) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
  };

  const kill = (t: Terminal, sync = false) => {
    if (!t.alive || t.child.pid === undefined) return;
    t.alive = false;
    if (platform === "win32") {
      if (sync) spawnSync("taskkill", ["/pid", String(t.child.pid), "/T", "/F"], { windowsHide: true });
      else spawn("taskkill", ["/pid", String(t.child.pid), "/T", "/F"], { windowsHide: true }).unref();
    } else {
      t.child.kill("SIGKILL");
    }
  };

  const wakeAll = (t: Terminal) => { for (const wake of t.waiters) wake(); };

  const append = (t: Terminal, text: string) => {
    t.out += text;
    if (t.out.length > MAX_BUFFER) {
      const cut = t.out.length - MAX_BUFFER;
      t.out = t.out.slice(cut);
      t.dropped += cut;
    }
    wakeAll(t);
  };

  const sweep = () => {
    for (const t of terminals.values()) if (now() - t.touched > IDLE_MS && !t.waiters.size) { kill(t); terminals.delete(t.id); wakeAll(t); }
    stopSweep();
  };

  const ensureSweep = () => {
    if (sweepTimer) return;
    sweepTimer = setInterval(sweep, SWEEP_MS);
    sweepTimer.unref?.();
  };

  const read = (id: string, since: number): ReadResult | null => {
    const t = terminals.get(id);
    if (!t) return null;
    t.touched = now();
    const start = Math.max(0, since - t.dropped);
    return { output: t.out.slice(start), next: t.dropped + t.out.length, alive: t.alive, exitCode: t.exitCode, truncated: since < t.dropped };
  };

  return {
    open(cwd: string): { ok: true; id: string } | { ok: false; error: string } {
      sweep();
      try { if (!statSync(cwd).isDirectory()) throw new Error(); } catch { return { ok: false, error: "That folder does not exist" }; }
      if (terminals.size >= MAX_TERMINALS) return { ok: false, error: `At most ${MAX_TERMINALS} terminals can be open. Close one first.` };
      const { cmd, args } = shellFor(platform);
      const child = spawn(cmd, args, { cwd, windowsHide: true, env: { ...process.env, TERM: "dumb", NO_COLOR: "1" } });
      const closed = new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) return resolve();
        child.once("close", () => resolve());
        child.once("error", () => resolve());
      });
      pendingCloses.add(closed);
      void closed.finally(() => { pendingCloses.delete(closed); });
      const t: Terminal = { id: randomUUID(), cwd, child, out: "", dropped: 0, alive: true, exitCode: null, touched: now(), waiters: new Set(), closed };
      const add = (chunk: Buffer) => append(t, chunk.toString("utf8"));
      child.stdout.on("data", add);
      child.stderr.on("data", add);
      // Writing to a shell that exited mid-flight emits EPIPE on stdin; without a listener Node crashes the server.
      child.stdin.on("error", () => { t.alive = false; wakeAll(t); });
      child.on("error", (error) => { t.alive = false; append(t, `\n[terminal could not start: ${error.message}]\n`); });
      child.on("exit", (code) => { t.alive = false; t.exitCode = code; wakeAll(t); });
      terminals.set(t.id, t);
      ensureSweep();
      return { ok: true, id: t.id };
    },

    /** Sends one command line. The shell echoes nothing, so the line is written into the output first, like a prompt. */
    input(id: string, text: string): boolean {
      const t = terminals.get(id);
      if (!t || !t.alive || !t.child.stdin.writable || t.child.stdin.destroyed) return false;
      t.touched = now();
      const line = text.replace(/\r?\n$/, "");
      append(t, `\n> ${line}\n`);
      try {
        t.child.stdin.write(`${line}\n`);
      } catch {
        t.alive = false;
        wakeAll(t);
        return false;
      }
      return true;
    },

    /** Output from absolute offset `since` (as returned in `next`); older output past the buffer is reported truncated. */
    read,

    /** As `read`, but with nothing new yet it holds until output arrives, the shell exits, `ms` pass or `signal` aborts.
     * Output arriving in a burst is gathered for `gatherMs` so one reply carries it. */
    wait(id: string, since: number, ms: number, signal?: AbortSignal, gatherMs = 15): Promise<ReadResult | null> {
      const first = read(id, since);
      const t = terminals.get(id);
      if (!first || !t || first.output || !first.alive || first.truncated || ms <= 0 || signal?.aborted) return Promise.resolve(first);
      return new Promise((resolve) => {
        let timer = setTimeout(done, ms);
        function done() {
          clearTimeout(timer);
          t!.waiters.delete(wake);
          signal?.removeEventListener("abort", done);
          resolve(read(id, since));
        }
        function wake() {
          t!.waiters.delete(wake);
          clearTimeout(timer);
          timer = setTimeout(done, terminals.has(id) && t!.alive ? gatherMs : 0);
        }
        t.waiters.add(wake);
        signal?.addEventListener("abort", done, { once: true });
      });
    },

    close(id: string): boolean {
      const t = terminals.get(id);
      if (!t) return false;
      kill(t);
      terminals.delete(id);
      wakeAll(t);
      stopSweep();
      return true;
    },

    closeAll(): void { for (const t of terminals.values()) { kill(t, true); wakeAll(t); } terminals.clear(); stopSweep(); },
    async closeAllAndWait(timeoutMs = 5_000): Promise<void> {
      for (const t of terminals.values()) { kill(t, true); wakeAll(t); }
      terminals.clear();
      stopSweep();
      if (pendingCloses.size === 0) return;
      await Promise.race([
        Promise.allSettled(pendingCloses),
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
    },
    count: () => terminals.size,
  };
}

export type Terminals = ReturnType<typeof createTerminals>;
