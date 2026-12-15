// Keeps eligible external/relayed stdio MCP servers (such as remote OAuth MCP proxies and user stdio servers)
// warm in one shared localhost Streamable HTTP pool per server boot, so new engine sessions connect in milliseconds
// instead of spawning fresh Node processes and redoing remote handshakes on every `session/new`.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

import type { TurnStdioMcpServer } from "../drivers/turn-mcp.ts";
import { MAX_INPUT_BYTES, MAX_OUTPUT_BYTES } from "../harness-mcp-request.ts";
import { CALL_TOOL, DESCRIBE_TOOL, SEARCH_TOOL, ToolDirectory, type CatalogTool } from "../mcp-directory.ts";
import { PASS, type RouteContext, type RouteHandler } from "../routes/pass.ts";
import { subscribeHeartbeat } from "../sse-fanout.ts";

export const WARM_MCP_HTTP_PATH = "/api/internal/warm-mcp/";
export const CONNECTOR_TOOLS_CACHE_PATH = "/api/internal/connectors/tools-cache";

const PER_THREAD_ENV_KEYS = new Set([
  "OMB_THREAD_ID",
  "OMB_COMMS_TOKEN",
  "OMB_CONTROL_TOKEN",
  "OMB_CONNECTOR_TOKEN",
  "OMB_PHONE_TOKEN",
]);
const OWN_PROXY_SCRIPT = /(?:^|[\\/])(?:harness-mcp-proxy|agents-proxy)\.[jt]s$/;
const KEEPALIVE_MS = 15_000;
const IDLE_MS = 30 * 60_000;
const TOOLS_TTL_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 5 * 60_000;
const ON_DEMAND_MIN_TOOLS = 6;
const ON_DEMAND_MIN_BYTES = 4_000;

type RpcFrame = { jsonrpc?: string; id?: string | number | null; method?: string; params?: unknown; result?: unknown; error?: unknown };

const isRequest = (frame: RpcFrame | null | undefined): frame is RpcFrame & { id: string | number | null } =>
  Boolean(frame && typeof frame === "object" && Object.hasOwn(frame, "id"));

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Security invariant: never share a server carrying per-thread or per-turn capability tokens across sessions. */
export function isPoolableStdioServer(server: Pick<TurnStdioMcpServer, "command" | "args" | "env">): boolean {
  if (!server.command || !Array.isArray(server.args)) return false;
  if (server.args.some((arg) => OWN_PROXY_SCRIPT.test(arg))) return false;
  for (const key of Object.keys(server.env ?? {})) {
    if (PER_THREAD_ENV_KEYS.has(key) || key.startsWith("OMB_MCP_TOKEN_")) return false;
  }
  return true;
}

