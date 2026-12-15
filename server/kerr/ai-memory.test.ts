import { describe, expect, it } from "vitest";
import { aiMemoryMcpSpec, formatBriefingNote, parseAiMemoryConfigToml, projectFromCwd } from "./ai-memory.ts";

describe("ai-memory bridge helpers", () => {
  it("parses bind, server_url, and base_path from config.toml safely", () => {
    expect(parseAiMemoryConfigToml('[server]\nbind = "127.0.0.1:49374"\n')).toEqual({ baseUrl: "http://127.0.0.1:49374" });
    expect(parseAiMemoryConfigToml('bind = "0.0.0.0:49374"\nbase_path = "/wiki"\n')).toEqual({ baseUrl: "http://127.0.0.1:49374/wiki" });
    expect(parseAiMemoryConfigToml('server_url = "http://127.0.0.1:50000/"\n')).toEqual({ baseUrl: "http://127.0.0.1:50000" });
  });

  it("builds a zero-secret stdio mcp-bridge spec", () => {
    const spec = aiMemoryMcpSpec({
      installed: true,
      dataDir: "/home/user/.ai-memory",
      binaryPath: "/usr/local/bin/ai-memory",
      baseUrl: "http://127.0.0.1:49374",
      mcpUrl: "http://127.0.0.1:49374/mcp",
    });
    expect(spec).toEqual({
      command: "/usr/local/bin/ai-memory",
      args: ["mcp-bridge", "--no-session-id", "--data-dir", "/home/user/.ai-memory"],
      env: {},
      enabled: true,
    });
  });

  it("formats compact briefing notes and ignores empty payloads", () => {
    expect(formatBriefingNote({}, "{}")).toBeNull();
    const note = formatBriefingNote({
      open_handoffs: [{ summary: "Finish Copilot model refresh" }],
      recent_pages: [{ path: "decisions/models.md", title: "Model discovery", summary: "Auto-refresh signed-in ACP stubs" }],
    });
    expect(note).toContain("Open ai-memory handoffs:");
    expect(note).toContain("Finish Copilot model refresh");
    expect(note).toContain("Model discovery (decisions/models.md): Auto-refresh signed-in ACP stubs");
  });

  it("extracts project names from folder paths", () => {
    expect(projectFromCwd("C:\\Users\\me\\repos\\kerr-main\\")).toBe("kerr-main");
    expect(projectFromCwd("/workspace/my-app")).toBe("my-app");
    expect(projectFromCwd("")).toBeUndefined();
  });
});
