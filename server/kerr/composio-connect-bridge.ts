// Bridges Kerr's built-in Connect Apps catalog (/api/connectors/*) directly to the user's own
// signed-in Composio Connect OAuth MCP server (https://connect.composio.dev/mcp).
// Zero OpenMausBot cloud broker, zero manual API key required once signed into Composio Connect.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AppConfig } from "../config.ts";
import { canonicalToolkitSlug } from "../composio-project.ts";
import { McpHttpError, RemoteMcpClient } from "../mcp-http.ts";
import { isRemoteMcpServer } from "../mcp-registry.ts";
import type { McpAuthState, McpTokenRefusal } from "../mcp-oauth.ts";

export const COMPOSIO_CONNECT_URL = "https://connect.composio.dev/mcp";

export interface ComposioConnectAccount {
  id: string;
  alias?: string;
  status: string;
}

export interface ComposioConnectServiceState {
  connected: boolean;
  pending: boolean;
  status: string;
  accounts: ComposioConnectAccount[];
}

export interface ComposioConnectOAuth {
  authState(name: string, url: string): McpAuthState;
  accessToken(name: string, url: string): Promise<string | null>;
  tokenRefused(name: string, url: string): Promise<McpTokenRefusal>;
}

export interface ComposioConnectProvider {
  isAvailable(cfg: AppConfig): boolean;
  identity(cfg: AppConfig): string | null;
  relayTarget(cfg: AppConfig): Promise<{ url: string; token: string; identity: string } | null>;
  inventory(cfg: AppConfig, options?: { fresh?: boolean }): Promise<{ services: Record<string, ComposioConnectServiceState>; complete: boolean }>;
  status(cfg: AppConfig, slugs: string[]): Promise<Record<string, ComposioConnectServiceState>>;
  authorize(cfg: AppConfig, slug: string, options?: { reinitiate?: boolean }): Promise<{ url: string }>;
  remove(cfg: AppConfig, slug: string): Promise<{ removed: number }>;
}

interface ParsedToolkitResult {
  connected: boolean;
  pending: boolean;
  status: string;
  redirectUrl?: string;
  accountId?: string;
}

interface StoredState {
  slugs: Record<string, { connected: boolean; pending?: boolean; status: string; accountId?: string; updatedAt: number }>;
}

const TRUSTED_LINK_RE = /https:\/\/(?:[a-z0-9-]+\.)?composio\.dev\/[^\s"'<>)\]]+/gi;
const CALL_TIMEOUT_MS = 25_000;

export function isComposioConnectUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:"
      && parsed.hostname.toLowerCase() === "connect.composio.dev"
      && !parsed.search
      && !parsed.hash
      && !parsed.username
      && !parsed.password
      && (parsed.pathname === "/mcp" || parsed.pathname === "/mcp/");
  } catch {
    return false;
  }
}

