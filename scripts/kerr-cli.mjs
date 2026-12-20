#!/usr/bin/env node
// Standalone `kerr` CLI entrypoint: unified control plane launcher for server, desktop, pairing, doctor, and checkpoints.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_PORT = Number(process.env.OMB_PORT || process.env.KERR_PORT || 3948);
const DEFAULT_DATA_DIR = process.env.OMB_DATA_DIR || process.env.KERR_DATA_DIR || join(homedir(), ".kerr");

export const KERR_CLI_HELP = `kerr — Local-first AI cockpit & coding-agent control plane

Usage:
  kerr [dir]               Start local Kerr server and open the web UI (optional project folder)
  kerr serve [--port N]    Start Kerr server in foreground without opening a browser
  kerr up [--port N]       Start Kerr server and print local/remote access routes
  kerr pair [--url URL]    Print pairing link & kerr://pair deep-link for mobile/remote clients
  kerr app [dir]           Open a folder in the Kerr desktop app via kerr:// protocol
  kerr status [--url URL]  Check if a local Kerr server is healthy and print status JSON
  kerr doctor              Verify Node, Git, provider CLIs, local Ollama, and ~/.kerr directory
  kerr version             Print Kerr version
  kerr help                Show this help

Environment:
  KERR_PORT / OMB_PORT         Server port (default: 3948)
  KERR_DATA_DIR / OMB_DATA_DIR State directory (default: ~/.kerr)
`;

export function parseKerrCliArgs(argv) {
  const args = [...argv];
  const flags = { port: DEFAULT_PORT, url: "", json: false, open: true };
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--help" || a === "-h") return { command: "help", positional: [], flags };
    if (a === "--version" || a === "-v") return { command: "version", positional: [], flags };
    if (a === "--json") { flags.json = true; continue; }
    if (a === "--no-open") { flags.open = false; continue; }
    if (a === "--port" && i + 1 < args.length) {
      const parsed = Number(args[++i]);
      if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) flags.port = parsed;
      else return { command: "error", error: `Invalid --port value: ${args[i]}`, positional: [], flags };
      continue;
    }
    if (a === "--url" && i + 1 < args.length) {
      flags.url = String(args[++i]).trim();
      continue;
    }
    positional.push(a);
  }
  const known = new Set(["serve", "up", "pair", "app", "status", "doctor", "version", "help"]);
  const first = positional[0];
  if (!first) return { command: "start", positional: [], flags };
  if (known.has(first)) return { command: first, positional: positional.slice(1), flags };
  return { command: "start", positional, flags };
}

export function readKerrVersion(root = ROOT) {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    return typeof pkg.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function probeBinary(cmd, args = ["--version"]) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 4000, windowsHide: true });
  if (r.error || r.status !== 0) return { available: false, version: null };
  const line = `${r.stdout || ""}\n${r.stderr || ""}`.split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? "installed";
  return { available: true, version: line.slice(0, 120) };
}

