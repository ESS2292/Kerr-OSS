import { describe, expect, it } from "vitest";
import { connectorPreview } from "./connector-preview";

describe("connector data preview", () => {
  it("names destination, route and each outgoing field for a direct MCP tool", () => {
    const p = connectorPreview("mcp__github__create_issue", JSON.stringify({ title: "Settings keyboard regression", body: "Focus leaves the dialog.", labels: ["bug"] }))!;
    expect(p.destination).toBe("Github");
    expect(p.transport).toBe("mcp");
    expect(p.fields).toEqual([{ name: "title", preview: "Settings keyboard regression" }, { name: "body", preview: "Focus leaves the dialog." }, { name: "labels", preview: "1 item" }]);
  });
  it("recognizes Composio tools and labels an unreadable payload instead of guessing", () => {
    const p = connectorPreview("GMAIL_SEND_EMAIL", "send the report to the team")!;
    expect(p.destination).toBe("Gmail");
    expect(p.transport).toBe("composio");
    expect(p.fields).toBeNull();
  });
  it("changes its hash when the payload changes, and ignores local tools", () => {
    const a = connectorPreview("mcp__slack__post_message", '{"text":"hi"}')!;
    const b = connectorPreview("mcp__slack__post_message", '{"text":"hi all"}')!;
    expect(a.payloadHash).not.toBe(b.payloadHash);
    expect(connectorPreview("Bash", "ls")).toBeNull();
    expect(connectorPreview("Edit", "{}")).toBeNull();
  });
});
