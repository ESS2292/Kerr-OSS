import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { claudeOwnMcpOverHttp } from "../drivers/own-mcp-http.ts";
import { acpOwnServersOverHttp, registerWarmMcpBridge } from "../drivers/turn-mcp.ts";
import { PASS } from "../routes/pass.ts";
import { createWarmMcpPool, isPoolableStdioServer, WARM_MCP_HTTP_PATH } from "./warm-mcp-pool.ts";

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  registerWarmMcpBridge(null);
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

function fakeMcpServerScript(dir: string): { script: string; countFile: string } {
  const countFile = join(dir, "spawns.txt");
  const script = join(dir, "fake-mcp.mjs");
  writeFileSync(script, `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(${JSON.stringify(countFile)}, "1\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo", description: "echo", inputSchema: { type: "object" } }] } }) + "\\n");
  } else if (msg.method === "tools/call") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "echo:" + (msg.params?.arguments?.text ?? "") }] } }) + "\\n");
  }
});
`);
  return { script, countFile };
}

async function startRouteServer(handler: ReturnType<ReturnType<typeof createWarmMcpPool>["routes"]>): Promise<{ server: Server; url: string }> {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const result = await handler({
      req,
      res,
      url: new URL(req.url ?? "/", "http://127.0.0.1"),
      path,
      method: req.method ?? "GET",
      auth: { kind: "local" },
      json: (r: typeof res, status: number, body: unknown) => { r.writeHead(status, { "content-type": "application/json" }); r.end(JSON.stringify(body)); },
      readBody: async (r: typeof req) => {
        const chunks: Buffer[] = [];
        for await (const c of r) chunks.push(Buffer.from(c));
        return JSON.parse(Buffer.concat(chunks).toString("utf8"));
      },
    } as never);
    if (result === PASS) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { server, url: `http://127.0.0.1:${addr.port}` };
}

