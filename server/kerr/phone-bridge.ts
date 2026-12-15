// Encrypted HTTPS tunnel for Kerr Phone Connect using bundled cloudflared.
// Supports both zero-account Quick Tunnels (https://<random>.trycloudflare.com) and optional
// persistent Named Cloudflare Tunnels (permanent HTTPS domain + auto-start on boot).
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type PhoneBridgeState = "stopped" | "starting" | "live" | "error";
export type PhoneTunnelMode = "quick" | "named";

export interface LocalPhoneHint {
  kind: "tailscale" | "lan";
  url: string;
  label: string;
}

export interface PhoneBridgeConfigPatch {
  autoStart?: boolean;
  namedToken?: string;
  namedUrl?: string;
}

interface StoredPhoneConfig {
  autoStart: boolean;
  namedToken: string;
  namedUrl: string;
}

export interface PhoneBridgeStatus {
  state: PhoneBridgeState;
  mode: PhoneTunnelMode;
  url: string | null;
  startedAt: number | null;
  error: string | null;
  hasCloudflared: boolean;
  autoStart: boolean;
  hasNamedToken: boolean;
  namedUrl: string | null;
  localUrls: LocalPhoneHint[];
}

export interface ResolveCloudflaredOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  resourcesPath?: string;
  moduleDir?: string;
  cwd?: string;
  exists?: (path: string) => boolean;
}

const QUICK_TUNNEL_URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const NAMED_READY_RE = /registered tunnel connection|connection .* registered/i;
const START_TIMEOUT_MS = 20_000;
const NAMED_FALLBACK_LIVE_MS = 4_000;

export function extractQuickTunnelUrl(chunk: string): string | null {
  const match = QUICK_TUNNEL_URL_RE.exec(chunk);
  return match ? match[0].toLowerCase() : null;
}

export function normalizeNamedTunnelUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Permanent URL must be a valid https:// address.");
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("Permanent URL must use https:// with no credentials, query, or hash.");
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

export function resolveCloudflared(opts: ResolveCloudflaredOptions = {}): string | null {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const env = opts.env ?? process.env;
  const exists = opts.exists ?? existsSync;
  const exe = platform === "win32" ? "cloudflared.exe" : "cloudflared";
  const moduleDir = opts.moduleDir ?? dirname(fileURLToPath(import.meta.url));
  const resourcesPath = opts.resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const cwd = opts.cwd ?? process.cwd();

  const candidates: string[] = [];
  if (env.KERR_CLOUDFLARED_PATH?.trim()) candidates.push(env.KERR_CLOUDFLARED_PATH.trim());
  if (resourcesPath) candidates.push(join(resourcesPath, "cloudflared", exe));
  candidates.push(join(moduleDir, "..", "cloudflared", exe));
  candidates.push(join(moduleDir, "..", "..", "dist-native", "cloudflared", `${platform}-${arch}`, exe));
  candidates.push(join(cwd, "dist-native", "cloudflared", `${platform}-${arch}`, exe));

  for (const candidate of candidates) {
    if (exists(candidate)) return candidate;
  }

  const pathEnv = env.PATH ?? env.Path ?? "";
  for (const dir of pathEnv.split(delimiter)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    const candidate = join(trimmed, exe);
    if (exists(candidate)) return candidate;
  }
  return null;
}

function classifyIpv4(address: string): "tailscale" | "lan" | null {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  const [a, b] = parts;
  if (a === 100 && b >= 64 && b <= 127) return "tailscale";
  if (a === 10) return "lan";
  if (a === 192 && b === 168) return "lan";
  if (a === 172 && b >= 16 && b <= 31) return "lan";
  return null;
}

export function detectLocalPhoneUrls(
  port: number,
  interfaces: Record<string, NetworkInterfaceInfo[] | undefined> = networkInterfaces(),
): LocalPhoneHint[] {
  const seen = new Set<string>();
  const hints: LocalPhoneHint[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.internal) continue;
      if (info.family !== "IPv4") continue;
      const kind = classifyIpv4(info.address);
      if (!kind || seen.has(info.address)) continue;
      seen.add(info.address);
      hints.push({
        kind,
        url: `http://${info.address}:${port}/kerr.html#phone`,
        label: kind === "tailscale" ? `Tailscale (${info.address})` : `${name} (${info.address})`,
      });
    }
  }
  hints.sort((a, b) => (a.kind === b.kind ? a.label.localeCompare(b.label) : a.kind === "tailscale" ? -1 : 1));
  return hints;
}

