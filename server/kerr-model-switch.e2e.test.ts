// Kerr coding mode: a mid-session model switch inside OpenCode keeps the work. Turn 1 on model A writes a file through
// OpenCode's write tool; turn 2 on model B must receive that edit in its conversation; turn 3 switches back to A.
// Opt-in like the other OpenCode e2e tests: the supplied binary runs against synthetic config and an owned loopback API.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { waitForExit } from "./testing/cleanup.ts";

// Per-turn checkpoints need git. Give the server git and nothing else from the host PATH.
function gitOnly(dataDir: string): string {
  const name = process.platform === "win32" ? "git.exe" : "git";
  const found = (process.env.PATH ?? "").split(delimiter).map((dir) => join(dir, name)).find((file) => existsSync(file));
  if (!found) throw new Error("git is required for the checkpoint half of this test");
  const dir = join(dataDir, "git-only");
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, name))) symlinkSync(found, join(dir, name));
  return dir;
}

const cli = process.env.OMB_OPENCODE_E2E_CLI;
const test = cli ? it : it.skip;
const EDIT_MARKER = "KERR-EDIT-42";

type Receipt = { at: number; model: string; marker?: string; sawEdit: boolean; sawToolResult: boolean };

function sse(events: object[]): string {
  return events.map((event) => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

function textResponse(model: string, text: string): string {
  const item = { id: `msg_${Date.now()}`, type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
  const response = { id: `resp_${Date.now()}`, object: "response", created_at: 1, status: "completed", model, output: [item], usage: { input_tokens: 10, output_tokens: 3 } };
  return sse([
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
    { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: text },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ]);
}

function writeCall(model: string, path: string, content: string): string {
  const args = JSON.stringify({ path, content });
  const item = { id: `fc_${Date.now()}`, type: "function_call", status: "completed", call_id: `call_${Date.now()}`, name: "write", arguments: args };
  const response = { id: `resp_${Date.now()}`, object: "response", created_at: 1, status: "completed", model, output: [item], usage: { input_tokens: 10, output_tokens: 8 } };
  return sse([
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", arguments: "" } },
    { type: "response.function_call_arguments.delta", item_id: item.id, output_index: 0, delta: args },
    { type: "response.function_call_arguments.done", item_id: item.id, output_index: 0, arguments: args },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ]);
}

const fixtureModel = (id: string, name: string) => ({
  id, name, reasoning: false, attachment: false, tool_call: true, temperature: false,
  release_date: "2026-11-01", last_updated: "2026-11-01", modalities: { input: ["text"], output: ["text"] },
  limit: { context: 100_000, output: 4_000 }, cost: { input: 0, output: 0 }, provider: { npm: "@ai-sdk/openai" },
});

test("a mid-session model switch inside OpenCode keeps the previous turn's edit, and switching back keeps both", async () => {
  expect(isAbsolute(cli!)).toBe(true);
  const receipts: Receipt[] = [];
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const input = JSON.stringify(body.input ?? []);
    const marker = [...input.matchAll(/CODING_\d/g)].at(-1)?.[0];
    const sawToolResult = input.includes("function_call_output");
    const receipt = { at: performance.now(), model: body.model, marker, sawEdit: input.includes(EDIT_MARKER), sawToolResult };
    receipts.push(receipt);
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (!marker) return res.end(textResponse(body.model, "Session title"));
    if (marker === "CODING_1" && !sawToolResult) return res.end(writeCall(body.model, "notes/plan.md", `${EDIT_MARKER}\n`));
    if (marker === "CODING_1") return res.end(textResponse(body.model, "edit-done"));
    res.end(textResponse(body.model, receipt.sawEdit ? `context-ok:${body.model}` : `context-lost:${body.model}`));
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  if (!address || typeof address === "string") throw new Error("fixture provider address missing");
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
    OMB_PORT: new URL(url).port, OMB_WEBHOOK_PORT: String(Number(new URL(url).port) + 1), PATH: [dirname(process.execPath), gitOnly(dataDir)].join(delimiter), FAKE_CLAUDE_MODE: "happy",
  };
  try {
    const nativeDir = join(dataDir, "opencode-fixture");
    mkdirSync(nativeDir);
    const baseURL = `http://127.0.0.1:${address.port}/v1`;
    const modelsPath = join(nativeDir, "models.json");
    writeFileSync(modelsPath, JSON.stringify({ fixture: { id: "fixture", name: "Fixture", env: [], npm: "@ai-sdk/openai", api: baseURL, models: { "model-a": fixtureModel("model-a", "Model A"), "model-b": fixtureModel("model-b", "Model B") } } }));
    const configPath = join(nativeDir, "config.json");
    writeFileSync(configPath, JSON.stringify({ model: "fixture/model-a", small_model: "fixture/model-a", enabled_providers: ["fixture"], provider: { fixture: { npm: "@ai-sdk/openai", options: { apiKey: "synthetic", baseURL } } }, autoupdate: false, share: "disabled" }));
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

    const { bot } = await control(["new-bot", "--name", "Coding fixture"]);
    // A real project folder, not the bot's private workspace: only project folders get per-turn checkpoints.
    const project = join(dataDir, "project");
    mkdirSync(project);
    writeFileSync(join(project, "README.md"), "fixture project\n");
    const { task: created } = await api("POST", `/api/bots/${bot.id}/tasks`, { title: "Coding fixture", cwd: project, select: true }, 201);
    const task = created.threadId;
    const pick = (model: string) => api("PATCH", `/api/bots/${bot.id}/tasks/${task}`, { modelSelection: { instanceId: "opencodeGo", model } });
    const turn = async (marker: string, text: string) => {
      const sent = performance.now();
      expect((await control(["send", "--bot", bot.id, "--task", task, "--text", `${marker} ${text}`])).success).toBe(true);
      expect((await control(["wait", "--bot", bot.id, "--task", task, "--timeout", "60"])).status).toBe("settled");
      const transcript = await control(["messages", "--bot", bot.id, "--task", task, "--limit", "30"]);
      const reply = transcript.messages.filter((m: any) => m.role === "bot" && m.kind === "text").at(-1)?.text;
      const first = receipts.find((r) => r.marker === marker && r.at >= sent);
      return { reply, firstRequestMs: first ? Math.round(first.at - sent) : null, model: first?.model };
    };

    await expect.poll(async () => (await api("GET", "/api/instances")).instances.find((i: any) => i.instanceId === "opencodeGo")?.models?.options?.map((o: any) => o.id) ?? [], { timeout: 30_000 })
      .toEqual(expect.arrayContaining(["fixture/model-a", "fixture/model-b"]));
    await pick("fixture/model-a");
    const one = await turn("CODING_1", "Create notes/plan.md with the marker.");
    expect(one.reply).toBe("edit-done");
    const cwd = (await api("GET", "/api/bots")).bots.find((b: any) => b.id === bot.id).tasks.find((t: any) => t.threadId === task).cwd;
    evidence.cwd = cwd;
    expect(readFileSync(join(project, "notes", "plan.md"), "utf8")).toBe(`${EDIT_MARKER}\n`);
    const query = new URLSearchParams({ bot: bot.id, thread: task, cwd: project });
    const review = await api("GET", `/api/kerr/changes?${query}`);
    expect(review.checkpoints.length).toBeGreaterThan(0);
    const planned = review.files.find((f: any) => f.path === "notes/plan.md");
    expect(planned?.status).toBe("added");
    evidence.reviewAfterTurnOne = review.files.map((f: any) => ({ path: f.path, status: f.status, hunks: f.hunks.length }));

    await pick("fixture/model-b");
    const two = await turn("CODING_2", "Which file did the previous turn write, and what does it contain?");
    expect(two.model).toBe("model-b");
    expect(two.reply).toBe("context-ok:model-b");

    await pick("fixture/model-a");
    const three = await turn("CODING_3", "Switched back: confirm you still see the earlier edit.");
    expect(three.model).toBe("model-a");
    expect(three.reply).toBe("context-ok:model-a");

    evidence.turns = { one, two, three };
    const latest = await api("GET", `/api/kerr/changes?${query}&from=${review.from}`);
    const hunk = latest.files.find((f: any) => f.path === "notes/plan.md").hunks[0].id;
    expect((await api("POST", "/api/kerr/changes/reject", { bot: bot.id, cwd: project, from: review.from, hunk })).ok).toBe(true);
    expect(existsSync(join(project, "notes", "plan.md"))).toBe(false);
    evidence.rejectRemovedFile = true;
    evidence.receipts = receipts.map(({ model, marker, sawEdit, sawToolResult }) => ({ model, marker, sawEdit, sawToolResult }));
    const serverLog = readFileSync(logPath, "utf8");
    evidence.acpSessionsCreated = (serverLog.match(/session\/new/g) ?? []).length;
    evidence.setConfigOptionCalls = (serverLog.match(/set_config_option/g) ?? []).length;
  } finally {
    const evidencePath = `${logPath}.kerr-model-switch.json`;
    writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
    await waitForExit(restarted, { signal: "SIGTERM" });
    await fixture.close();
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    console.info(JSON.stringify({ evidencePath, evidence }));
  }
}, 240_000);
