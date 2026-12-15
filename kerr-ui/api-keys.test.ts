import { afterEach, describe, expect, it, vi } from "vitest";
import { API_PROVIDERS, checkApiConnection, saveApiConnection } from "./api-keys";

const secret = "fixture-not-a-real-api-key";
const provider = API_PROVIDERS.find(p => p.id === "google")!;
afterEach(() => vi.unstubAllGlobals());

describe("saved API connection", () => {
  it("rechecks a saved connection without repeating the create when discovery fails", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ instanceId: "saved" }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockRejectedValueOnce(new Error("discovery timeout"))
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ instances: [{ instanceId: "saved", access: "api", models: { options: [{ id: "m" }] } }] }));
    vi.stubGlobal("fetch", fetcher);
    const connection = await saveApiConnection(provider, secret);
    expect(await checkApiConnection(connection)).toMatchObject({ verification: "confirmed", models: null });
    expect(await checkApiConnection(connection)).toMatchObject({ verification: "confirmed", models: 1, access: "api" });
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
      "/api/instances/openai-compat?details=0", "/api/instances/saved/key-status", "/api/instances/saved/refresh-models",
      "/api/instances/saved/key-status", "/api/instances/saved/refresh-models",
    ]);
    expect(JSON.stringify(fetcher.mock.calls.slice(1))).not.toContain(secret);
  });

  it("shows rejected and unknown separately and updates a saved endpoint by its identity", async () => {
    const connection = { instanceId: "saved", provider: provider.id, added: true };
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: false, reason: "rejected" }))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ ok: false, reason: "unreachable" }))
      .mockResolvedValueOnce(Response.json({ instances: [{ instanceId: "saved", models: { options: [] } }] }));
    vi.stubGlobal("fetch", fetcher);
    expect(await checkApiConnection(connection)).toMatchObject({ verification: "rejected", models: null });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await saveApiConnection(provider, secret, undefined, connection)).toBe(connection);
    expect(fetcher).toHaveBeenLastCalledWith("/api/instances/saved", expect.objectContaining({ method: "PATCH" }));
    expect(await checkApiConnection(connection)).toMatchObject({ verification: "unknown", models: 0 });
  });

  it("redacts a key quoted in a save refusal", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: `Refused ${secret}` }, { status: 400 })));
    await expect(saveApiConnection(provider, secret)).rejects.toThrow("Refused [hidden]");
  });
});

describe("parseKeyList", () => {
  it("matches providers by key prefix, then by label, and skips junk", async () => {
    const { parseKeyList } = await import("./api-keys");
    const parsed = parseKeyList([
      "API Keys",
      "OpenAI: sk-proj-aaaaaaaaaaaaaaaaaaaaaaaa",
      "Grok Build: xai-bbbbbbbbbbbbbbbbbbbbbbbb",
      "Amazon Bedrock: ABSKcccccccccccccccccccccc",
      "NVDIA: nvapi:--dddddddddddddddddddddd",
      "Muse Code: LLM_eeeeeeeeeeeeeeeeeeeeeeee",
      "GitHub Copilot: github_pat_ffffffffffffffffffff",
      "Step 5: gggggggggggggggggggggggggggggg",
      "Mystery: hhhhhhhhhhhhhhhhhhhhhhhhhhhh",
      "",
    ].join("\n"));
    expect(parsed.map((p) => p.provider?.id ?? null)).toEqual(["openai", "xai", "bedrock", "nvidia", "meta", "github", "stepfun", null]);
    expect(parsed[0]!.label).toBe("OpenAI");
  });
});