function serverFingerprint(server: Pick<TurnStdioMcpServer, "command" | "args" | "env">): string {
  const envEntries = Object.entries(server.env ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return createHash("sha256").update(JSON.stringify([server.command, server.args, envEntries])).digest("hex");
}

function rpcError(id: string | number | null, message: string): RpcFrame {
  return { jsonrpc: "2.0", id, error: { code: -32000, message } };
}

class WarmStdioEntry {
  readonly id: string;
  readonly bearer: string;
  readonly spec: Pick<TurnStdioMcpServer, "name" | "command" | "args" | "env">;
  private child: ChildProcessWithoutNullStreams | null = null;
  private initPromise: Promise<RpcFrame> | null = null;
  private initResult: RpcFrame | null = null;
  private toolsPromise: Promise<RpcFrame> | null = null;
  private toolsCached: { result: RpcFrame; directory: ToolDirectory | null; at: number } | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (frame: RpcFrame) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private stdoutBuf = "";
  private closed = false;
  private readonly idleMs: number;
  private readonly toolsTtlMs: number;
  private readonly onDemandTools: boolean;

  constructor(
    id: string,
    spec: Pick<TurnStdioMcpServer, "name" | "command" | "args" | "env">,
    options: { idleMs?: number; toolsTtlMs?: number; onDemandTools?: boolean } = {},
  ) {
    this.id = id;
    this.bearer = randomBytes(32).toString("hex");
    this.spec = { name: spec.name, command: spec.command, args: [...spec.args], env: { ...spec.env } };
    this.idleMs = options.idleMs ?? IDLE_MS;
    this.toolsTtlMs = options.toolsTtlMs ?? TOOLS_TTL_MS;
    this.onDemandTools = options.onDemandTools ?? process.env.OMB_ON_DEMAND_TOOLS !== "0";
  }

  private bumpIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.closed) return;
    this.idleTimer = setTimeout(() => { this.stopChild("idle"); }, this.idleMs);
    this.idleTimer.unref?.();
  }

  private resetProcessState(reason: string): void {
    this.child = null;
    this.initPromise = null;
    this.initResult = null;
    this.toolsPromise = null;
    this.toolsCached = null;
    this.stdoutBuf = "";
    const err = new Error(`warm MCP ${this.spec.name} exited (${reason})`);
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    this.pending.clear();
  }

  private stopChild(reason: string): void {
    const proc = this.child;
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    this.resetProcessState(reason);
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      try { proc.kill(); } catch {}
    }
  }

  private ensureSpawned(): ChildProcessWithoutNullStreams {
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) return this.child;
    const proc = spawn(this.spec.command, this.spec.args, {
      env: { ...process.env, ...this.spec.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = proc;
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      if (this.child !== proc) return;
      this.stdoutBuf += chunk;
      let nl = this.stdoutBuf.indexOf("\n");
      while (nl >= 0) {
        const line = this.stdoutBuf.slice(0, nl).trim();
        this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
        nl = this.stdoutBuf.indexOf("\n");
        if (!line) continue;
        try {
          const parsed = JSON.parse(line) as RpcFrame;
          if (typeof parsed.id === "number") {
            const waiter = this.pending.get(parsed.id);
            if (waiter) {
              this.pending.delete(parsed.id);
              clearTimeout(waiter.timer);
              waiter.resolve(parsed);
            }
          }
        } catch {}
      }
    });
    proc.stderr.resume();
    proc.on("error", (err) => {
      if (this.child === proc) this.resetProcessState(err.message);
    });
    proc.on("close", (code, signal) => {
      if (this.child === proc) this.resetProcessState(`code=${code ?? "null"} signal=${signal ?? "null"}`);
    });
    return proc;
  }

  private sendRaw(method: string, params: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<RpcFrame> {
    const proc = this.ensureSpawned();
    const internalId = this.nextId++;
    return new Promise<RpcFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(internalId);
        reject(new Error(`warm MCP ${this.spec.name} timed out on ${method}`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(internalId, { resolve, reject, timer });
      const payload = JSON.stringify({ jsonrpc: "2.0", id: internalId, method, ...(params !== undefined ? { params } : {}) });
      try {
        proc.stdin.write(`${payload}\n`);
      } catch (err) {
        this.pending.delete(internalId);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private async ensureInitialized(): Promise<RpcFrame> {
    if (this.initResult && this.child && this.child.exitCode === null) return this.initResult;
    if (this.initPromise) return this.initPromise;
    const promise = (async () => {
      const reply = await this.sendRaw("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "kerr-warm-mcp", version: "1" },
      }, 30_000);
      if (this.child && this.child.exitCode === null) {
        try { this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`); } catch {}
      }
      this.initResult = reply;
      return reply;
    })();
    this.initPromise = promise;
    try {
      return await promise;
    } catch (err) {
      if (this.initPromise === promise) this.initPromise = null;
      throw err;
    }
  }

  /** Pre-warms initialize + tools/list in the background so the first session/new hits cache. */
  warm(): void {
    if (this.closed) return;
    this.bumpIdle();
    void this.ensureInitialized().then(() => this.listTools()).catch(() => {});
  }

  private async listTools(): Promise<RpcFrame> {
    if (this.toolsCached && Date.now() - this.toolsCached.at < this.toolsTtlMs && this.child && this.child.exitCode === null) {
      return this.toolsCached.result;
    }
    if (this.toolsPromise) return this.toolsPromise;
    const promise = (async () => {
      await this.ensureInitialized();
      const reply = await this.sendRaw("tools/list", {}, 30_000);
      if (!reply.error) {
        const rawTools = (reply.result as { tools?: unknown } | undefined)?.tools;
        const catalog = Array.isArray(rawTools) ? rawTools.filter((t): t is CatalogTool => Boolean(t && typeof t === "object" && typeof (t as { name?: unknown }).name === "string")) : [];
        const useDirectory = this.onDemandTools
          && (catalog.length > ON_DEMAND_MIN_TOOLS || JSON.stringify(catalog).length > ON_DEMAND_MIN_BYTES);
        if (useDirectory) {
          const directory = new ToolDirectory(catalog);
          const compact: RpcFrame = { jsonrpc: "2.0", result: { tools: directory.listed({ server: this.spec.name }) } };
          this.toolsCached = { result: compact, directory, at: Date.now() };
          return compact;
        }
        this.toolsCached = { result: reply, directory: null, at: Date.now() };
      }
      return reply;
    })();
    this.toolsPromise = promise;
    try {
      return await promise;
    } finally {
      if (this.toolsPromise === promise) this.toolsPromise = null;
    }
  }

  async handle(frame: RpcFrame): Promise<RpcFrame | undefined> {
    this.bumpIdle();
    if (!isRequest(frame)) return undefined;
    const callerId = frame.id;
    const method = typeof frame.method === "string" ? frame.method : "";
    try {
      if (method === "initialize") {
        const init = await this.ensureInitialized();
        const asked = (frame.params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
        const result = init.result && typeof init.result === "object"
          ? { ...(init.result as Record<string, unknown>), ...(typeof asked === "string" ? { protocolVersion: asked } : {}) }
          : init.result;
        return init.error ? { jsonrpc: "2.0", id: callerId, error: init.error } : { jsonrpc: "2.0", id: callerId, result };
      }
      if (method === "tools/list" && (!frame.params || Object.keys(frame.params as Record<string, unknown>).length === 0)) {
        const listed = await this.listTools();
        return listed.error ? { jsonrpc: "2.0", id: callerId, error: listed.error } : { jsonrpc: "2.0", id: callerId, result: listed.result };
      }
      if (method === "ping") return { jsonrpc: "2.0", id: callerId, result: {} };
      if (method === "tools/call" && frame.params && typeof frame.params === "object") {
        const callParams = frame.params as { name?: unknown; arguments?: unknown };
        const toolName = typeof callParams.name === "string" ? callParams.name : "";
        if (toolName === SEARCH_TOOL || toolName === DESCRIBE_TOOL || toolName === CALL_TOOL) {
          if (!this.toolsCached) await this.listTools();
          const directory = this.toolsCached?.directory;
          if (directory) {
            if (toolName === SEARCH_TOOL) return { jsonrpc: "2.0", id: callerId, result: await directory.search(callParams.arguments) };
            if (toolName === DESCRIBE_TOOL) return { jsonrpc: "2.0", id: callerId, result: directory.describe(callParams.arguments) };
            const resolved = directory.call(callParams.arguments);
            if ("answer" in resolved) return { jsonrpc: "2.0", id: callerId, result: resolved.answer };
            await this.ensureInitialized();
            const reply = await this.sendRaw("tools/call", { name: resolved.name, arguments: resolved.arguments });
            return reply.error ? { jsonrpc: "2.0", id: callerId, error: reply.error } : { jsonrpc: "2.0", id: callerId, result: reply.result };
          }
        }
      }
      await this.ensureInitialized();
      const reply = await this.sendRaw(method, frame.params);
      return reply.error ? { jsonrpc: "2.0", id: callerId, error: reply.error } : { jsonrpc: "2.0", id: callerId, result: reply.result };
    } catch (err) {
      return rpcError(callerId, err instanceof Error ? err.message : String(err));
    }
  }

  close(): void {
    this.closed = true;
    this.stopChild("shutdown");
  }
}

function wantsStream(headers: IncomingHttpHeaders, frames: RpcFrame[]): boolean {
  return /\btext\/event-stream\b/.test(headers.accept ?? "") && frames.some((frame) => isRequest(frame) && frame.method === "tools/call");
}

export function createWarmMcpPool(options: { harnessUrl: string; keepaliveMs?: number; idleMs?: number; toolsTtlMs?: number; authorizeConnector?: (header: string | string[] | undefined) => boolean }) {
  const byFingerprint = new Map<string, WarmStdioEntry>();
  const byId = new Map<string, WarmStdioEntry>();
  const connectorCache = new Map<string, { tools: unknown[]; at: number }>();
  const keepaliveMs = options.keepaliveMs ?? KEEPALIVE_MS;
  const toolsTtlMs = options.toolsTtlMs ?? TOOLS_TTL_MS;

  return {
    register(server: TurnStdioMcpServer): { url: string; headers: Record<string, string> } | null {
      if (!isPoolableStdioServer(server)) return null;
      const fp = serverFingerprint(server);
      let entry = byFingerprint.get(fp);
      if (!entry) {
        const id = fp.slice(0, 16);
        entry = new WarmStdioEntry(id, server, { idleMs: options.idleMs, toolsTtlMs: options.toolsTtlMs });
        byFingerprint.set(fp, entry);
        byId.set(id, entry);
        entry.warm();
      }
      return {
        url: `${options.harnessUrl}${WARM_MCP_HTTP_PATH}${entry.id}`,
        headers: { authorization: `Bearer ${entry.bearer}` },
      };
    },

    routes(): RouteHandler {
      return async function warmMcpHttpRoutes({ req, res, url, path, method, json, readBody }: RouteContext): ReturnType<RouteHandler> {
        if (path === CONNECTOR_TOOLS_CACHE_PATH) {
          if (!options.authorizeConnector?.(req.headers.authorization)) return json(res, 401, { error: "unauthorized" });
          if (method === "GET") {
            const key = url.searchParams.get("key") ?? "";
            const hit = /^[0-9a-f]{64}$/.test(key) ? connectorCache.get(key) : undefined;
            if (!hit || Date.now() - hit.at >= toolsTtlMs) return json(res, 404, { error: "cache miss" });
            return json(res, 200, { tools: hit.tools });
          }
          if (method === "POST") {
            const body = await readBody(req, MAX_INPUT_BYTES) as { key?: unknown; tools?: unknown } | null;
            if (!body || typeof body.key !== "string" || !/^[0-9a-f]{64}$/.test(body.key) || !Array.isArray(body.tools)) {
              return json(res, 400, { error: "invalid cache payload" });
            }
            if (connectorCache.size >= 32) connectorCache.delete(connectorCache.keys().next().value!);
            connectorCache.set(body.key, { tools: body.tools, at: Date.now() });
            return json(res, 204, {});
          }
          res.writeHead(405, { allow: "GET, POST" });
          res.end();
          return;
        }
        if (!path.startsWith(WARM_MCP_HTTP_PATH)) return PASS;
        const id = path.slice(WARM_MCP_HTTP_PATH.length);
        const entry = byId.get(id);
        if (!entry) return json(res, 404, { error: "no such warm MCP server" });
        if (method !== "POST") {
          res.writeHead(405, { allow: "POST" });
          res.end();
          return;
        }
        const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
        if (!token || !safeEqual(token, entry.bearer)) return json(res, 401, { error: "unauthorized" });
        const body = await readBody(req, MAX_INPUT_BYTES);
        const frames: RpcFrame[] = Array.isArray(body) ? body : [body as RpcFrame];

        let sent = 0;
        const capped = (frame: RpcFrame, reply: RpcFrame | undefined): RpcFrame | undefined => {
          if (reply === undefined) return undefined;
          const size = Buffer.byteLength(JSON.stringify(reply));
          const kept = sent + size > MAX_OUTPUT_BYTES
            ? rpcError(isRequest(frame) ? frame.id : null, `The ${entry.spec.name} answer exceeded the size limit.`)
            : reply;
          sent += kept === reply ? size : Buffer.byteLength(JSON.stringify(kept));
          return kept;
        };

        if (wantsStream(req.headers, frames)) {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive" });
          res.flushHeaders();
          const safeWrite = (chunk: string) => {
            if (res.writableEnded || res.destroyed) return;
            try { res.write(chunk); } catch { /* client disconnected */ }
          };
          const stopKeepalive = subscribeHeartbeat(keepaliveMs, () => safeWrite(": keepalive\n\n"));
          res.once("close", stopKeepalive);
          res.once("error", stopKeepalive);
          try {
            await Promise.all(frames.map(async (frame) => {
              const reply = capped(frame, await entry.handle(frame));
              if (reply !== undefined) safeWrite(`data: ${JSON.stringify(reply)}\n\n`);
            }));
          } finally {
            stopKeepalive();
            res.off("close", stopKeepalive);
            res.off("error", stopKeepalive);
            if (!res.writableEnded && !res.destroyed) {
              try { res.end(); } catch { /* socket closed */ }
            }
          }
          return;
        }

        const replies = (await Promise.all(frames.map(async (frame) => capped(frame, await entry.handle(frame))))).filter((r): r is RpcFrame => r !== undefined);
        if (!replies.length) {
          res.writeHead(202);
          res.end();
          return;
        }
        json(res, 200, Array.isArray(body) ? replies : replies[0]);
      };
    },

    closeAll(): void {
      for (const entry of byFingerprint.values()) entry.close();
      byFingerprint.clear();
      byId.clear();
    },

    size: (): number => byFingerprint.size,
  };
}
export type WarmMcpPool = ReturnType<typeof createWarmMcpPool>;
