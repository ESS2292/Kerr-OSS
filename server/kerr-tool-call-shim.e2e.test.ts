// Kerr tool-call shim, end to end with the real OpenCode binary: a fake OpenAI-compatible runtime answers the way
// qwen2.5-coder does on Ollama (the call written as JSON text), and OpenCode must still write the file because the
// shim turned the text into a structured tool call. Without the shim, the same fixture leaves no file.
// Opt-in like the other OpenCode e2e tests (OMB_OPENCODE_E2E_CLI).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { startToolCallShim } from "./kerr/tool-call-shim.ts";
import { removeTempDir } from "./testing/cleanup.ts";

const cli = process.env.OMB_OPENCODE_E2E_CLI;
const test = cli ? it : it.skip;
const MARKER = "KERR-SHIM-7";

function chunk(delta: object, finish: string | null = null): string {
  return `data: ${JSON.stringify({ id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: "qwen-text", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

async function runOpenCode(home: string, project: string, configPath: string): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cli!, ["run", "--standalone", "--auto", "--model", "fixture/qwen-text", `Create notes.txt containing ${MARKER}.`], {
      cwd: project,
      env: {
        PATH: process.env.PATH, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"),
        XDG_CACHE_HOME: join(home, ".cache"), XDG_STATE_HOME: join(home, ".local", "state"), OPENCODE_CONFIG: configPath,
        OPENCODE_DISABLE_MODELS_FETCH: "true", OPENCODE_DISABLE_AUTOUPDATE: "true", OPENCODE_DISABLE_PROJECT_CONFIG: "true",
        OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER: "true", ...(process.env.HTTPS_PROXY ? { HTTPS_PROXY: process.env.HTTPS_PROXY, NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS ?? "" } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    const timer = setTimeout(() => child.kill("SIGTERM"), 120_000);
    child.on("exit", (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

test("OpenCode runs a tool call that the model wrote as text, once it goes through the shim", async () => {
  const seen: { tools: string[]; sawToolResult: boolean }[] = [];
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    if (!req.url?.endsWith("/chat/completions")) { res.writeHead(404).end(); return; }
    const body = JSON.parse(raw);
    const tools: any[] = body.tools ?? [];
    const sawToolResult = (body.messages ?? []).some((m: any) => m.role === "tool");
    seen.push({ tools: tools.map((t) => t.function?.name), sawToolResult });
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(chunk({ role: "assistant", content: "" }));
    const write = tools.find((t) => t.function?.name === "write");
    if (!sawToolResult && write) {
      // Use the write tool's own parameter names, so the test follows OpenCode's schema instead of guessing it.
      const props = Object.keys(write.function.parameters?.properties ?? {});
      const pathKey = props.find((p) => /path/i.test(p)) ?? "filePath";
      const contentKey = props.find((p) => /content/i.test(p)) ?? "content";
      const text = JSON.stringify({ name: "write", arguments: { [pathKey]: join(process.cwd(), "__placeholder__"), [contentKey]: `${MARKER}\n` } })
        .replace(JSON.stringify(join(process.cwd(), "__placeholder__")), JSON.stringify("notes.txt"));
      for (let i = 0; i < text.length; i += 9) res.write(chunk({ content: text.slice(i, i + 9) }));
    } else {
      res.write(chunk({ content: "done" }));
    }
    res.write(chunk({}, "stop"));
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;
  const shim = await startToolCallShim(upstreamUrl);
  const root = mkdtempSync(join(tmpdir(), "kerr-shim-e2e-"));
  try {
    const config = (baseURL: string) => JSON.stringify({
      model: "fixture/qwen-text", small_model: "fixture/qwen-text", enabled_providers: ["fixture"], autoupdate: false, share: "disabled",
      permission: { edit: "allow", bash: "allow" },
      provider: { fixture: { npm: "@ai-sdk/openai-compatible", name: "Fixture", options: { baseURL, apiKey: "synthetic" }, models: { "qwen-text": { name: "qwen-text", tool_call: true, limit: { context: 16384, output: 4096 } } } } },
    });
    const results: Record<string, { fileWritten: boolean; code: number | null; requests: number }> = {};
    for (const [label, baseURL] of [["without-shim", `${upstreamUrl}/v1`], ["with-shim", `${shim.url}/v1`]] as const) {
      const home = join(root, label, "home");
      const project = join(root, label, "project");
      mkdirSync(home, { recursive: true });
      mkdirSync(project, { recursive: true });
      const configPath = join(root, label, "opencode.json");
      writeFileSync(configPath, config(baseURL));
      const before = seen.length;
      const run = await runOpenCode(home, project, configPath);
      const file = join(project, "notes.txt");
      results[label] = { fileWritten: existsSync(file) && readFileSync(file, "utf8").includes(MARKER), code: run.code, requests: seen.length - before };
      if (label === "with-shim" && !results[label].fileWritten) console.error(run.out.slice(-3000));
    }
    console.info(JSON.stringify({ results, toolsOffered: seen[0]?.tools }));
    expect(seen[0]?.tools).toContain("write");
    expect(results["without-shim"]!.fileWritten).toBe(false);
    expect(results["with-shim"]!.fileWritten).toBe(true);
    expect(results["with-shim"]!.requests).toBeGreaterThanOrEqual(2);
  } finally {
    await shim.close();
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    await removeTempDir(root);
  }
}, 300_000);
