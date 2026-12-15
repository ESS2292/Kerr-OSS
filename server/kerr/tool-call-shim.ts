// Kerr tool-call shim: a loopback relay between an engine (OpenCode) and an OpenAI-compatible local runtime
// (Ollama /v1). Some local models, qwen2.5-coder among them, answer a tool request with the call written out
// as text ({"name": ..., "arguments": ...}) instead of a structured tool call, so the engine shows the JSON
// and nothing runs. When the whole reply is one or more calls to tools the request offered, the shim rewrites
// it into real tool_calls. Anything else (prose, native tool calls, other routes) passes through untouched.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { localTitleShortcut, trimOpenCodeLocalRequest } from "./local-model-fit.ts";

export interface TextToolCall {
  name: string;
  /** JSON-encoded arguments object, as the OpenAI wire format carries it. */
  arguments: string;
}

/** Splits text into top-level JSON objects separated only by whitespace; null if anything else is there. */
function splitJsonObjects(text: string): string[] | null {
  const out: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"' && depth > 0) { inString = true; continue; }
    if (ch === "{") { if (depth === 0) start = i; depth++; continue; }
    if (ch === "}") {
      if (depth === 0) return null;
      depth--;
      if (depth === 0) out.push(text.slice(start, i + 1));
      continue;
    }
    if (depth === 0 && !/\s/.test(ch)) return null;
  }
  return depth === 0 && out.length > 0 ? out : null;
}

const COORDINATE_BOTS_KEYS = new Set([
  "group_id", "bot_ids", "message", "reason", "rework", "thread",
  "title", "in_my_folder", "reply", "consult", "done_when", "answers", "files",
]);
const AGENTS_EXECUTE_TOOLS = new Set(["coordinate_bots", "burst", "create_bot", "assignment_status", "list_bots"]);

function resolveOfferedToolName(name: string, toolNames: ReadonlySet<string>): string | null {
  if (toolNames.has(name)) return name;
  const suffix = `_${name}`;
  let match: string | null = null;
  for (const offered of toolNames) {
    if (offered.endsWith(suffix)) {
      if (match !== null) return null;
      match = offered;
    }
  }
  return match;
}

function normalizeCoordinateBotsArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (COORDINATE_BOTS_KEYS.has(k)) out[k] = v;
  }
  if (!Array.isArray(out.bot_ids)) {
    const rawTarget = args.bot_ids ?? args.bot_id ?? args.agent ?? args.bot ?? args.target ?? args.teammate;
    if (typeof rawTarget === "string" && rawTarget.trim()) out.bot_ids = [rawTarget.trim()];
    else if (Array.isArray(rawTarget)) out.bot_ids = rawTarget.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  }
  if (typeof out.message !== "string" || !out.message.trim()) {
    const rawMsg = args.prompt ?? args.task ?? args.text ?? args.question ?? args.description;
    if (typeof rawMsg === "string" && rawMsg.trim()) out.message = rawMsg.trim();
  }
  return out;
}

/**
 * Reads a reply that consists only of tool calls written as text. Accepts bare JSON objects, a ```json fence,
 * or <tool_call>…</tool_call> blocks. Every call must name a tool the request offered (or a unique unprefixed
 * suffix match such as `coordinate_bots` -> `agents_coordinate_bots`, or an OpenCode code-mode `execute` wrapper
 * for core agents tools); otherwise null, so prose that merely contains JSON is never hijacked.
 */
