import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteContext } from "./table.ts";
import { createPromptOptimizerRoutes, type PromptOptimizerDeps } from "./prompt-optimizer.ts";

const auth = { kind: "loopback", scopes: ["admin", "client"] } as RequestAuth;

function request(body: unknown, path = "/api/prompt-optimize", method = "POST") {
  const sent: { status?: number; body?: unknown } = {};
  const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false });
  const context = {
    req: {} as RouteContext["req"], res: res as unknown as RouteContext["res"],
    url: new URL(`http://x${path}`), path, method, auth,
    json: ((_res: unknown, status: number, value: unknown) => { sent.status = status; sent.body = value; res.writableEnded = true; res.writableFinished = true; }) as unknown as RouteContext["json"],
    readBody: (async () => body) as unknown as RouteContext["readBody"],
  } as RouteContext;
  return { context, sent };
}

function deps(over: Partial<PromptOptimizerDeps> = {}): PromptOptimizerDeps {
  return {
    owns: () => true,
    sees: () => true,
    mayChat: () => true,
    writer: () => ({ generateText: async () => "1. Fix the auth failure.\n2. Make the tests pass." }),
    ...over,
  };
}

describe("POST /api/prompt-optimize", () => {
  it("rewrites the draft through the bot's writer", async () => {
    const prompts: string[] = [];
    const { context, sent } = request({ botId: "b1", threadId: "t1", draft: "fix auth and tests", context: ["recent"] });
    await createPromptOptimizerRoutes(deps({
      writer: () => ({ generateText: async (prompt) => { prompts.push(prompt); return "1. Fix the auth failure.\n2. Make the tests pass."; } }),
    }))(context);
    expect(sent).toEqual({ status: 200, body: { optimized: "1. Fix the auth failure.\n2. Make the tests pass.", changed: true } });
    expect(prompts[0]).toContain("fix auth and tests");
    expect(prompts[0]).toContain("recent");
  });

  it("keeps the original when the rewrite drops an @file reference", async () => {
    const draft = "Review @src/auth.ts and tests";
    const { context, sent } = request({ botId: "b1", threadId: "t1", draft });
    await createPromptOptimizerRoutes(deps({ writer: () => ({ generateText: async () => "Review the auth file and tests" }) }))(context);
    expect(sent).toEqual({ status: 200, body: { optimized: draft, changed: false } });
  });

  it("fails soft to the original draft", async () => {
    const draft = "fix auth";
    for (const writer of [null, { generateText: async () => { throw new Error("offline"); } }]) {
      const { context, sent } = request({ botId: "b1", threadId: "t1", draft });
      await createPromptOptimizerRoutes(deps({ writer: () => writer }))(context);
      expect(sent).toEqual({ status: 200, body: { optimized: draft, changed: false } });
    }
  });

  it("refuses a conversation the caller cannot access", async () => {
    for (const over of [{ sees: () => false }, { owns: () => false }, { mayChat: () => false }]) {
      const { context, sent } = request({ botId: "b1", threadId: "t1", draft: "x" });
      await createPromptOptimizerRoutes(deps(over))(context);
      expect(sent.status).toBe(404);
    }
  });

  it("passes other paths", async () => {
    const { context } = request({}, "/api/other");
    expect(await createPromptOptimizerRoutes(deps())(context)).toBe(PASS);
  });
});