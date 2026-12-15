// What an agent is about to send through a connected app: where it goes, by which route, and which fields travel. The
// approval is tied to the exact payload shown, so a changed payload needs a fresh look.
export type OutgoingField = { name: string; preview: string };
export type ConnectorPreview = {
  destination: string;
  transport: "composio" | "mcp";
  fields: OutgoingField[] | null;
  payloadHash: string;
};

const MCP = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/;
const COMPOSIO = /^([A-Z][A-Z0-9]+)_[A-Z0-9_]+$/;

function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}

const titleCase = (s: string) => s.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim();

function preview(value: unknown): string {
  if (value === null || value === undefined) return "empty";
  if (typeof value === "string") return value.length > 80 ? `${value.slice(0, 79)}… (${value.length} characters)` : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `${value.length} ${value.length === 1 ? "item" : "items"}`;
  return `${Object.keys(value as object).length} fields`;
}

/** Null for tools that do not leave the computer through a connected app. Fields are null when the payload is not JSON
 * Kerr can read: the card then says it cannot show them rather than guessing. */
export function connectorPreview(tool: string, summary: string): ConnectorPreview | null {
  const mcp = MCP.exec(tool);
  const composio = COMPOSIO.exec(tool);
  if (!mcp && !composio) return null;
  const server = mcp?.[1] ?? "";
  const viaComposio = Boolean(composio) || /composio/i.test(server);
  const app = composio?.[1] ?? (/composio/i.test(server) ? (mcp?.[2]?.split("_")[0] ?? server) : server);
  let fields: OutgoingField[] | null = null;
  try {
    const parsed = JSON.parse(summary) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) fields = Object.entries(parsed as Record<string, unknown>).map(([name, value]) => ({ name, preview: preview(value) }));
  } catch { fields = null; }
  return { destination: titleCase(app.toLowerCase()), transport: viaComposio ? "composio" : "mcp", fields, payloadHash: hash(`${tool}\n${summary}`) };
}

export const transportLabel = (p: ConnectorPreview) => (p.transport === "composio" ? "Your own Composio connection" : "A direct MCP server on this PC");