export interface KerrPhoneBridgeOptions {
  port: () => number;
  dataDir?: () => string;
  resolveBinary?: () => string | null;
  spawnFn?: typeof spawn;
  localUrls?: (port: number) => LocalPhoneHint[];
  startTimeoutMs?: number;
  now?: () => number;
}

export class KerrPhoneBridge {
  private readonly portFn: () => number;
  private readonly dataDirFn: (() => string) | null;
  private readonly resolveBinary: () => string | null;
  private readonly spawnFn: typeof spawn;
  private readonly localUrlsFn: (port: number) => LocalPhoneHint[];
  private readonly startTimeoutMs: number;
  private readonly now: () => number;

  private state: PhoneBridgeState = "stopped";
  private url: string | null = null;
  private startedAt: number | null = null;
  private error: string | null = null;
  private child: ChildProcess | null = null;
  private stopping = false;
  private startingPromise: Promise<PhoneBridgeStatus> | null = null;
  private config: StoredPhoneConfig;

  constructor(opts: KerrPhoneBridgeOptions) {
    this.portFn = opts.port;
    this.dataDirFn = opts.dataDir ?? null;
    this.resolveBinary = opts.resolveBinary ?? (() => resolveCloudflared());
    this.spawnFn = opts.spawnFn ?? spawn;
    this.localUrlsFn = opts.localUrls ?? detectLocalPhoneUrls;
    this.startTimeoutMs = opts.startTimeoutMs ?? START_TIMEOUT_MS;
    this.now = opts.now ?? Date.now;
    this.config = this.readConfig();
  }

  private configPath(): string | null {
    return this.dataDirFn ? join(this.dataDirFn(), "phone-bridge.json") : null;
  }