export async function runDoctorChecks() {
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  const git = probeBinary("git", ["--version"]);
  const claude = probeBinary("claude", ["--version"]);
  const codex = probeBinary("codex", ["--version"]);
  const opencode = probeBinary("opencode", ["--version"]);
  const tailscale = probeBinary("tailscale", ["version"]);
  let ollamaReachable = false;
  try {
    const res = await fetch("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(1200) });
    ollamaReachable = res.ok;
  } catch {
    ollamaReachable = false;
  }
  return {
    version: readKerrVersion(),
    node: { version: process.versions.node, ok: nodeMajor >= 24 },
    git,
    dataDir: { path: DEFAULT_DATA_DIR, exists: existsSync(DEFAULT_DATA_DIR) },
    providers: { claude, codex, opencode, ollamaReachable },
    tailscale,
  };
}

function openExternalUrl(targetUrl) {
  if (process.platform === "win32") {
    spawn("cmd", ["/c", "start", "", targetUrl], { stdio: "ignore", detached: true, windowsHide: true }).unref();
  } else if (process.platform === "darwin") {
    spawn("open", [targetUrl], { stdio: "ignore", detached: true }).unref();
  } else {
    spawn("xdg-open", [targetUrl], { stdio: "ignore", detached: true }).unref();
  }
}

export async function runKerrCli(argv) {
  const parsed = parseKerrCliArgs(argv);
  if (parsed.command === "error") {
    console.error(`kerr: ${parsed.error}`);
    return 2;
  }
  if (parsed.command === "help") {
    console.log(KERR_CLI_HELP);
    return 0;
  }
  if (parsed.command === "version") {
    console.log(`kerr ${readKerrVersion()}`);
    return 0;
  }
  if (parsed.command === "doctor") {
    const report = await runDoctorChecks();
    if (parsed.flags.json) {
      console.log(JSON.stringify(report, null, 2));
      return report.node.ok ? 0 : 1;
    }
    console.log(`Kerr ${report.version} doctor`);
    console.log(`  Node.js:   v${report.node.version} (${report.node.ok ? "ok" : "requires >=24"})`);
    console.log(`  Git:       ${report.git.available ? report.git.version : "not found"}`);
    console.log(`  Data dir:  ${report.dataDir.path} (${report.dataDir.exists ? "exists" : "will initialize on first run"})`);
    console.log(`  Ollama:    ${report.providers.ollamaReachable ? "reachable on 127.0.0.1:11434" : "not running"}`);
    console.log(`  Claude:    ${report.providers.claude.available ? report.providers.claude.version : "not on PATH"}`);
    console.log(`  Codex:     ${report.providers.codex.available ? report.providers.codex.version : "not on PATH"}`);
    console.log(`  OpenCode:  ${report.providers.opencode.available ? report.providers.opencode.version : "bundled in desktop / not on PATH"}`);
    console.log(`  Tailscale: ${report.tailscale.available ? report.tailscale.version : "not installed"}`);
    return report.node.ok ? 0 : 1;
  }
  if (parsed.command === "status") {
    const base = (parsed.flags.url || `http://127.0.0.1:${parsed.flags.port}`).replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2500) });
      const body = await res.json().catch(() => ({}));
      const out = { online: res.ok, url: base, status: res.status, health: body };
      console.log(JSON.stringify(out, null, 2));
      return res.ok ? 0 : 1;
    } catch {
      console.log(JSON.stringify({ online: false, url: base }, null, 2));
      return 1;
    }
  }
  if (parsed.command === "app") {
    const targetDir = resolve(parsed.positional[0] || process.cwd());
    const deepLink = `kerr://app?cwd=${encodeURIComponent(targetDir)}`;
    console.log(`Opening in Kerr Desktop: ${deepLink}`);
    openExternalUrl(deepLink);
    return 0;
  }
  if (parsed.command === "pair") {
    const child = spawn(process.execPath, ["--experimental-strip-types", join(ROOT, "server", "openmausbot.ts"), "pair"], {
      cwd: ROOT,
      stdio: "inherit",
      env: { ...process.env, OMB_DATA_DIR: DEFAULT_DATA_DIR, OMB_PORT: String(parsed.flags.port) },
    });
    return await new Promise((r) => child.on("exit", (code) => r(code ?? 0)));
  }

  // `start`, `serve`, or `up`
  const openBrowser = parsed.command === "start" && parsed.flags.open;
  const targetDir = parsed.positional[0] ? resolve(parsed.positional[0]) : undefined;
  const serverEntry = existsSync(join(ROOT, "dist-server", "index.js"))
    ? [join(ROOT, "dist-server", "index.js")]
    : ["--experimental-strip-types", join(ROOT, "server", "index.ts")];
  const baseUrl = `http://127.0.0.1:${parsed.flags.port}`;
  console.log(`Starting Kerr ${readKerrVersion()} on ${baseUrl} (data: ${DEFAULT_DATA_DIR})`);
  if (parsed.command === "up") {
    console.log(`Remote pairing: run \`kerr pair --port ${parsed.flags.port}\` in another terminal.`);
  }
  const child = spawn(process.execPath, serverEntry, {
    cwd: ROOT,
    stdio: "inherit",
    env: {
      ...process.env,
      OMB_DATA_DIR: DEFAULT_DATA_DIR,
      OMB_PORT: String(parsed.flags.port),
      ...(targetDir ? { KERR_INITIAL_CWD: targetDir } : {}),
    },
  });
  if (openBrowser) {
    setTimeout(() => openExternalUrl(baseUrl), 1200).unref();
  }
  return await new Promise((r) => child.on("exit", (code) => r(code ?? 0)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await runKerrCli(process.argv.slice(2));
}
