import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseTextToolCalls, startToolCallShim, type ToolCallShim } from "./tool-call-shim.ts";

const tools = new Set(["write_file", "read_file"]);

describe("parseTextToolCalls", () => {
  it("reads a bare JSON call (qwen2.5-coder's form)", () => {
    expect(parseTextToolCalls('{"name": "write_file", "arguments": {"path": "hello.py", "content": "print(\'hi\')"}}', tools))
      .toEqual([{ name: "write_file", arguments: JSON.stringify({ path: "hello.py", content: "print('hi')" }) }]);
  });
  it("reads fenced, tagged and multiple calls, and string arguments", () => {
    expect(parseTextToolCalls('```json\n{"name":"read_file","arguments":{"path":"a"}}\n```', tools)?.[0]?.name).toBe("read_file");
    expect(parseTextToolCalls('<tool_call>{"name":"read_file","arguments":{"path":"a"}}</tool_call>\n<tool_call>{"name":"read_file","arguments":{"path":"b"}}</tool_call>', tools)).toHaveLength(2);
    expect(parseTextToolCalls('{"name":"read_file","arguments":{"path":"a"}}\n{"name":"write_file","arguments":{"path":"b","content":"}{"}}', tools)).toHaveLength(2);
    expect(parseTextToolCalls('{"name":"read_file","arguments":"{\\"path\\":\\"a\\"}"}', tools)).toEqual([{ name: "read_file", arguments: '{"path":"a"}' }]);
  });
  it("leaves prose, unknown tools and broken JSON alone", () => {
    expect(parseTextToolCalls('Here is the file: {"name":"write_file","arguments":{}}', tools)).toBeNull();
    expect(parseTextToolCalls('{"name":"rm_rf","arguments":{}}', tools)).toBeNull();
    expect(parseTextToolCalls('{"name":"write_file","arguments":{', tools)).toBeNull();
    expect(parseTextToolCalls('{"answer": 42}', tools)).toBeNull();
    expect(parseTextToolCalls("", tools)).toBeNull();
  });
});

// A fake Ollama /v1 that streams whatever the test queued, split into small deltas like a real model.
let upstream: Server;
let shim: ToolCallShim;
let reply: { text?: string; native?: boolean } = {};
let lastBody: any;

function chunk(delta: object, finish: string | null = null) {
  return `data: ${JSON.stringify({ id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: "qwen2.5-coder:7b-16k", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

beforeAll(async () => {
  upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); res.end('{"data":[{"id":"qwen2.5-coder:7b-16k"}]}'); return; }
    lastBody = JSON.parse(raw);
    if (!lastBody.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "c", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: reply.text }, finish_reason: "stop" }] }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(chunk({ role: "assistant", content: "" }));
    if (reply.native) res.write(chunk({ tool_calls: [{ index: 0, id: "n1", type: "function", function: { name: "read_file", arguments: '{"path":"x"}' } }] }));
    for (let i = 0; i < (reply.text ?? "").length; i += 7) res.write(chunk({ content: reply.text!.slice(i, i + 7) }));
    res.write(chunk({}, reply.native ? "tool_calls" : "stop"));
    res.write(`data: ${JSON.stringify({ id: "chatcmpl-1", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = (upstream.address() as { port: number }).port;
  shim = await startToolCallShim(`http://127.0.0.1:${port}`);
});

afterAll(async () => {
  await shim.close();
  upstream.closeAllConnections();
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
});

const toolDef = (name: string) => ({ type: "function", function: { name, parameters: { type: "object", properties: {} } } });

async function streamThroughShim(withTools = true) {
  const res = await fetch(`${shim.url}/v1/chat/completions`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "qwen2.5-coder:7b-16k", stream: true, messages: [{ role: "user", content: "go" }], ...(withTools ? { tools: [toolDef("write_file"), toolDef("read_file")] } : {}) }),
  });
  const text = await res.text();
  const events = text.split("\n\n").map((block) => block.replace(/^data: /, "").trim()).filter(Boolean);
  expect(events.at(-1)).toBe("[DONE]");
  const parsed = events.slice(0, -1).map((event) => JSON.parse(event));
  const content = parsed.map((e) => e.choices?.[0]?.delta?.content ?? "").join("");
  const toolCalls = parsed.flatMap((e) => e.choices?.[0]?.delta?.tool_calls ?? []);
  const finish = parsed.map((e) => e.choices?.[0]?.finish_reason).filter(Boolean);
  const usage = parsed.find((e) => e.usage)?.usage;
  return { content, toolCalls, finish, usage };
}

