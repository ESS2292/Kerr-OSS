// Kerr local relay, whole chain: Kerr server → OpenCode (real binary) → Kerr's relay → a fake Ollama on its real
// address (127.0.0.1:11434) that answers the way qwen2.5-coder does, with the tool call written as JSON text.
// The turn must write the file and the change must show up in Kerr's change review.
// Opt-in like the other OpenCode e2e tests (OMB_OPENCODE_E2E_CLI); also needs port 11434 free.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { waitForExit } from "./testing/cleanup.ts";

const cli = process.env.OMB_OPENCODE_E2E_CLI;
const test = cli ? it : it.skip;
const MARKER = "KERR-LOCAL-9";
const MODEL = "qwen-text:latest";

function gitOnly(dataDir: string): string {
  const name = process.platform === "win32" ? "git.exe" : "git";
  const found = (process.env.PATH ?? "").split(delimiter).map((dir) => join(dir, name)).find((file) => existsSync(file));
  if (!found) throw new Error("git is required for change review");
  const dir = join(dataDir, "git-only");
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, name))) symlinkSync(found, join(dir, name));
  return dir;
}

function chunk(delta: object, finish: string | null = null): string {
  return `data: ${JSON.stringify({ id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: MODEL, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

test("a local Ollama model that writes tool calls as text edits files through Kerr, and the edit reaches change review", async () => {
  expect(isAbsolute(cli!)).toBe(true);
  const chats: { model: string; tools: string[]; sawToolResult: boolean }[] = [];
  const json = (res: any, body: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  const ollama = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const path = req.url?.split("?")[0];
    if (path === "/api/tags") return json(res, { models: [{ name: MODEL, model: MODEL, size: 4_700_000_000 }] });
    if (path === "/api/ps") return json(res, { models: [] });
    if (path === "/api/version") return json(res, { version: "0.40.17" });
    if (path === "/api/show") return json(res, { parameters: "num_ctx 16384", model_info: { "qwen2.context_length": 32768 }, capabilities: ["completion", "tools"] });
    if (path === "/v1/models") return json(res, { object: "list", data: [{ id: MODEL, object: "model" }] });
    if (path !== "/v1/chat/completions") { res.writeHead(404).end(); return; }
    const body = JSON.parse(raw);
    const tools: any[] = body.tools ?? [];
    const sawToolResult = (body.messages ?? []).some((m: any) => m.role === "tool");
    chats.push({ model: body.model, tools: tools.map((t) => t.function?.name), sawToolResult });
    const write = tools.find((t) => t.function?.name === "write");
    const asksForEdit = JSON.stringify(body.messages ?? []).includes(MARKER);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(chunk({ role: "assistant", content: "" }));
    let text = "ok";
    if (asksForEdit && write && !sawToolResult) {
      const props = Object.keys(write.function.parameters?.properties ?? {});
      const pathKey = props.find((p) => /path/i.test(p)) ?? "filePath";
      const contentKey = props.find((p) => /content/i.test(p)) ?? "content";
      text = JSON.stringify({ name: "write", arguments: { [pathKey]: "notes/local.md", [contentKey]: `${MARKER}\n` } });
    } else if (asksForEdit) {
      text = "local-edit-done";
    }
    for (let i = 0; i < text.length; i += 11) res.write(chunk({ content: text.slice(i, i + 11) }));
    res.write(chunk({}, "stop"));
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve, reject) => { ollama.once("error", reject); ollama.listen(11434, "127.0.0.1", resolve); });

  const fixture = await launchVerificationServer();
  const { dataDir, url, logPath } = fixture.info;
  const evidence: Record<string, unknown> = { cli };
  let restarted: ChildProcess | undefined;
  const api = async (method: string, path: string, body?: unknown, status = 200) => {
    const response = await fetch(`${url}${path}`, { method, headers: { "content-type": "application/json", origin: url }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000) });
    const result = await response.json() as any;
    expect(response.status, JSON.stringify(result)).toBe(status);
    return result;
  };
  const control = (args: string[]) => runControlOmb([...args, "--url", url]) as Promise<any>;
  const env: NodeJS.ProcessEnv = {
    HOME: dataDir, USERPROFILE: dataDir, OMB_DATA_DIR: dataDir, XDG_CONFIG_HOME: join(dataDir, ".config"), XDG_CACHE_HOME: join(dataDir, ".cache"),
    XDG_DATA_HOME: join(dataDir, ".local", "share"), TEMP: join(dataDir, "tmp"), TMP: join(dataDir, "tmp"), TMPDIR: join(dataDir, "tmp"),
    OMB_PORT: new URL(url).port, OMB_WEBHOOK_PORT: String(Number(new URL(url).port) + 1), PATH: [dirname(process.execPath), gitOnly(dataDir)].join(delimiter),
    FAKE_CLAUDE_MODE: "happy", KERR_LOCAL_RELAY: "1",
  };
  try {
    const nativeDir = join(dataDir, "opencode-fixture");
    mkdirSync(nativeDir);
    const configPath = join(nativeDir, "config.json");
    // No fixed provider list: the only provider is the one Kerr writes (kerr_ollama) into the isolated config folder.
    writeFileSync(configPath, JSON.stringify({ autoupdate: false, share: "disabled", permission: { edit: "allow", bash: "allow" } }));
    const modelsPath = join(nativeDir, "models.json");
    writeFileSync(modelsPath, "{}");
    const wrapper = join(nativeDir, "opencode.mjs");
    writeFileSync(wrapper, [
      "#!/usr/bin/env node",
      'import { spawn } from "node:child_process";',
      `const env = { ...process.env, OPENCODE_CONFIG: ${JSON.stringify(configPath)}, OPENCODE_MODELS_PATH: ${JSON.stringify(modelsPath)}, OPENCODE_DISABLE_MODELS_FETCH: "true", OPENCODE_DISABLE_AUTOUPDATE: "true", OPENCODE_DISABLE_PROJECT_CONFIG: "true", OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER: "true" };`,
      `const child = spawn(${JSON.stringify(cli)}, process.argv.slice(2), { env, stdio: "inherit" });`,
      'for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));',
      'child.on("exit", code => process.exit(code ?? 1));',
    ].join("\n"), { mode: 0o700 });
    await waitForExit(fixture.child, { signal: "SIGTERM" });
    const ombConfigPath = join(dataDir, "config.json");
    const ombConfig = JSON.parse(readFileSync(ombConfigPath, "utf8"));
    ombConfig.instances.opencodeGo = { driver: "opencodeGo", displayName: "OpenCode fixture", config: { cli: wrapper } };
    writeFileSync(ombConfigPath, JSON.stringify(ombConfig));
    const log = openSync(logPath, "a", 0o600);
    restarted = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("./index.ts", import.meta.url))], { cwd: fileURLToPath(new URL("..", import.meta.url)), env, stdio: ["ignore", log, log] });
    closeSync(log);
    await expect.poll(async () => { try { return (await fetch(`${url}/api/bots`)).ok; } catch { return false; } }, { timeout: 20_000 }).toBe(true);

    const { bot } = await control(["new-bot", "--name", "Local coder"]);
    const project = join(dataDir, "project");
    mkdirSync(project);
    writeFileSync(join(project, "README.md"), "fixture project\n");
    const { task: created } = await api("POST", `/api/bots/${bot.id}/tasks`, { title: "Local coding", cwd: project, select: true }, 201);
    const task = created.threadId;

    let modelIds: string[] = [];
    await expect.poll(async () => {
      modelIds = (await api("GET", "/api/instances")).instances.find((i: any) => i.instanceId === "opencodeGo")?.models?.options?.map((o: any) => o.id) ?? [];
      return modelIds.some((id) => id.includes("qwen-text"));
    }, { timeout: 45_000 }).toBe(true);
    const local = modelIds.find((id) => id.includes("qwen-text"))!;
    const inst = (await api("GET", "/api/instances")).instances.find((i: any) => i.instanceId === "opencodeGo");
    evidence.instanceBefore = { snapshot: inst?.snapshot, status: inst?.status, ready: inst?.ready, keys: Object.keys(inst ?? {}) };
    evidence.localModelId = local;
    const patched = await api("PATCH", `/api/bots/${bot.id}/tasks/${task}`, { modelSelection: { instanceId: "opencodeGo", model: local } });
    evidence.patchedSelection = patched.task?.modelSelection ?? patched.task;

    expect((await control(["send", "--bot", bot.id, "--task", task, "--text", `Create notes/local.md containing ${MARKER}.`])).success).toBe(true);
    expect((await control(["wait", "--bot", bot.id, "--task", task, "--timeout", "90"])).status).toBe("settled");
    const transcript = await control(["messages", "--bot", bot.id, "--task", task, "--limit", "30"]);
    evidence.reply = transcript.messages.filter((m: any) => m.role === "bot" && m.kind === "text").at(-1)?.text;
    evidence.transcript = transcript.messages.map((m: any) => `${m.role}/${m.kind}: ${String(m.text ?? m.title ?? "").slice(0, 160)}`);
    evidence.taskAfter = (await api("GET", "/api/bots")).bots.find((b: any) => b.id === bot.id).tasks.find((t: any) => t.threadId === task)?.modelSelection;
    evidence.chats = chats;
    const opencodeConfig = JSON.parse(readFileSync(join(dataDir, ".config", "opencode", "opencode.json"), "utf8"));
    evidence.kerrProvider = opencodeConfig.provider?.kerr_ollama?.options?.baseURL;

    expect(chats.length).toBeGreaterThan(0);
    expect(evidence.kerrProvider).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    expect(evidence.kerrProvider).not.toBe("http://127.0.0.1:11434/v1");
    expect(readFileSync(join(project, "notes", "local.md"), "utf8")).toBe(`${MARKER}\n`);
    expect(chats.some((c) => c.sawToolResult)).toBe(true);

    const review = await api("GET", `/api/kerr/changes?${new URLSearchParams({ bot: bot.id, thread: task, cwd: project })}`);
    evidence.review = review.files.map((f: any) => ({ path: f.path, status: f.status, hunks: f.hunks.length }));
    expect(review.files.find((f: any) => f.path === "notes/local.md")?.status).toBe("added");
  } finally {
    writeFileSync(`${logPath}.kerr-local-relay.json`, JSON.stringify(evidence, null, 2));
    console.info(JSON.stringify({ evidence }));
    await waitForExit(restarted, { signal: "SIGTERM" });
    await fixture.close();
    ollama.closeAllConnections();
    await new Promise<void>((resolve) => ollama.close(() => resolve()));
  }
}, 300_000);
