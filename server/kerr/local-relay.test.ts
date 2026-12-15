import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { ensureOpenCodeInjectModel } from "../drivers/acp/opencode-go.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { localRelayBaseUrl, setLocalRelayEnabled, stopLocalRelays, warmLocalRelays } from "./local-relay.ts";
import { localHost } from "../drivers/local-inject.ts";

const homes: string[] = [];
const home = () => { const dir = mkdtempSync(join(tmpdir(), "kerr-relay-")); homes.push(dir); return dir; };
const config = (dir: string) => JSON.parse(readFileSync(join(dir, ".config", "opencode", "opencode.json"), "utf8"));

afterEach(async () => {
  await stopLocalRelays();
  setLocalRelayEnabled(false);
});
afterAll(async () => { for (const dir of homes) await removeTempDir(dir); });

describe("Kerr local relay in front of Ollama", () => {
  const seed = (dir: string, baseURL: string) => {
    mkdirSync(join(dir, ".config", "opencode"), { recursive: true });
    writeFileSync(join(dir, ".config", "opencode", "opencode.json"), JSON.stringify({ provider: { kerr_ollama: { options: { baseURL }, models: {} } } }));
  };
  const freePort = () => new Promise<number>((resolve) => { const s = createServer().listen(0, "127.0.0.1", () => { const port = (s.address() as { port: number }).port; s.close(() => resolve(port)); }); });

  it("comes back on the port OpenCode's config names, so a restart leaves no dead address", async () => {
    setLocalRelayEnabled(true);
    const dir = home(), port = await freePort();
    seed(dir, `http://127.0.0.1:${port}/v1`);
    await warmLocalRelays({ HOME: dir });
    expect(localRelayBaseUrl(localHost("ollama")!)).toBe(`http://127.0.0.1:${port}/v1`);
  });

  it("moves OpenCode's config to the new port when the named one is taken", async () => {
    setLocalRelayEnabled(true);
    const taken = createServer();
    const port = await new Promise<number>((resolve) => taken.listen(0, "127.0.0.1", () => resolve((taken.address() as { port: number }).port)));
    const dir = home();
    seed(dir, `http://127.0.0.1:${port}/v1`);
    await warmLocalRelays({ HOME: dir });
    const relay = localRelayBaseUrl(localHost("ollama")!);
    expect(relay).not.toBe(`http://127.0.0.1:${port}/v1`);
    expect(config(dir).provider.kerr_ollama.options.baseURL).toBe(relay);
    await new Promise((resolve) => taken.close(resolve));
  });

  it("is off in tests unless turned on, and then OpenCode gets Ollama directly", () => {
    const dir = home();
    expect(localRelayBaseUrl(localHost("ollama")!)).toBeNull();
    expect(ensureOpenCodeInjectModel("ollama::qwen2.5-coder:7b", { HOME: dir })).toBe("ollama/qwen2.5-coder:7b");
    expect(config(dir).provider.ollama.options.baseURL).toBe("http://127.0.0.1:11434/v1");
  });

  it("when on, gives OpenCode its own kerr_ollama provider through the relay and leaves the person's ollama entry alone", async () => {
    setLocalRelayEnabled(true);
    await warmLocalRelays();
    const relay = localRelayBaseUrl(localHost("ollama")!);
    expect(relay).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    const dir = home();
    expect(ensureOpenCodeInjectModel("ollama::qwen2.5-coder:7b", { HOME: dir })).toBe("kerr_ollama/qwen2.5-coder:7b");
    const providers = config(dir).provider;
    expect(providers.kerr_ollama.options.baseURL).toBe(relay);
    expect(providers.kerr_ollama.name).toBe("Ollama (Kerr)");
    expect(providers.kerr_ollama.models["qwen2.5-coder:7b"]).toBeTruthy();
    expect(providers.ollama).toBeUndefined();
  });

  it("only relays Ollama; other local runtimes keep their direct address", async () => {
    setLocalRelayEnabled(true);
    await warmLocalRelays();
    const dir = home();
    expect(ensureOpenCodeInjectModel("lmstudio::qwen/qwen3-8b", { HOME: dir })).toBe("lmstudio/qwen/qwen3-8b");
    expect(config(dir).provider.lmstudio.options.baseURL).toBe("http://127.0.0.1:1234/v1");
  });
});
