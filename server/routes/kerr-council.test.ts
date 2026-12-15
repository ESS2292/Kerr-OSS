import { describe, expect, it, vi } from "vitest";
import { createKerrCouncilRoutes } from "./kerr-council.ts";
import { PASS, type RouteContext } from "./pass.ts";

const preset = {
  id: "review",
  name: "Review",
  references: [{ instanceId: "a", model: "m-a" }, { instanceId: "b", model: "m-b" }],
  aggregator: { instanceId: "a", model: "m-a" },
};

function fixture() {
  const messages: unknown[] = [];
  const store = {
    bot: (id: string) => (id === "bot" ? { id: "bot", name: "Bot", modelSelection: { instanceId: "a", model: "m-a" } } : null),
    taskByThread: (botId: string, threadId: string) => (botId === "bot" && threadId === "thread" ? { threadId } : null),
    appendMessage: (_threadId: string, message: unknown) => {
      const full = { ...(message as object), id: `msg-${messages.length}`, at: 1 };
      messages.push(full);
      return full;
    },
  };
  const sideJobs = {
    text: vi.fn(() => ({ via: "engine", generateText: vi.fn(async (prompt: string) => `answer:${prompt.slice(0, 20)}`) })),
  };
  const route = createKerrCouncilRoutes({
    store: store as never,
    sideJobs: sideJobs as never,
    instance: (id: string) => (id ? { instanceId: id, models: { options: [{ id: "m-a" }, { id: "m-b" }] } } as never : null),
  });
  return { route, messages, sideJobs };
}

async function call(route: ReturnType<typeof createKerrCouncilRoutes>, body: unknown, scopes = ["admin"]) {
  const result: { status?: number; payload?: unknown } = {};
  const ctx = {
    req: {},
    res: {},
    url: new URL("http://localhost/api/kerr/council"),
    path: "/api/kerr/council",
    method: "POST",
    auth: { scopes },
    json: (_res: unknown, status: number, payload: unknown) => { result.status = status; result.payload = payload; },
    readBody: async () => body,
  } as unknown as RouteContext;
  await route(ctx);
  return result;
}

describe("council routes", () => {
  it("passes unrelated paths", async () => {
    const { route } = fixture();
    const result: { status?: number } = {};
    const ctx = {
      req: {}, res: {}, url: new URL("http://localhost/api/other"), path: "/api/other", method: "POST",
      auth: { scopes: ["admin"] }, json: () => {}, readBody: async () => null,
    } as unknown as RouteContext;
    expect(await route(ctx)).toBe(PASS);
    expect(result.status).toBeUndefined();
  });

  it("rejects invalid presets and missing fields", async () => {
    const { route } = fixture();
    expect((await call(route, { preset: {}, prompt: "hi", threadId: "thread", profileId: "bot" })).status).toBe(400);
    expect((await call(route, { preset, prompt: "", threadId: "thread", profileId: "bot" })).status).toBe(400);
    expect((await call(route, { preset, prompt: "hi", threadId: "other", profileId: "bot" })).status).toBe(404);
  });

  it("runs references and stores only the final answer", async () => {
    const { route, messages, sideJobs } = fixture();
    const result = await call(route, { preset, prompt: "Review this", threadId: "thread", profileId: "bot" });
    expect(result.status).toBe(200);
    expect(sideJobs.text).toHaveBeenCalled();
    expect(messages).toHaveLength(2);
    expect((messages[0] as { role: string }).role).toBe("user");
    expect((messages[1] as { role: string; text: string }).role).toBe("bot");
    expect((messages[1] as { text: string }).text).toContain("answer:");
    expect(result.payload).toMatchObject({ failed: 0, references: 2 });
  });

  it("rejects models the engine does not offer", async () => {
    const { route } = fixture();
    const bad = { ...preset, references: [{ instanceId: "a", model: "not-offered" }] };
    const result = await call(route, { preset: bad, prompt: "Review", threadId: "thread", profileId: "bot" });
    expect(result.status).toBe(200);
    expect(result.payload).toMatchObject({ failed: 1 });
  });
});
