import { describe, expect, it } from "vitest";

import type { SendTurnInput } from "../contracts.ts";
import { compactLocalChatTools, compactLocalSystemText, compactLocalTurn, isLocalModelId, localTitleShortcut, trimOpenCodeLocalRequest } from "./local-model-fit.ts";

describe("local model prompt & tool compaction", () => {
  it("shrinks a 40KB OpenMausBot system prompt down to <= 3KB while keeping identity, workspace, and clean team IDs", () => {
    const huge = [
      "You are Kerr, a personal bot in OpenMausBot. You are Chief of Staff.",
      `File locations for this bot (absolute paths): {"currentWorkingFolder":"C:\\\\work\\\\t1"}. ${"verbose rule ".repeat(1500)}`,
      [
        "Your team, in every department:",
        "- CLAUDE — Claude Models [id: e1b39c42-f278-43d9-9754-0e2c5c14fa7a]",
        `- NVIDIA — General assistant [id: 23c8e131-786a-4ab9-b7cd-40b8472e9b69] ${"Missing support blob ".repeat(300)}`,
      ].join("\n"),
      `Team memory: ${"notes ".repeat(800)}`,
    ].join("\n\n");

    const compact = compactLocalSystemText(huge)!;
    expect(compact.length).toBeLessThanOrEqual(1_100);
    expect(compact).toContain("You are Kerr");
    expect(compact).toContain("Folder:");
    expect(compact).toContain("e1b39c42-f278-43d9-9754-0e2c5c14fa7a");
    expect(compact).toContain("23c8e131-786a-4ab9-b7cd-40b8472e9b69");
    expect(compact).not.toContain("Missing support blob");
  });

  it("drops heavy MCP servers on plain local asks and keeps them when the message asks for them", () => {
    const base: SendTurnInput = {
      threadId: "t1",
      text: "reply with just the word ok",
      integrations: {
        agents: { command: "node", args: ["agents.js"], env: {} },
        browser: { command: "node", args: ["browser.js"], env: {} },
        localComputer: { command: "node", args: ["cua.js"], env: {} },
        data: { command: "node", args: ["data.js"], env: {} },
        composio: { command: "node", args: ["composio.js"], env: {} },
      },
    };
    const plain = compactLocalTurn(base);
    expect(Object.keys(plain.integrations!)).toEqual(["agents"]);

    const browsing = compactLocalTurn({ ...base, text: "open the browser and check gmail" });
    expect(browsing.integrations?.browser).toBeDefined();
    expect(browsing.integrations?.composio).toBeUndefined();
    expect(browsing.integrations?.localComputer).toBeUndefined();
  });

  it("detects both inject-style and slash-prefixed local model IDs without matching cloud models", () => {
    expect(isLocalModelId("ollama::qwen2.5-coder:7b")).toBe(true);
    expect(isLocalModelId("kerr_ollama/qwen2.5-coder:7b-16k")).toBe(true);
    expect(isLocalModelId("ollama/qwen2.5-coder:7b")).toBe(true);
    expect(isLocalModelId("lmstudio/qwen3-8b")).toBe(true);
    expect(isLocalModelId("claude-sonnet-5")).toBe(false);
    expect(isLocalModelId("opencode/minimax-m2.5-free")).toBe(false);
    expect(isLocalModelId(undefined)).toBe(false);
  });

  it("compacts verbose OpenAI tool descriptions only when payload exceeds threshold", () => {
    const body = {
      tools: Array.from({ length: 20 }, (_, i) => ({
        type: "function",
        function: {
          name: `tool_${i}`,
          description: "x".repeat(400),
          parameters: { type: "object", properties: { arg: { type: "string", description: "y".repeat(300) } } },
        },
      })),
    };
    const before = JSON.stringify(body.tools).length;
    expect(compactLocalChatTools(body, 1_000)).toBe(true);
    const after = JSON.stringify(body.tools).length;
    expect(after).toBeLessThan(before * 0.5);
  });

  it("strips OpenCode's huge system prompt and coding tools on plain local chat asks, keeping them for coding asks", () => {
    const tools = ["bash", "read", "write", "edit", "glob", "grep", "todowrite", "agents_coordinate_bots"].map((name) => ({
      type: "function",
      function: { name, description: "tool " + name, parameters: { type: "object", properties: {} } },
    }));
    const plainBody: Record<string, unknown> = {
      messages: [
        { role: "system", content: "You are OpenCode. " + "coding rules ".repeat(300) },
        { role: "user", content: "Workspace: {\"currentWorkingFolder\":\"C:/work\"}\n\n@kerr reply with just the word ok" },
      ],
      tools: structuredClone(tools),
    };
    expect(trimOpenCodeLocalRequest(plainBody)).toBe(true);
    expect(((plainBody.messages as Array<{ content: string }>)[0]!.content).length).toBeLessThan(200);
    expect((plainBody.tools as Array<{ function: { name: string } }>).map((t) => t.function.name)).toEqual(["agents_coordinate_bots"]);

    const codeBody: Record<string, unknown> = {
      messages: [
        { role: "system", content: "You are OpenCode. " + "coding rules ".repeat(300) },
        { role: "user", content: "fix the bug in server/index.ts and run tests" },
      ],
      tools: structuredClone(tools),
    };
    expect(trimOpenCodeLocalRequest(codeBody)).toBe(true);
    expect((codeBody.tools as Array<{ function: { name: string } }>).length).toBe(tools.length);
  });

  it("narrows Kerr's agents tools to the 4 core swarm tools on plain asks, leaving other local bots untouched", () => {
    const tools = [
      "bash", "read", "write",
      "agents_coordinate_bots", "agents_burst", "agents_create_bot", "agents_assignment_status",
      "agents_memory_update", "agents_trigger", "agents_skill_manage", "agents_send_voice_note",
    ].map((name) => ({ type: "function", function: { name, description: "tool " + name, parameters: { type: "object", properties: {} } } }));

    const kerrPlain: Record<string, unknown> = {
      messages: [{ role: "user", content: "You are Kerr, Chief of Staff.\n\n@kerr reply with just the word ok" }],
      tools: structuredClone(tools),
    };
    expect(trimOpenCodeLocalRequest(kerrPlain)).toBe(true);
    expect((kerrPlain.tools as Array<{ function: { name: string } }>).map((t) => t.function.name)).toEqual([
      "agents_coordinate_bots", "agents_burst", "agents_create_bot", "agents_assignment_status",
    ]);

    const kerrMemory: Record<string, unknown> = {
      messages: [{ role: "user", content: "You are Kerr, Chief of Staff.\n\nremember that I prefer dark mode" }],
      tools: structuredClone(tools),
    };
    trimOpenCodeLocalRequest(kerrMemory);
    expect((kerrMemory.tools as Array<{ function: { name: string } }>).map((t) => t.function.name)).toContain("agents_memory_update");

    const otherBot: Record<string, unknown> = {
      messages: [{ role: "user", content: "You are Oathbreaker.\n\nreply with just the word ok" }],
      tools: structuredClone(tools),
    };
    trimOpenCodeLocalRequest(otherBot);
    expect((otherBot.tools as Array<{ function: { name: string } }>).map((t) => t.function.name)).toContain("agents_memory_update");
  });

  it("short-circuits OpenCode background title generation without touching normal chat turns", () => {
    expect(localTitleShortcut({
      messages: [
        { role: "system", content: "You are a title generator. Generate a brief title for the conversation." },
        { role: "user", content: "@kerr explain quantum tunneling" },
      ],
    })).toBe("explain quantum tunneling");

    expect(localTitleShortcut({
      messages: [
        { role: "system", content: "You name conversations so the user can find them later in a list of past sessions." },
        { role: "user", content: "You are Kerr.\n\n@kerr Reply with just the word: ok" },
      ],
    })).toBe("Reply with just the word: ok");

    expect(localTitleShortcut({
      messages: [
        { role: "system", content: "You are a helpful assistant." },
        { role: "user", content: "hello" },
      ],
    })).toBeNull();
  });
});