describe("tool-call shim relay", () => {
  it("turns a streamed text tool call into a structured one and keeps usage", async () => {
    reply = { text: '{"name": "write_file", "arguments": {"path": "hello.py", "content": "print(\'hi\')"}}' };
    const out = await streamThroughShim();
    expect(out.content).toBe("");
    expect(out.toolCalls).toHaveLength(1);
    expect(out.toolCalls[0].function).toEqual({ name: "write_file", arguments: JSON.stringify({ path: "hello.py", content: "print('hi')" }) });
    expect(out.toolCalls[0].id).toMatch(/^call_/);
    expect(out.finish).toEqual(["tool_calls"]);
    expect(out.usage).toEqual({ prompt_tokens: 10, completion_tokens: 5 });
    expect(lastBody.tools).toHaveLength(2);
  });

  it("streams prose through unchanged", async () => {
    reply = { text: "The bug is in the retry loop: it never backs off." };
    const out = await streamThroughShim();
    expect(out.content).toBe(reply.text);
    expect(out.toolCalls).toEqual([]);
    expect(out.finish).toEqual(["stop"]);
  });

  it("replays JSON that is not a call to an offered tool", async () => {
    reply = { text: '{"answer": 42}' };
    const out = await streamThroughShim();
    expect(out.content).toBe(reply.text);
    expect(out.toolCalls).toEqual([]);
  });

  it("passes native tool calls through", async () => {
    reply = { native: true, text: "" };
    const out = await streamThroughShim();
    expect(out.toolCalls).toEqual([{ index: 0, id: "n1", type: "function", function: { name: "read_file", arguments: '{"path":"x"}' } }]);
    expect(out.finish).toEqual(["tool_calls"]);
  });

  it("does nothing when the request offers no tools", async () => {
    reply = { text: '{"name": "write_file", "arguments": {}}' };
    const out = await streamThroughShim(false);
    expect(out.content).toBe(reply.text);
    expect(out.toolCalls).toEqual([]);
  });

  it("relays requests that carry hop-by-hop headers (PowerShell sends Expect: 100-continue)", async () => {
    reply = { text: '{"name":"read_file","arguments":{"path":"a"}}' };
    const payload = JSON.stringify({ model: "m", messages: [], tools: [toolDef("read_file")] });
    const { request } = await import("node:http");
    const body = await new Promise<string>((resolve, reject) => {
      const req = request(`${shim.url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", expect: "100-continue", "content-length": Buffer.byteLength(payload) } }, (res) => {
        let out = "";
        res.on("data", (d) => { out += d; });
        res.on("end", () => resolve(out));
      });
      req.on("error", reject);
      req.on("continue", () => req.end(payload));
    });
    expect(JSON.parse(body).choices[0].finish_reason).toBe("tool_calls");
  });

  it("resolves unprefixed coordinate_bots and wraps it in OpenCode execute when code-mode is active", () => {
    const offered = new Set(["agents_coordinate_bots", "agents_burst"]);
    const raw = '{"name":"coordinate_bots","arguments":{"agent":"ZEN","prompt":"Reply with pong","model":"OPENAI"}}';
    expect(parseTextToolCalls(raw, offered)).toEqual([
      { name: "agents_coordinate_bots", arguments: '{"bot_ids":["ZEN"],"message":"Reply with pong"}' },
    ]);

    const codeMode = new Set(["execute", "search"]);
    const fenced = "```json\n" + raw + "\n```";
    expect(parseTextToolCalls(fenced, codeMode)).toEqual([
      { name: "execute", arguments: JSON.stringify({ code: 'return await tools.agents.coordinate_bots({"bot_ids":["ZEN"],"message":"Reply with pong"});' }) },
    ]);
  });

  it("rewrites non-streaming completions and relays other routes", async () => {
    reply = { text: '{"name":"read_file","arguments":{"path":"a"}}' };
    const res = await fetch(`${shim.url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "m", messages: [], tools: [toolDef("read_file")] }) });
    const body = await res.json() as any;
    expect(body.choices[0].finish_reason).toBe("tool_calls");
    expect(body.choices[0].message.tool_calls[0].function).toEqual({ name: "read_file", arguments: '{"path":"a"}' });
    const models = await (await fetch(`${shim.url}/v1/models`)).json() as any;
    expect(models.data[0].id).toBe("qwen2.5-coder:7b-16k");
  });
});
