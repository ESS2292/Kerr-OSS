// Code tab projects over HTTP. Admin scope only. The client passes the folders its sessions run in (`cwd`, repeated),
// which it already sees; Kerr adds its saved list, reads branch and dirty state, and returns them sorted.
import { DATA_DIR } from "../config.ts";
import { isAbsolute } from "node:path";
import { addProject, createScratchWorkspace, listProjectFiles, listProjects, removeProject } from "../kerr/projects.ts";
import { readKerrProjectConfig } from "../kerr/kerr-json.ts";
import { markCodeThreads, readCodeThreads, seedCodeThreads, worktreeRoot } from "../kerr/code-threads.ts";
import { createSessionWorktree, describeWorktrees, removeSessionWorktree } from "../kerr/worktrees.ts";
import { readRules, writeRules } from "../kerr/project-rules.ts";
import { PASS, type RouteHandler } from "./pass.ts";

export function createKerrProjectRoutes(dataDir: string): RouteHandler {
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    if (
      path !== "/api/kerr/projects" &&
      path !== "/api/kerr/projects/files" &&
      path !== "/api/kerr/projects/config" &&
      path !== "/api/kerr/projects/scratch" &&
      path !== "/api/kerr/worktrees" &&
      path !== "/api/kerr/rules" &&
      path !== "/api/kerr/code-threads"
    ) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Projects require the admin scope" });
    // Which sessions the Code tab lists: started there or promoted from Agents. Agent chats never become projects alone.
    if (path === "/api/kerr/code-threads") {
      if (method === "GET") return json(res, 200, { ...readCodeThreads(dataDir), worktreeRoot: worktreeRoot(dataDir) });
      if (method !== "POST") return PASS;
      const body = (await readBody(req)) as { threadIds?: unknown; seed?: unknown; project?: unknown } | null;
      const ids = body?.threadIds ?? [];
      if (!Array.isArray(ids) || !ids.every((t) => typeof t === "string")) return json(res, 400, { error: "threadIds must be a list of thread ids" });
      if (Array.isArray(body?.seed)) {
        const seed = (body!.seed as unknown[]).flatMap((s) => {
          const e = s as { threadId?: unknown; cwd?: unknown };
          return typeof e?.threadId === "string" ? [{ threadId: e.threadId, cwd: typeof e.cwd === "string" ? e.cwd : null }] : [];
        });
        seedCodeThreads(dataDir, seed);
      }
      if (typeof body?.project === "string" && body.project.trim()) {
        const added = addProject(dataDir, body.project.trim());
        if (!added.ok) return json(res, 400, { error: added.error });
      }
      const state = ids.length ? markCodeThreads(dataDir, ids as string[]) : readCodeThreads(dataDir);
      return json(res, 200, { ...state, worktreeRoot: worktreeRoot(dataDir) });
    }
    if (path === "/api/kerr/rules") {
      if (method === "GET") {
        const cwd = url.searchParams.get("cwd") ?? "";
        if (!isAbsolute(cwd)) return json(res, 400, { error: "cwd must be a full folder path" });
        const rules = readRules(cwd);
        return rules ? json(res, 200, { rules }) : json(res, 404, { error: "That folder does not exist" });
      }
      if (method !== "PUT") return PASS;
      const body = (await readBody(req)) as { cwd?: unknown; text?: unknown } | null;
      if (typeof body?.cwd !== "string" || !isAbsolute(body.cwd) || typeof body.text !== "string") return json(res, 400, { error: "cwd and text are required" });
      const out = writeRules(body.cwd, body.text);
      return out.ok ? json(res, 200, { rules: out.rules }) : json(res, 400, { error: out.reason });
    }
    if (path === "/api/kerr/worktrees") {
      if (method === "GET") return json(res, 200, { worktrees: await describeWorktrees(dataDir) });
      if (method !== "POST" && method !== "DELETE") return PASS;
      const body = (await readBody(req)) as { repo?: unknown; title?: unknown; path?: unknown; force?: unknown } | null;
      if (method === "POST") {
        if (typeof body?.repo !== "string" || !isAbsolute(body.repo)) return json(res, 400, { error: "repo must be a full folder path" });
        const made = await createSessionWorktree(dataDir, body.repo, typeof body.title === "string" ? body.title : "session");
        return json(res, made.ok ? 200 : 409, made);
      }
      if (typeof body?.path !== "string") return json(res, 400, { error: "path is required" });
      const removed = await removeSessionWorktree(dataDir, body.path, { force: body.force === true });
      return json(res, removed.ok ? 200 : 409, removed);
    }
    if (path === "/api/kerr/projects/config") {
      if (method !== "GET") return PASS;
      const cwd = url.searchParams.get("cwd") ?? "";
      if (!isAbsolute(cwd)) return json(res, 400, { error: "cwd must be a full folder path" });
      return json(res, 200, readKerrProjectConfig(cwd));
    }
    if (path === "/api/kerr/projects/scratch") {
      if (method !== "POST") return PASS;
      const body = (await readBody(req)) as { label?: unknown } | null;
      const label = typeof body?.label === "string" ? body.label : undefined;
      return json(res, 200, createScratchWorkspace(dataDir, label));
    }
    if (path === "/api/kerr/projects/files") {
      const folder = url.searchParams.get("path") ?? "";
      if (method !== "GET") return PASS;
      if (!isAbsolute(folder)) return json(res, 400, { error: "path must be a full folder path" });
      return json(res, 200, { files: await listProjectFiles(folder) });
    }
    if (method === "GET") {
      const cwds = url.searchParams.getAll("cwd").slice(0, 200);
      return json(res, 200, { projects: await listProjects(dataDir, cwds) });
    }
    if (method !== "POST" && method !== "DELETE") return PASS;
    const body = await readBody(req);
    const target = (body as { path?: unknown } | null)?.path;
    if (typeof target !== "string" || !target.trim()) return json(res, 400, { error: "path is required" });
    if (method === "DELETE") {
      removeProject(dataDir, target.trim());
      return json(res, 200, { ok: true });
    }
    const added = addProject(dataDir, target.trim());
    return json(res, added.ok ? 200 : 400, added.ok ? { ok: true } : { error: added.error });
  };
}

export const kerrProjectRoutes: RouteHandler = (ctx) => createKerrProjectRoutes(DATA_DIR)(ctx);
