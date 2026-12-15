// Code settings › Extensions: what OpenCode (the coding engine underneath Kerr's Code tab) loaded for a project.
import { isAbsolute } from "node:path";
import { DATA_DIR } from "../config.ts";
import { createOpenCodeHost } from "../kerr/opencode-host.ts";
import { PASS, type RouteHandler } from "./pass.ts";

type Host = Pick<ReturnType<typeof createOpenCodeHost>, "status" | "get">;
type Listed<T> = { data?: T[] };
export type OpenCodeExtensions = {
  mcp: { name: string; status: string; error?: string }[];
  plugins: { id: string; source: string; status: string }[];
  skills: { id: string; name: string; description: string }[];
};

/** OpenCode's MCP servers, plugins and skills for one folder, as its Settings › Extensions page shows them. */
export async function readExtensions(host: Pick<Host, "get">, cwd: string): Promise<OpenCodeExtensions> {
  const at = `location%5Bdirectory%5D=${encodeURIComponent(cwd)}`;
  const [mcp, plugins, skills] = await Promise.all([
    host.get<Listed<{ name: string; status?: { status?: string; error?: string } }>>(`/api/mcp?${at}`),
    host.get<Listed<{ id: string; source?: { type?: string }; state?: { status?: string } }>>(`/api/plugin?${at}`),
    host.get<Listed<{ id: string; name?: string; description?: string }>>(`/api/skill?${at}`),
  ]);
  return {
    mcp: (mcp.data ?? []).map((m) => ({ name: m.name, status: m.status?.status ?? "unknown", ...(m.status?.error ? { error: m.status.error } : {}) })),
    plugins: (plugins.data ?? []).map((p) => ({ id: p.id, source: p.source?.type ?? "unknown", status: p.state?.status ?? "unknown" })),
    skills: (skills.data ?? []).map((k) => ({ id: k.id, name: k.name ?? k.id, description: (k.description ?? "").slice(0, 400) })),
  };
}

export function createKerrOpenCodeRoutes(host: Host): RouteHandler {
 return async ({ res, url, path, method, auth, json }) => {
  if (path !== "/api/kerr/opencode" && path !== "/api/kerr/opencode/extensions") return PASS;
  if (!auth.scopes.includes("admin")) return json(res, 403, { error: "OpenCode requires the admin scope" });
  if (path === "/api/kerr/opencode/extensions") {
    if (method !== "GET") return PASS;
    const cwd = url.searchParams.get("cwd") ?? "";
    if (!isAbsolute(cwd)) return json(res, 400, { error: "cwd must be a full folder path" });
    try { return json(res, 200, await readExtensions(host, cwd)); } catch (error) { return json(res, 503, { error: error instanceof Error ? error.message : String(error) }); }
  }
  return method === "GET" ? json(res, 200, host.status()) : PASS;
 };
}

const host = createOpenCodeHost(DATA_DIR);
process.once("exit", () => host.stop());
export const kerrOpenCodeRoutes: RouteHandler = createKerrOpenCodeRoutes(host);