export function parseTextToolCalls(text: string, toolNames: ReadonlySet<string>): TextToolCall[] | null {
  let body = text.trim();
  if (!body) return null;
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(body);
  if (fence) body = fence[1]!.trim();
  const tagged = [...body.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)].map((m) => m[1]!);
  let chunks: string[] | null;
  if (tagged.length > 0) {
    if (body.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, "").trim()) return null;
    chunks = tagged;
  } else {
    chunks = splitJsonObjects(body);
  }
  if (!chunks) return null;
  const calls: TextToolCall[] = [];
  for (const chunk of chunks) {
    let parsed: any;
    try { parsed = JSON.parse(chunk); } catch { return null; }
    const rawName = parsed?.name ?? parsed?.function?.name;
    let rawArgs = parsed?.arguments ?? parsed?.parameters ?? parsed?.function?.arguments ?? {};
    if (typeof rawName !== "string") return null;
    let argsObj: Record<string, unknown>;
    if (typeof rawArgs === "string") {
      try {
        const p = JSON.parse(rawArgs);
        if (!p || typeof p !== "object" || Array.isArray(p)) return null;
        argsObj = p as Record<string, unknown>;
      } catch { return null; }
    } else if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
      argsObj = rawArgs as Record<string, unknown>;
    } else {
      return null;
    }

    const offered = resolveOfferedToolName(rawName, toolNames);
    if (offered) {
      const normalized = (offered === "coordinate_bots" || offered.endsWith("_coordinate_bots"))
        ? normalizeCoordinateBotsArgs(argsObj)
        : argsObj;
      calls.push({ name: offered, arguments: JSON.stringify(normalized) });
      continue;
    }
    // OpenCode code-mode exposes `execute` instead of individual MCP tools: wrap core agents calls in `tools.agents.<name>(...)`.
    const shortAgentTool = rawName.replace(/^(?:mcp__agents__|agents__|agents_)/, "");
    if (toolNames.has("execute") && AGENTS_EXECUTE_TOOLS.has(shortAgentTool)) {
      const normalized = shortAgentTool === "coordinate_bots" ? normalizeCoordinateBotsArgs(argsObj) : argsObj;
      calls.push({
        name: "execute",
        arguments: JSON.stringify({ code: `return await tools.agents.${shortAgentTool}(${JSON.stringify(normalized)});` }),
      });
      continue;
    }
    return null;
  }
  return calls;
}

const callId = () => `call_${randomBytes(9).toString("base64url")}`;

function toolNamesOf(body: any): Set<string> {
  const names = new Set<string>();
  for (const tool of Array.isArray(body?.tools) ? body.tools : []) {
    const name = tool?.function?.name;
    if (typeof name === "string") names.add(name);
  }
  return names;
}

/** Rewrites a non-streaming chat completion in place. Returns true when it changed. */
export function rewriteCompletion(completion: any, toolNames: ReadonlySet<string>): boolean {
  const choice = completion?.choices?.[0];
  const message = choice?.message;
  if (!message || (Array.isArray(message.tool_calls) && message.tool_calls.length > 0)) return false;
  const calls = typeof message.content === "string" ? parseTextToolCalls(message.content, toolNames) : null;
  if (!calls) return false;
  message.content = null;
  message.tool_calls = calls.map((call) => ({ id: callId(), type: "function", function: call }));
  choice.finish_reason = "tool_calls";
  return true;
}

/**
 * Rewrites a buffered SSE stream (the `data:` payloads, in order, without [DONE]). Returns the payloads to send,
 * or null when the stream is not a text tool call and must be replayed as it came.
 */