export function trustedComposioConnectLink(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:") return undefined;
    const host = parsed.hostname.toLowerCase();
    if (host !== "composio.dev" && !host.endsWith(".composio.dev")) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function findSignedInComposioConnect(
  cfg: AppConfig,
  oauth: Pick<ComposioConnectOAuth, "authState">,
): { name: string; url: string } | null {
  const servers = cfg.mcpServers;
  if (!servers || typeof servers !== "object") return null;
  for (const [name, entry] of Object.entries(servers)) {
    if (!entry || typeof entry !== "object") continue;
    const server = entry as Record<string, unknown>;
    if (server.enabled === false) continue;
    if (!isRemoteMcpServer(server as never) || server.type !== "http" || typeof server.url !== "string") continue;
    const url = server.url;
    if (!isComposioConnectUrl(url)) continue;
    if (oauth.authState(name, url) === "signed-in") {
      return { name, url };
    }
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseEntryObject(obj: Record<string, unknown>): ParsedToolkitResult | null {
  const rawStatus = typeof obj.status === "string"
    ? obj.status
    : typeof obj.connection_status === "string"
      ? obj.connection_status
      : typeof obj.state === "string"
        ? obj.state
        : "";
  const redirectUrl = trustedComposioConnectLink(
    obj.redirect_url ?? obj.redirectUrl ?? obj.auth_url ?? obj.authUrl ?? obj.authorization_url ?? obj.url,
  );
  const accountId = typeof obj.connected_account_id === "string"
    ? obj.connected_account_id
    : typeof obj.connectedAccountId === "string"
      ? obj.connectedAccountId
      : typeof obj.account_id === "string"
        ? obj.account_id
        : undefined;
  const activeFlag = obj.is_active === true || obj.connected === true || obj.active === true;
  const statusUpper = rawStatus.trim().toUpperCase();
  const connected = activeFlag || statusUpper === "ACTIVE" || statusUpper === "CONNECTED";
  const pending = !connected && (
    statusUpper === "INITIATED" || statusUpper === "INITIALIZING" || statusUpper === "PENDING" || Boolean(redirectUrl)
  );
  if (!connected && !pending && !rawStatus && !redirectUrl) return null;
  return {
    connected,
    pending,
    status: connected ? "ACTIVE" : statusUpper || (redirectUrl ? "INITIATED" : "NOT_CONNECTED"),
    ...(redirectUrl ? { redirectUrl } : {}),
    ...(accountId ? { accountId } : {}),
  };
}

function collectFromObject(
  node: unknown,
  out: Map<string, ParsedToolkitResult>,
  wanted: readonly string[],
  depth = 0,
): void {
  if (depth > 8 || node === null || node === undefined) return;
  if (Array.isArray(node)) {
    for (const item of node) collectFromObject(item, out, wanted, depth + 1);
    return;
  }
  if (!isRecord(node)) return;

  // Shape 1: entry with explicit toolkit/app slug field
  const slugField = typeof node.toolkit === "string"
    ? node.toolkit
    : typeof node.app === "string"
      ? node.app
      : typeof node.slug === "string"
        ? node.slug
        : typeof node.toolkit_slug === "string"
          ? node.toolkit_slug
          : null;
  if (slugField) {
    const parsed = parseEntryObject(node);
    if (parsed) out.set(canonicalToolkitSlug(slugField), parsed);
  }

  // Shape 2: map keyed by toolkit slug (e.g. data.results.googlecalendar = { status, redirect_url })
  for (const [key, val] of Object.entries(node)) {
    const canon = canonicalToolkitSlug(key);
    if (wanted.includes(canon) && isRecord(val)) {
      const parsed = parseEntryObject(val);
      if (parsed) out.set(canon, parsed);
    }
    if (isRecord(val) || Array.isArray(val)) {
      collectFromObject(val, out, wanted, depth + 1);
    } else if (typeof val === "string" && (val.startsWith("{") || val.startsWith("["))) {
      try {
        collectFromObject(JSON.parse(val), out, wanted, depth + 1);
      } catch { /* not JSON */ }
    }
  }

  // Shape 3: single-toolkit flat response when only 1 slug was asked
  if (wanted.length === 1 && !out.has(wanted[0]!)) {
    const parsed = parseEntryObject(node);
    if (parsed) out.set(wanted[0]!, parsed);
  }
}

export function parseManageConnectionsResult(
  raw: unknown,
  slugs: readonly string[],
): Map<string, ParsedToolkitResult> {
  const wanted = [...new Set(slugs.map(canonicalToolkitSlug))];
  const out = new Map<string, ParsedToolkitResult>();
  const textChunks: string[] = [];

  if (isRecord(raw)) {
    if (raw.structuredContent !== undefined) {
      collectFromObject(raw.structuredContent, out, wanted);
    }
    if (Array.isArray(raw.content)) {
      for (const block of raw.content) {
        if (isRecord(block) && typeof block.text === "string") {
          textChunks.push(block.text);
          try {
            collectFromObject(JSON.parse(block.text), out, wanted);
          } catch {
            // Try extracting an embedded JSON object from mixed text
            const start = block.text.indexOf("{");
            const end = block.text.lastIndexOf("}");
            if (start >= 0 && end > start) {
              try {
                collectFromObject(JSON.parse(block.text.slice(start, end + 1)), out, wanted);
              } catch { /* fallback below */ }
            }
          }
        }
      }
    }
    collectFromObject(raw, out, wanted);
  }

  // Plain-text fallback for single-toolkit responses
  if (wanted.length === 1 && !out.has(wanted[0]!) && textChunks.length > 0) {
    const combined = textChunks.join("\n");
    const links = combined.match(TRUSTED_LINK_RE) ?? [];
    const redirectUrl = links.map(trustedComposioConnectLink).find(Boolean);
    const alreadyActive = /already\s+(?:connected|has an active connection)|status["':\s]+active/i.test(combined);
    if (redirectUrl || alreadyActive) {
      out.set(wanted[0]!, {
        connected: alreadyActive && !redirectUrl,
        pending: Boolean(redirectUrl),
        status: alreadyActive && !redirectUrl ? "ACTIVE" : "INITIATED",
        ...(redirectUrl ? { redirectUrl } : {}),
      });
    }
  }
  return out;
}

function toServiceState(slug: string, entry: ParsedToolkitResult | undefined): ComposioConnectServiceState {
  if (!entry) {
    return { connected: false, pending: false, status: "not_connected", accounts: [] };
  }
  const id = entry.accountId || `cc_${slug}`;
  const accounts: ComposioConnectAccount[] = entry.connected
    ? [{ id, alias: "Composio Connect", status: "ACTIVE" }]
    : [];
  return {
    connected: entry.connected,
    pending: entry.pending,
    status: entry.status,
    accounts,
  };
}

export interface ComposioConnectBridgeDeps {
  dataDir: () => string;
  oauth: ComposioConnectOAuth;
  callTool?: (target: { url: string; token: string }, toolName: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
}

async function defaultCallTool(
  target: { url: string; token: string },
  toolName: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<unknown> {
  const client = new RemoteMcpClient({
    type: "http",
    url: target.url,
    headers: { Authorization: `Bearer ${target.token}` },
  });
  try {
    await client.initialize("kerr", signal);
    return await client.request("tools/call", { name: toolName, arguments: args }, signal);
  } finally {
    await client.close();
  }
}

export function createComposioConnectBridge(deps: ComposioConnectBridgeDeps): ComposioConnectProvider {
  const callTool = deps.callTool ?? defaultCallTool;

  const stateFile = () => join(deps.dataDir(), "composio-connect-state.json");

  const readState = (): StoredState => {
    try {
      const parsed = JSON.parse(readFileSync(stateFile(), "utf8")) as Partial<StoredState>;
      if (parsed && isRecord(parsed.slugs)) {
        return { slugs: parsed.slugs as StoredState["slugs"] };
      }
    } catch { /* missing or unreadable */ }
    return { slugs: {} };
  };

  const writeState = (next: StoredState): void => {
    try {
      const file = stateFile();
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(next, null, 2));
    } catch { /* best effort */ }
  };

  const remember = (slug: string, entry: ParsedToolkitResult): void => {
    const state = readState();
    const canon = canonicalToolkitSlug(slug);
    if (entry.connected || entry.pending) {
      state.slugs[canon] = {
        connected: entry.connected,
        pending: entry.pending,
        status: entry.status,
        ...(entry.accountId ? { accountId: entry.accountId } : {}),
        updatedAt: Date.now(),
      };
    } else {
      delete state.slugs[canon];
    }
    writeState(state);
  };

  const invoke = async (cfg: AppConfig, toolName: string, args: Record<string, unknown>): Promise<unknown> => {
    const server = findSignedInComposioConnect(cfg, deps.oauth);
    if (!server) throw new Error("Composio Connect is not signed in.");
    let token = await deps.oauth.accessToken(server.name, server.url);
    if (!token) throw new Error("Composio Connect session expired. Reconnect Composio Connect in Connect apps.");
    try {
      return await callTool({ url: server.url, token }, toolName, args, AbortSignal.timeout(CALL_TIMEOUT_MS));
    } catch (error) {
      if (error instanceof McpHttpError && error.status === 401) {
        const outcome = await deps.oauth.tokenRefused(server.name, server.url);
        if (outcome === "refreshed") {
          token = await deps.oauth.accessToken(server.name, server.url);
          if (token) {
            return await callTool({ url: server.url, token }, toolName, args, AbortSignal.timeout(CALL_TIMEOUT_MS));
          }
        }
      }
      throw error;
    }
  };

  return {
    isAvailable(cfg) {
      return findSignedInComposioConnect(cfg, deps.oauth) !== null;
    },

    identity(cfg) {
      const server = findSignedInComposioConnect(cfg, deps.oauth);
      return server ? `composio-connect:${server.name}:${server.url}` : null;
    },

    async relayTarget(cfg) {
      const server = findSignedInComposioConnect(cfg, deps.oauth);
      if (!server) return null;
      const token = await deps.oauth.accessToken(server.name, server.url);
      if (!token) return null;
      return { url: server.url, token, identity: `composio-connect:${server.name}:${server.url}` };
    },

    async inventory(cfg, options = {}) {
      const stored = readState();
      const tracked = Object.keys(stored.slugs);
      if (tracked.length === 0) {
        return { services: {}, complete: true };
      }
      if (options.fresh) {
        try {
          const live = await this.status(cfg, tracked);
          const services: Record<string, ComposioConnectServiceState> = {};
          for (const [slug, state] of Object.entries(live)) {
            if (state.connected || state.pending) services[slug] = state;
          }
          return { services, complete: true };
        } catch {
          // Fall back to last known connected state if network hiccups
        }
      }
      const services: Record<string, ComposioConnectServiceState> = {};
      for (const [slug, entry] of Object.entries(stored.slugs)) {
        if (!entry.connected && !entry.pending) continue;
        services[slug] = toServiceState(slug, {
          connected: entry.connected,
          pending: Boolean(entry.pending),
          status: entry.status,
          ...(entry.accountId ? { accountId: entry.accountId } : {}),
        });
      }
      return { services, complete: true };
    },

    async status(cfg, slugs) {
      const canonicalSlugs = [...new Set(slugs.map(canonicalToolkitSlug))].filter(Boolean);
      if (!canonicalSlugs.length) return {};
      const raw = await invoke(cfg, "COMPOSIO_MANAGE_CONNECTIONS", { toolkits: canonicalSlugs });
      const parsed = parseManageConnectionsResult(raw, canonicalSlugs);
      const result: Record<string, ComposioConnectServiceState> = {};
      for (const slug of slugs) {
        const canon = canonicalToolkitSlug(slug);
        const entry = parsed.get(canon);
        if (entry) remember(canon, entry);
        result[slug] = toServiceState(canon, entry);
      }
      return result;
    },

    async authorize(cfg, slug, options = {}) {
      const toolkit = canonicalToolkitSlug(slug);
      const args: Record<string, unknown> = { toolkits: [toolkit] };
      if (options.reinitiate) args.reinitiate_all = true;
      let raw = await invoke(cfg, "COMPOSIO_MANAGE_CONNECTIONS", args);
      let entry = parseManageConnectionsResult(raw, [toolkit]).get(toolkit);

      // If already active and no redirect URL came back, ask Composio Connect for a fresh link once.
      if (entry && entry.connected && !entry.redirectUrl && !options.reinitiate) {
        remember(toolkit, entry);
        raw = await invoke(cfg, "COMPOSIO_MANAGE_CONNECTIONS", { toolkits: [toolkit], reinitiate_all: true });
        entry = parseManageConnectionsResult(raw, [toolkit]).get(toolkit) ?? entry;
      }

      if (entry?.redirectUrl) {
        remember(toolkit, { connected: false, pending: true, status: "INITIATED", redirectUrl: entry.redirectUrl });
        return { url: entry.redirectUrl };
      }
      if (entry?.connected) {
        remember(toolkit, entry);
        return { url: "https://connect.composio.dev" };
      }
      throw new Error(`Composio Connect did not return a sign-in link for ${toolkit}. Open https://connect.composio.dev to connect it.`);
    },

    async remove(_cfg, slug) {
      const canon = canonicalToolkitSlug(slug);
      const state = readState();
      const existed = Object.hasOwn(state.slugs, canon);
      delete state.slugs[canon];
      writeState(state);
      return { removed: existed ? 1 : 0 };
    },
  };
}