  private readConfig(): StoredPhoneConfig {
    const file = this.configPath();
    if (!file) return { autoStart: false, namedToken: "", namedUrl: "" };
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<StoredPhoneConfig>;
      return {
        autoStart: parsed.autoStart === true,
        namedToken: typeof parsed.namedToken === "string" ? parsed.namedToken.trim() : "",
        namedUrl: typeof parsed.namedUrl === "string" ? parsed.namedUrl.trim() : "",
      };
    } catch {
      return { autoStart: false, namedToken: "", namedUrl: "" };
    }
  }

  private writeConfig(): void {
    const file = this.configPath();
    if (!file) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(this.config, null, 2));
    } catch { /* best effort */ }
  }

  private usesNamed(): boolean {
    return Boolean(this.config.namedToken && this.config.namedUrl);
  }

  status(): PhoneBridgeStatus {
    const port = this.portFn();
    return {
      state: this.state,
      mode: this.usesNamed() ? "named" : "quick",
      url: this.url,
      startedAt: this.startedAt,
      error: this.error,
      hasCloudflared: this.resolveBinary() !== null,
      autoStart: this.config.autoStart,
      hasNamedToken: Boolean(this.config.namedToken),
      namedUrl: this.config.namedUrl || null,
      localUrls: this.localUrlsFn(port),
    };
  }

  updateConfig(patch: PhoneBridgeConfigPatch): PhoneBridgeStatus {
    const next: StoredPhoneConfig = { ...this.config };
    if (typeof patch.autoStart === "boolean") next.autoStart = patch.autoStart;
    if (typeof patch.namedToken === "string") {
      const cleanToken = patch.namedToken.trim();
      if (cleanToken && /\s/.test(cleanToken)) {
        throw new Error("Cloudflare tunnel token cannot contain whitespace.");
      }
      next.namedToken = cleanToken;
      if (!cleanToken) next.namedUrl = "";
    }
    if (typeof patch.namedUrl === "string") {
      next.namedUrl = normalizeNamedTunnelUrl(patch.namedUrl);
    }
    this.config = next;
    this.writeConfig();
    return this.status();
  }

  autoStartIfEnabled(): void {
    if (!this.config.autoStart) return;
    const timer = setTimeout(() => {
      if (this.config.autoStart && this.state === "stopped") {
        void this.start().catch(() => {});
      }
    }, 4_000);
    if (typeof timer.unref === "function") timer.unref();
  }

  async start(): Promise<PhoneBridgeStatus> {
    if (this.state === "live" && this.url && this.child && this.child.exitCode === null) {
      return this.status();
    }
    if (this.startingPromise) return this.startingPromise;

    const binary = this.resolveBinary();
    if (!binary) {
      this.state = "error";
      this.url = null;
      this.startedAt = null;
      this.error = "cloudflared is not bundled or installed on this computer.";
      return this.status();
    }

    const port = this.portFn();
    const named = this.usesNamed();
    this.stopChildOnly();
    this.stopping = false;
    this.state = "starting";
    this.url = null;
    this.startedAt = null;
    this.error = null;

    const args = named
      ? ["tunnel", "--no-autoupdate", "run", "--token", this.config.namedToken]
      : ["tunnel", "--url", `http://127.0.0.1:${port}`, "--no-autoupdate"];

    const promise = new Promise<PhoneBridgeStatus>((resolve) => {
      let settled = false;
      let lastLine = "";
      let namedFallback: ReturnType<typeof setTimeout> | null = null;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (namedFallback) clearTimeout(namedFallback);
        this.startingPromise = null;
        resolve(this.status());
      };

      const child = this.spawnFn(binary, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      this.child = child;

      const timer = setTimeout(() => {
        if (settled) return;
        this.state = "error";
        this.url = null;
        this.startedAt = null;
        this.error = "Timed out waiting for Cloudflare tunnel. Check your internet connection and try again.";
        this.stopChildOnly();
        finish();
      }, this.startTimeoutMs);
      if (typeof timer.unref === "function") timer.unref();

      const markLive = (liveUrl: string) => {
        this.url = liveUrl;
        this.state = "live";
        this.startedAt = this.now();
        this.error = null;
        finish();
      };

      if (named) {
        namedFallback = setTimeout(() => {
          if (!settled && this.child === child && child.exitCode === null) {
            markLive(this.config.namedUrl);
          }
        }, Math.min(NAMED_FALLBACK_LIVE_MS, this.startTimeoutMs));
        if (typeof namedFallback.unref === "function") namedFallback.unref();
      }

      const onOutput = (buf: Buffer | string) => {
        const text = String(buf);
        const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (lines.length) lastLine = lines[lines.length - 1].slice(0, 220);
        if (this.url) return;
        if (named) {
          if (NAMED_READY_RE.test(text)) markLive(this.config.namedUrl);
          return;
        }
        const found = extractQuickTunnelUrl(text);
        if (found) markLive(found);
      };

      child.stdout?.on("data", onOutput);
      child.stderr?.on("data", onOutput);

      child.on("error", (err) => {
        if (this.child === child) this.child = null;
        this.state = "error";
        this.url = null;
        this.startedAt = null;
        this.error = `Could not start tunnel: ${err.message}`;
        finish();
      });

      child.on("exit", (code, signal) => {
        if (this.child === child) this.child = null;
        const wasStopping = this.stopping;
        this.stopping = false;
        if (!settled) {
          this.state = wasStopping ? "stopped" : "error";
          this.url = null;
          this.startedAt = null;
          this.error = wasStopping
            ? null
            : lastLine || `Tunnel exited before connecting (${signal ?? code ?? "unknown"}).`;
          finish();
          return;
        }
        this.url = null;
        this.startedAt = null;
        if (wasStopping) {
          this.state = "stopped";
          this.error = null;
        } else {
          this.state = "error";
          this.error = lastLine || `Tunnel closed unexpectedly (${signal ?? code ?? "unknown"}).`;
        }
      });
    });

    this.startingPromise = promise;
    return promise;
  }

  stop(): PhoneBridgeStatus {
    this.stopping = true;
    this.stopChildOnly();
    this.state = "stopped";
    this.url = null;
    this.startedAt = null;
    this.error = null;
    return this.status();
  }

  private stopChildOnly(): void {
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.kill("SIGTERM");
    } catch {
      try {
        child.kill();
      } catch { /* already exited */ }
    }
  }
}
