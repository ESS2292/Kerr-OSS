import { describe, expect, it } from "vitest";
import { createKerrOpenCodeRoutes, readExtensions } from "./kerr-opencode.ts";
import type { RouteContext } from "./table.ts";

// Shapes recorded from OpenCode 2.3.2's own API (`/api/mcp`, `/api/plugin`, `/api/skill`) on 2026-11-30.
const answers: Record<string, unknown> = {
  "/api/mcp": { location: { directory: "/p" }, data: [{ name: "demo", status: { status: "disabled" } }, { name: "gh", status: { status: "failed", error: "spawn ENOENT" } }] },
  "/api/plugin": { data: [{ id: "opencode.vcs.git", source: { type: "builtin" }, features: { server: true }, state: { status: "active" } }] },
  "/api/skill": { data: [{ id: "opencode", name: "OpenCode", description: "Use this skill for OpenCode.", path: "skill://opencode/SKILL.md", content: "# long" }] },
};
const asked: string[] = [];
const host = {
  status: () => ({ running: true, binary: "/bin/opencode", error: null }),
  get: async <T,>(path: string) => { asked.push(path); return answers[path.split("?")[0]!] as T; },
};

describe("OpenCode extensions", () => {
  it("reads MCP servers, plugins and skills for the folder", async () => {
    expect(await readExtensions(host, "/repo x")).toEqual({
      mcp: [{ name: "demo", status: "disabled" }, { name: "gh", status: "failed", error: "spawn ENOENT" }],
      plugins: [{ id: "opencode.vcs.git", source: "builtin", status: "active" }],
      skills: [{ id: "opencode", name: "OpenCode", description: "Use this skill for OpenCode." }],
    });
    expect(asked[0]).toBe("/api/mcp?location%5Bdirectory%5D=%2Frepo%20x");
  });
  it("route needs admin and a full folder path", async () => {
    const routes = createKerrOpenCodeRoutes(host);
    const call = async (path: string, admin = true) => {
      let status = 0;
      const url = new URL(`http://x${path}`);
      await routes({ req: {}, res: {}, url, path: url.pathname, method: "GET", auth: { kind: "loopback", scopes: admin ? ["admin"] : [] }, json: (_r: unknown, s: number) => { status = s; } } as unknown as RouteContext);
      return status;
    };
    expect(await call("/api/kerr/opencode/extensions?cwd=/repo", false)).toBe(403);
    expect(await call("/api/kerr/opencode/extensions?cwd=rel")).toBe(400);
    expect(await call("/api/kerr/opencode/extensions?cwd=/repo")).toBe(200);
  });
});
