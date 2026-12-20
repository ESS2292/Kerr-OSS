import { describe, expect, it } from "vitest";
import { isLoopbackJevUrl, jevBackend, jevEndpoint, JEV_LOCAL_DEFAULT_URL } from "./jev.ts";

describe("Jev local AgentJev-0.6B loopback support", () => {
  it("recognizes loopback endpoints and allows keyless local AgentJev requests", async () => {
    const endpoint = jevEndpoint(JEV_LOCAL_DEFAULT_URL);
    expect(endpoint).not.toBeNull();
    expect(isLoopbackJevUrl(endpoint!)).toBe(true);

    let capturedHeaders: Record<string, string> = {};
    const res = await jevBackend.decide({
      baseUrl: JEV_LOCAL_DEFAULT_URL,
      key: "",
      state: { text: "deploy prod" },
      questions: {
        route: { type: "choice", instructions: "Route", options: { safe: "safe", ask: "ask" } },
      },
      signal: new AbortController().signal,
      fetch: async (_url, init) => {
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        return new Response(
          JSON.stringify({
            model: "agentjev-0.6b",
            answers: {
              route: { type: "choice", choice: "ask", probabilities: { safe: 0.1, ask: 0.9 } },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    expect(res.ok).toBe(true);
    expect(capturedHeaders.authorization).toBeUndefined();
    if (res.ok) {
      expect(res.model).toBe("agentjev-0.6b");
      expect(res.answers.route).toMatchObject({ type: "choice", choice: "ask" });
    }
  });

  it("refuses keyless requests to non-loopback remote endpoints", async () => {
    const res = await jevBackend.decide({
      baseUrl: "https://api.typesafe.ai",
      key: "",
      state: { text: "hi" },
      questions: {
        ok: { type: "yesno", instructions: "ok?" },
      },
      signal: new AbortController().signal,
      fetch: async () => new Response("{}", { status: 200 }),
    });
    expect(res).toEqual({ ok: false, reason: "misconfigured" });
  });
});
