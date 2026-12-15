import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAICompatDriver } from "./drivers/openai-compat.ts";
import { checkOathbreakerKey, syncOpenCodeOathbreaker } from "./oathbreaker.ts";

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function home() {
  const dir = mkdtempSync(join(tmpdir(), "kerr-oathbreaker-"));
  dirs.push(dir);
  const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, ".config") };
  return { env, file: join(dir, ".config", "opencode", "opencode.json") };
}

const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, any>;

describe("syncOpenCodeOathbreaker", () => {
  it("adds Oathbreaker as an OpenAI-compatible provider with every model, keeping the rest of the file", () => {
    const { env, file } = home();
    mkdirSync(join(env.XDG_CONFIG_HOME, "opencode"), { recursive: true });
    writeFileSync(file, JSON.stringify({ theme: "kerr", provider: { other: { name: "Other" } } }));
    syncOpenCodeOathbreaker("ob_sk_one", env);
    const config = read(file);
    expect(config.theme).toBe("kerr");
    expect(config.provider.other).toEqual({ name: "Other" });
    expect(config.provider.oathbreaker).toMatchObject({
      name: "Oathbreaker",
      npm: "@ai-sdk/openai-compatible",
      options: { baseURL: "https://oathbreaker.ai/v1", apiKey: "ob_sk_one" },
    });
    expect(Object.keys(config.provider.oathbreaker.models)).toContain("oathbreaker-glm-5.3");
    expect(config.provider.oathbreaker.models["oathbreaker-glm-5.3"]).toMatchObject({ tool_call: true, limit: { context: 131072, output: 32768 } });
    expect(config.provider.oathbreaker.models["oathbreaker-deepseek-v4.1-flash"].limit.context).toBe(65536);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("replaces the key, then removes only Oathbreaker", () => {
    const { env, file } = home();
    syncOpenCodeOathbreaker("ob_sk_one", env);
    syncOpenCodeOathbreaker("ob_sk_two", env);
    expect(read(file).provider.oathbreaker.options.apiKey).toBe("ob_sk_two");
    syncOpenCodeOathbreaker(null, env);
    expect(read(file).provider).toEqual({});
  });

  it("creates no file just to remove Oathbreaker, and leaves a file it cannot parse alone", () => {
    const { env, file } = home();
    syncOpenCodeOathbreaker(null, env);
    expect(() => statSync(file)).toThrow();
    mkdirSync(join(env.XDG_CONFIG_HOME, "opencode"), { recursive: true });
    writeFileSync(file, "{ not json");
    syncOpenCodeOathbreaker("ob_sk_one", env);
    expect(readFileSync(file, "utf8")).toBe("{ not json");
  });
});

describe("checkOathbreakerKey", () => {
  it("asks /account/balance with the key as a Bearer token", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await checkOathbreakerKey("ob_sk_one")).toBe("ok");
    expect(fetchMock).toHaveBeenCalledWith("https://oathbreaker.ai/v1/account/balance",
      expect.objectContaining({ headers: { authorization: "Bearer ob_sk_one" } }));
  });

  it("tells a refused key from an unreachable server", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 401 })));
    expect(await checkOathbreakerKey("bad")).toBe("refused");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
    expect(await checkOathbreakerKey("ob_sk_one")).toBe("unreachable");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    expect(await checkOathbreakerKey("ob_sk_one")).toBe("unreachable");
  });
});

describe("an Oathbreaker engine", () => {
  it("offers Oathbreaker's own models, flagship first, before it has read the live list", async () => {
    const instance = await OpenAICompatDriver.create({ instanceId: "openai-compat-ob", displayName: "Oathbreaker", enabled: true,
      config: OpenAICompatDriver.decodeConfig({ url: "https://oathbreaker.ai/v1", key: "ob_sk_one" }), environment: {} });
    try {
      expect(instance.models.default).toBe("oathbreaker-glm-5.3");
      expect(instance.models.options.map((option) => option.id)).toContain("oathbreaker-kimi-k3.1-pro");
    } finally { await instance.dispose(); }
  });
});