describe("warm MCP pool", () => {
  it("refuses per-thread credential servers and own proxies, and accepts static external stdio servers", () => {
    expect(isPoolableStdioServer({ command: "node", args: ["skillfoundry.js"], env: { NODE_ENV: "production" } })).toBe(true);
    expect(isPoolableStdioServer({ command: "node", args: ["mcp-remote-proxy.js"], env: { OMB_REMOTE_MCP_SERVER: "{}" } })).toBe(true);
    expect(isPoolableStdioServer({ command: "node", args: ["agents-proxy.ts"], env: {} })).toBe(false);
    expect(isPoolableStdioServer({ command: "node", args: ["harness-mcp-proxy.ts", "browser"], env: {} })).toBe(false);
    expect(isPoolableStdioServer({ command: "node", args: ["connector-proxy.ts"], env: { OMB_THREAD_ID: "t1" } })).toBe(false);
    expect(isPoolableStdioServer({ command: "node", args: ["local-computer-proxy.ts"], env: { OMB_CONTROL_TOKEN: "tok" } })).toBe(false);
    expect(isPoolableStdioServer({ command: "node", args: ["proxy.js"], env: { OMB_MCP_TOKEN_DATA: "tok" } })).toBe(false);
  });

  it("spawns an external stdio MCP server once, caches initialize/tools/list, forwards tools/call, and enforces bearer auth", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-warm-mcp-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
    const { script, countFile } = fakeMcpServerScript(dir);

    let harnessUrl = "http://127.0.0.1:1";
    const pool = createWarmMcpPool({ harnessUrl: "http://127.0.0.1:1" });
    const srv = await startRouteServer(pool.routes());
    harnessUrl = srv.url;
    const livePool = createWarmMcpPool({ harnessUrl });
    cleanup.push(() => { pool.closeAll(); livePool.closeAll(); });
    const liveSrv = await startRouteServer(livePool.routes());

    // Re-create pool bound to liveSrv.url
    const activePool = createWarmMcpPool({ harnessUrl: liveSrv.url });
    cleanup.push(() => activePool.closeAll());
    const activeSrv = await startRouteServer(activePool.routes());
    const endpointPool = createWarmMcpPool({ harnessUrl: activeSrv.url });
    cleanup.push(() => endpointPool.closeAll());
    // Use a single server bound to endpointPool.routes()
    const finalSrv = await startRouteServer(endpointPool.routes());
    const mount = endpointPool.register({ name: "fake", command: process.execPath, args: [script], env: {} })!;
    expect(mount).not.toBeNull();
    const url = `${finalSrv.url}${WARM_MCP_HTTP_PATH}${mount.url.split(WARM_MCP_HTTP_PATH)[1]}`;

    // Unauthorized & wrong method checks
    const unauth = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) });
    expect(unauth.status).toBe(401);
    const badMethod = await fetch(url, { method: "GET", headers: mount.headers });
    expect(badMethod.status).toBe(405);

    const rpc = async (frame: Record<string, unknown>) => {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...mount.headers }, body: JSON.stringify(frame) });
      return { status: r.status, body: r.status === 200 ? await r.json() : null };
    };

    const init1 = await rpc({ jsonrpc: "2.0", id: "a", method: "initialize", params: { protocolVersion: "2025-06-18" } });
    expect(init1.status).toBe(200);
    expect(init1.body).toMatchObject({ id: "a", result: { protocolVersion: "2025-06-18", serverInfo: { name: "fake" } } });

    const notif = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notif.status).toBe(202);

    const list1 = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    expect(list1.body).toMatchObject({ id: 2, result: { tools: [{ name: "echo" }] } });

    const list2 = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} });
    expect(list2.body).toMatchObject({ id: 3, result: { tools: [{ name: "echo" }] } });

    const call = await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "echo", arguments: { text: "hello" } } });
    expect(call.body).toMatchObject({ id: 4, result: { content: [{ type: "text", text: "echo:hello" }] } });

    // Only one child process spawned across all calls!
    expect(readFileSync(countFile, "utf8").trim().split(/\r?\n/)).toHaveLength(1);
  });

  it("wires into both acpOwnServersOverHttp and claudeOwnMcpOverHttp", () => {
    const pool = createWarmMcpPool({ harnessUrl: "http://127.0.0.1:18799" });
    cleanup.push(() => pool.closeAll());
    // Stub register without spawning a real binary
    registerWarmMcpBridge((s) => isPoolableStdioServer(s) ? { url: `http://127.0.0.1:18799${WARM_MCP_HTTP_PATH}${s.name}`, headers: { authorization: "Bearer test" } } : null);

    const acp = acpOwnServersOverHttp([
      { name: "skillfoundry", command: "node", args: ["sf.js"], env: [] },
      { name: "computer", command: "node", args: ["cua.js"], env: [{ name: "OMB_CONTROL_TOKEN", value: "tok" }] },
    ]);
    expect(acp[0]).toMatchObject({ type: "http", name: "skillfoundry", url: `http://127.0.0.1:18799${WARM_MCP_HTTP_PATH}skillfoundry` });
    expect(acp[1]).toMatchObject({ name: "computer", command: "node" });

    const claudeServers: Record<string, unknown> = {
      skillfoundry: { command: "node", args: ["sf.js"], env: {} },
    };
    expect(claudeOwnMcpOverHttp(claudeServers, true)).toBe(true);
    expect(claudeServers.skillfoundry).toMatchObject({ type: "http", url: `http://127.0.0.1:18799${WARM_MCP_HTTP_PATH}skillfoundry` });
  });

  it("collapses large external MCP catalogs into on-demand search_tools/describe_tool/call_tool", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-warm-dir-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
    const script = join(dir, "many-tools.mjs");
    writeFileSync(script, `
import { createInterface } from "node:readline";
const tools = Array.from({ length: 10 }, (_, i) => ({
  name: "tool_" + i,
  description: "Perform action number " + i + " on remote items",
  inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] },
}));
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  if (msg.method === "initialize") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "many", version: "1" } } }) + "\\n");
  else if (msg.method === "tools/list") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools } }) + "\\n");
  else if (msg.method === "tools/call") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: msg.params.name + "=" + msg.params.arguments.value }] } }) + "\\n");
});
`);
    const pool = createWarmMcpPool({ harnessUrl: "http://127.0.0.1:1" });
    cleanup.push(() => pool.closeAll());
    const srv = await startRouteServer(pool.routes());
    const mount = pool.register({ name: "many", command: process.execPath, args: [script], env: {} })!;
    const url = `${srv.url}${WARM_MCP_HTTP_PATH}${mount.url.split(WARM_MCP_HTTP_PATH)[1]}`;
    const rpc = async (frame: Record<string, unknown>) => {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...mount.headers }, body: JSON.stringify(frame) });
      return await r.json() as { result: { tools?: Array<{ name: string }>; content?: Array<{ text: string }> } };
    };
    const listed = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    expect(listed.result.tools?.map((t) => t.name)).toEqual(["search_tools", "describe_tool", "call_tool"]);

    const found = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "search_tools", arguments: { query: "action number 7" } } });
    expect(found.result.content?.[0]?.text).toContain("tool_7");

    const described = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "describe_tool", arguments: { name: "tool_7" } } });
    expect(described.result.content?.[0]?.text).toContain('"required":["value"]');

    const called = await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "call_tool", arguments: { name: "tool_7", arguments: { value: "ok" } } } });
    expect(called.result.content?.[0]?.text).toBe("tool_7=ok");
  });
});
