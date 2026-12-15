import { describe, expect, it, vi } from "vitest";
import { collectCloudApiOrigins, warmApiOrigins } from "./connection-warm.ts";

describe("cloud API TLS preconnect", () => {
  it("collects unique HTTPS origins for enabled engines and skips disabled or loopback endpoints", () => {
    const origins = collectCloudApiOrigins({
      c1: { driver: "claude", enabled: true },
      c2: { driver: "claude-api", enabled: true },
      o1: { driver: "codex", enabled: true },
      g1: { driver: "gemini", enabled: false },
      local: { driver: "openai", enabled: true, config: { baseUrl: "http://127.0.0.1:11434/v1" } },
      custom: { driver: "openai", enabled: true, config: { baseUrl: "https://api.example.test/v1/chat" } },
    });
    expect(origins).toEqual([
      "https://api.anthropic.com",
      "https://api.openai.com",
      "https://api.example.test",
    ]);
  });

  it("sends bare HEAD requests with no credentials and ignores failures silently", async () => {
    const calls: Array<{ url: string; method: string | undefined; headers: unknown }> = [];
    const fakeFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method, headers: init?.headers });
      if (String(input).includes("fail")) throw new Error("network down");
      return new Response(null, { status: 405 });
    }) as unknown as typeof fetch;

    const warmed = await warmApiOrigins(["https://api.anthropic.com", "https://fail.example.test"], fakeFetch);
    expect(warmed).toBe(1);
    expect(calls).toEqual([
      { url: "https://api.anthropic.com", method: "HEAD", headers: undefined },
      { url: "https://fail.example.test", method: "HEAD", headers: undefined },
    ]);
  });
});
