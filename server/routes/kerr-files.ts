// The Code tab's files pane over HTTP. Admin scope only, like the terminal: the admin can already run any command in a
// session folder. Paths stay inside the folder (server/kerr/files.ts).
import { isAbsolute } from "node:path";
import { listDir, readText, writeText } from "../kerr/files.ts";
import { runCommand } from "../kerr/run-command.ts";
import { PASS, type RouteHandler } from "./pass.ts";

export const kerrFilesRoutes: RouteHandler = async ({ req, res, url, path, method, auth, json, readBody }) => {
  if (path !== "/api/kerr/files" && path !== "/api/kerr/files/read" && path !== "/api/kerr/files/write" && path !== "/api/kerr/run") return PASS;
  if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Files require the admin scope" });
  const fail = (out: { error: string; status?: number }) => json(res, out.status ?? 400, { error: out.error });
  if (method === "GET") {
    const cwd = url.searchParams.get("cwd") ?? "";
    if (!isAbsolute(cwd)) return json(res, 400, { error: "cwd must be a full folder path" });
    if (path === "/api/kerr/files") {
      const out = listDir(cwd, url.searchParams.get("dir") ?? "");
      return out.ok ? json(res, 200, { entries: out.entries }) : fail(out);
    }
    if (path === "/api/kerr/files/read") {
      const out = readText(cwd, url.searchParams.get("path") ?? "");
      return out.ok ? json(res, 200, { text: out.text }) : fail(out);
    }
    return PASS;
  }
  // The composer's `!command`, run once in the session folder (Claude Code's bash mode).
  if (method === "POST" && path === "/api/kerr/run") {
    const body = (await readBody(req)) as { cwd?: unknown; command?: unknown } | null;
    if (typeof body?.cwd !== "string" || !isAbsolute(body.cwd) || typeof body.command !== "string" || !body.command.trim() || body.command.length > 4000) {
      return json(res, 400, { error: "cwd and command are required" });
    }
    try { return json(res, 200, await runCommand(body.cwd, body.command)); } catch (e) { return json(res, 400, { error: (e as Error).message }); }
  }
  if (method === "PUT" && path === "/api/kerr/files/write") {
    const body = (await readBody(req)) as { cwd?: unknown; path?: unknown; text?: unknown; base?: unknown } | null;
    if (typeof body?.cwd !== "string" || !isAbsolute(body.cwd) || typeof body.path !== "string" || !body.path || typeof body.text !== "string" || (body.base !== null && typeof body.base !== "string")) {
      return json(res, 400, { error: "cwd, path, text and base are required" });
    }
    const out = writeText(body.cwd, body.path, body.text, body.base as string | null);
    return out.ok ? json(res, 200, { ok: true }) : fail(out);
  }
  return PASS;
};