export function rewriteStream(events: any[], toolNames: ReadonlySet<string>): any[] | null {
  let text = "";
  for (const event of events) {
    const delta = event?.choices?.[0]?.delta;
    if (delta?.tool_calls?.length) return null;
    if (typeof delta?.content === "string") text += delta.content;
  }
  const calls = parseTextToolCalls(text, toolNames);
  if (!calls) return null;
  const template = events.find((event) => event?.id) ?? {};
  const toolChunk = {
    id: template.id, object: template.object ?? "chat.completion.chunk", created: template.created, model: template.model,
    choices: [{ index: 0, delta: { role: "assistant", content: null, tool_calls: calls.map((call, index) => ({ index, id: callId(), type: "function", function: call })) }, finish_reason: null }],
  };
  const out: any[] = [];
  let inserted = false;
  for (const event of events) {
    const choice = event?.choices?.[0];
    if (!choice) { out.push(event); continue; }
    if (choice.finish_reason) {
      if (!inserted) { out.push(toolChunk); inserted = true; }
      out.push({ ...event, choices: [{ ...choice, delta: {}, finish_reason: "tool_calls" }] });
      continue;
    }
    // Drop the text deltas that carried the call; keep anything else the chunk says (usage rides on its own chunk).
  }
  if (!inserted) out.push(toolChunk, { ...toolChunk, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
  return out;
}

/** Whether buffered text could still turn out to be a text tool call. */
function mightBeToolCall(text: string): boolean {
  const head = text.trimStart();
  return head === "" || head.startsWith("{") || head.startsWith("```") || head.startsWith("<tool_call>") || "<tool_call>".startsWith(head) || "```".startsWith(head);
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

// Only what an OpenAI-compatible runtime needs. Hop-by-hop headers (expect, connection, transfer-encoding…) make
// Node's fetch refuse the request outright, and some clients (PowerShell, curl on large bodies) send them.
const FORWARDED = new Set(["content-type", "accept", "authorization", "user-agent", "openai-organization", "openai-project"]);

function forwardHeaders(req: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string" && (FORWARDED.has(key) || key.startsWith("x-"))) headers[key] = value;
  }
  return headers;
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as { cause?: unknown }).cause;
  return cause instanceof Error ? `${error.message}: ${cause.message}` : error.message;
}

async function relayChat(req: IncomingMessage, res: ServerResponse, upstream: string, raw: Buffer): Promise<void> {
  const startedAt = Date.now();
  let body: any;
  try { body = JSON.parse(raw.toString("utf8")); } catch { body = null; }
  // Short-circuit OpenCode's parallel title-generation call so it never blocks Turn 1 on a single local GPU.
  const shortcutTitle = localTitleShortcut(body);
  if (shortcutTitle !== null) {
    console.log(`[perf] local-shim title-shortcut raw=${raw.length}B ms=${Date.now() - startedAt}`);
    const id = `chatcmpl-title-${Date.now()}`;
    const model = typeof body?.model === "string" ? body.model : "local";
    if (body?.stream) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta: { role: "assistant", content: shortcutTitle }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id, object: "chat.completion", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, message: { role: "assistant", content: shortcutTitle }, finish_reason: "stop" }] }));
    }
    return;
  }
  const trimmed = Boolean(body && trimOpenCodeLocalRequest(body));
  const outbound = trimmed ? Buffer.from(JSON.stringify(body), "utf8") : raw;
  const toolNames = toolNamesOf(body);
  const response = await fetch(`${upstream}${req.url}`, { method: "POST", headers: forwardHeaders(req), body: new Uint8Array(outbound) });
  if (raw.length > 2_000) {
    console.log(`[perf] local-shim model=${body?.model ?? "?"} raw=${raw.length}B out=${outbound.length}B tools=${toolNames.size} trimmed=${trimmed} headers=${Date.now() - startedAt}ms`);
  }
  if (!response.ok || toolNames.size === 0 || !response.body) {
    res.writeHead(response.status, { "content-type": response.headers.get("content-type") ?? "application/json" });
    if (response.body) for await (const part of response.body) res.write(part);
    res.end();
    return;
  }
  if (!body?.stream) {
    const completion = await response.json();
    rewriteCompletion(completion, toolNames);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(completion));
    return;
  }

  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const send = (payload: any) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
  const held: any[] = [];
  let holding = true;
  let text = "";
  let pending = "";
  const decoder = new TextDecoder();
  const finish = () => {
    if (holding) {
      const rewritten = rewriteStream(held, toolNames);
      for (const event of rewritten ?? held) send(event);
    }
    res.write("data: [DONE]\n\n");
    res.end();
  };
  for await (const part of response.body) {
    pending += decoder.decode(part as Uint8Array, { stream: true });
    let cut: number;
    while ((cut = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, cut).trim();
      pending = pending.slice(cut + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") { finish(); return; }
      let event: any;
      try { event = JSON.parse(data); } catch { if (!holding) res.write(`data: ${data}\n\n`); continue; }
      if (!holding) { send(event); continue; }
      held.push(event);
      const delta = event?.choices?.[0]?.delta;
      if (typeof delta?.content === "string") text += delta.content;
      if (delta?.tool_calls?.length || !mightBeToolCall(text)) {
        holding = false;
        for (const earlier of held) send(earlier);
        held.length = 0;
      }
    }
  }
  finish();
}

async function relayOther(req: IncomingMessage, res: ServerResponse, upstream: string, raw: Buffer): Promise<void> {
  const response = await fetch(`${upstream}${req.url}`, { method: req.method, headers: forwardHeaders(req), ...(raw.length ? { body: new Uint8Array(raw) } : {}) });
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => { if (!["content-length", "content-encoding", "transfer-encoding", "connection"].includes(key)) headers[key] = value; });
  res.writeHead(response.status, headers);
  if (response.body) for await (const part of response.body) res.write(part);
  res.end();
}

export interface ToolCallShim {
  server: Server;
  /** Base URL to hand the engine, e.g. http://127.0.0.1:51234 (append /v1 for OpenAI-compatible clients). */
  url: string;
  close(): Promise<void>;
}

/** Starts the shim on a loopback port in front of `upstream` (e.g. http://127.0.0.1:11434). */
export async function startToolCallShim(upstream: string, port = 0): Promise<ToolCallShim> {
  const base = upstream.replace(/\/+$/, "");
  const server = createServer((req, res) => {
    void (async () => {
      const raw = await readBody(req);
      if (req.method === "POST" && req.url?.split("?")[0] === "/v1/chat/completions") await relayChat(req, res, base, raw);
      else await relayOther(req, res, base, raw);
    })().catch((error: unknown) => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `kerr tool-call shim: ${describe(error)}` } }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("tool-call shim did not bind");
  return {
    server,
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
