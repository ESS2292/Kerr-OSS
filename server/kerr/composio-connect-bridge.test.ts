import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../config.ts";
import {
  COMPOSIO_CONNECT_URL,
  createComposioConnectBridge,
  findSignedInComposioConnect,
  parseManageConnectionsResult,
  type ComposioConnectOAuth,
} from "./composio-connect-bridge.ts";

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kerr-cc-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeOAuth(signedIn = true): ComposioConnectOAuth {
  return {
    authState: vi.fn(() => (signedIn ? "signed-in" : "needs-sign-in")),
    accessToken: vi.fn(async () => (signedIn ? "oauth-token-123" : null)),
    tokenRefused: vi.fn(async () => "unknown" as const),
  };
}

function makeCfg(enabled = true): AppConfig {
  return {
    mcpServers: {
      "composio-connect": { type: "http", url: COMPOSIO_CONNECT_URL, enabled },
    },
  } as unknown as AppConfig;
}

describe("findSignedInComposioConnect", () => {
  it("finds an enabled signed-in Composio Connect server", () => {
    expect(findSignedInComposioConnect(makeCfg(true), makeOAuth(true))).toEqual({
      name: "composio-connect",
      url: COMPOSIO_CONNECT_URL,
    });
    expect(findSignedInComposioConnect(makeCfg(false), makeOAuth(true))).toBeNull();
    expect(findSignedInComposioConnect(makeCfg(true), makeOAuth(false))).toBeNull();
  });
});

describe("parseManageConnectionsResult", () => {
  it("parses nested data.results map with redirect_url", () => {
    const raw = {
      content: [{
        type: "text",
        text: JSON.stringify({
          data: {
            results: {
              googlecalendar: { status: "INITIATED", redirect_url: "https://connect.composio.dev/link/ln_abc" },
              notion: { status: "ACTIVE", connected_account_id: "ca_123" },
            },
          },
        }),
      }],
    };
    const parsed = parseManageConnectionsResult(raw, ["googlecalendar", "notion"]);
    expect(parsed.get("googlecalendar")).toEqual({
      connected: false,
      pending: true,
      status: "INITIATED",
      redirectUrl: "https://connect.composio.dev/link/ln_abc",
    });
    expect(parsed.get("notion")).toEqual({
      connected: true,
      pending: false,
      status: "ACTIVE",
      accountId: "ca_123",
    });
  });

  it("ignores untrusted non-composio redirect URLs", () => {
    const raw = {
      content: [{ type: "text", text: JSON.stringify({ status: "INITIATED", redirect_url: "https://evil.example/phish" }) }],
    };
    const parsed = parseManageConnectionsResult(raw, ["gmail"]);
    expect(parsed.get("gmail")?.redirectUrl).toBeUndefined();
  });

  it("extracts redirect link from plain text MCP output", () => {
    const raw = {
      content: [{ type: "text", text: "Authorize Google Sheets here: https://connect.composio.dev/link/ln_sheet99" }],
    };
    const parsed = parseManageConnectionsResult(raw, ["googlesheets"]);
    expect(parsed.get("googlesheets")).toMatchObject({
      connected: false,
      pending: true,
      redirectUrl: "https://connect.composio.dev/link/ln_sheet99",
    });
  });
});

describe("createComposioConnectBridge", () => {
  it("authorizes, polls status to ACTIVE, persists inventory, and removes cleanly", async () => {
    const dir = tempDir();
    const callTool = vi.fn()
      .mockResolvedValueOnce({
        content: [{ type: "text", text: JSON.stringify({ results: { googlecalendar: { status: "INITIATED", redirect_url: "https://connect.composio.dev/link/cal1" } } }) }],
      })
      .mockResolvedValueOnce({
        content: [{ type: "text", text: JSON.stringify({ results: { googlecalendar: { status: "ACTIVE", connected_account_id: "ca_cal1" } } }) }],
      });

    const bridge = createComposioConnectBridge({ dataDir: () => dir, oauth: makeOAuth(true), callTool });
    const cfg = makeCfg(true);

    expect(bridge.isAvailable(cfg)).toBe(true);
    const auth = await bridge.authorize(cfg, "googlecalendar");
    expect(auth).toEqual({ url: "https://connect.composio.dev/link/cal1" });

    const polled = await bridge.status(cfg, ["googlecalendar"]);
    expect(polled.googlecalendar).toEqual({
      connected: true,
      pending: false,
      status: "ACTIVE",
      accounts: [{ id: "ca_cal1", alias: "Composio Connect", status: "ACTIVE" }],
    });

    const inv = await bridge.inventory(cfg);
    expect(inv.complete).toBe(true);
    expect(inv.services.googlecalendar?.connected).toBe(true);

    const removed = await bridge.remove(cfg, "googlecalendar");
    expect(removed).toEqual({ removed: 1 });
    expect((await bridge.inventory(cfg)).services).toEqual({});
  });
});
