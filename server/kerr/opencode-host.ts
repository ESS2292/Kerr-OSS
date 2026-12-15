// OpenCode, Kerr's coding engine, runs underneath the Code tab. Besides the engine driver, Kerr keeps one private
// `opencode serve` on 127.0.0.1 to read what OpenCode loaded for a project (MCP servers, plugins, skills) for Code
// settings. Nothing of OpenCode's own app is shown: the Code tab is Kerr's (Claude Code shape, Emilio 2026-11-30).
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

export type OpenCodeStatus = { running: boolean; binary: string | null; error: string | null };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

export function findOpenCode(dataDir: string): string | null {
  const exe = process.platform === "win32" ? "opencode.exe" : "opencode";
  const own = join(dataDir, "tools", "standalone", "opencode", "bin", exe);
  if (existsSync(own)) return own;
  for (const dir of (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":")) {
    if (dir && existsSync(join(dir, exe))) return join(dir, exe);
  }
  return null;
}

/** Parses `opencode serve` start-up lines: where it listens and its password. */
export function parseServeOutput(text: string): { url: string | null; password: string | null } {
  return {
    url: /server listening on\s+(https?:\/\/\S+)/i.exec(text)?.[1] ?? null,
    password: /server password\s+(\S+)/i.exec(text)?.[1] ?? null,
  };
}

export function createOpenCodeHost(dataDir: string) {
  let child: ChildProcess | null = null;
  let upstream: URL | null = null;
  let password = "";
  let starting: Promise<void> | null = null;
  let lastError: string | null = null;

  const startServer = (binary: string, port: number) => new Promise<void>((resolve, reject) => {
    const proc = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: process.env });
    child = proc;
    let seen = "";
    let settled = false;
    const detach = () => {
      proc.stdout?.off("data", read);
      proc.stderr?.off("data", read);
      proc.stdout?.resume();
      proc.stderr?.resume();
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      detach();
      proc.kill();
      if (child === proc) { child = null; upstream = null; }
      reject(new Error("OpenCode did not start within 30 seconds"));
    }, 30_000);
    const read = (chunk: Buffer) => {
      seen += chunk.toString("utf8");
      if (seen.length > 16_384) seen = seen.slice(-16_384);
      const found = parseServeOutput(seen);
      if (found.url && found.password) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        detach();
        upstream = new URL(found.url);
        password = found.password;
        resolve();
      }
    };
    proc.stdout!.on("data", read);
    proc.stderr!.on("data", read);
    proc.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      detach();
      if (child === proc) { child = null; upstream = null; }
      reject(error);
    });
    proc.once("exit", (code) => {
      clearTimeout(timer);
      detach();
      if (child === proc) { child = null; upstream = null; }
      if (settled) return;
      settled = true;
      reject(new Error(`OpenCode stopped (exit ${code ?? "signal"})${seen ? `: ${seen.slice(-300)}` : ""}`));
    });
  });

  const ensure = (): Promise<void> => {
    if (child && upstream) return Promise.resolve();
    starting ??= (async () => {
      const binary = findOpenCode(dataDir);
      if (!binary) throw new Error("OpenCode is not installed. Install it from the Fuel tab's engines.");
      await startServer(binary, await freePort());
      lastError = null;
    })().catch((error: Error) => { lastError = error.message; throw error; }).finally(() => { starting = null; });
    return starting;
  };

  return {
    status(): OpenCodeStatus {
      return { running: Boolean(child && upstream), binary: findOpenCode(dataDir), error: lastError };
    },
    /** Reads OpenCode's own API on the private server, starting it on first use. */
    async get<T>(apiPath: string): Promise<T> {
      if (!apiPath.startsWith("/") || apiPath.startsWith("//")) throw new Error("Invalid OpenCode API path");
      await ensure();
      const res = await fetch(new URL(apiPath, upstream!), { headers: { accept: "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`OpenCode answered ${res.status} for ${apiPath}`);
      return (await res.json()) as T;
    },
    stop(): void {
      child?.kill();
      child = null; upstream = null;
    },
  };
}
