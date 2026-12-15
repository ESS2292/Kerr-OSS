// Kerr's work-while-you're-away layer over HTTP (server/kerr/ops.ts). Admin scope only, like git and the terminal.
import { isAbsolute } from "node:path";
import { DATA_DIR } from "../config.ts";
import { githubToken } from "../github/token.ts";
import type { GithubDeps } from "../kerr/git-actions.ts";
import { checksFor, ciState, mergeWorktree, openIssues, readStore, STORES, writeStore, type StoreName } from "../kerr/ops.ts";
import { PASS, type RouteHandler } from "./pass.ts";

export function createKerrOpsRoutes(deps: { dataDir: () => string; github: GithubDeps }): RouteHandler {
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    if (!path.startsWith("/api/kerr/ops/")) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Kerr's work queue requires the admin scope" });

    if (path === "/api/kerr/ops/bundle" && method === "GET") {
      const stores: Record<string, unknown> = {};
      for (const name of STORES) stores[name] = readStore(deps.dataDir(), name);
      return json(res, 200, { stores });
    }

    if (path === "/api/kerr/ops/store") {
      const name = url.searchParams.get("name") as StoreName;
      if (!STORES.includes(name)) return json(res, 400, { error: "Unknown store" });
      if (method === "GET") return json(res, 200, { value: readStore(deps.dataDir(), name) });
      if (method !== "PUT") return PASS;
      const body = (await readBody(req)) as { value?: unknown } | null;
      const out = writeStore(deps.dataDir(), name, body?.value ?? null);
      return out.ok ? json(res, 200, { ok: true }) : json(res, 413, { error: out.error });
    }

    const cwd = method === "GET" ? url.searchParams.get("cwd") ?? "" : String(((await readBody(req)) as { cwd?: unknown } | null)?.cwd ?? "");
    if (!isAbsolute(cwd)) return json(res, 400, { error: "cwd must be a full folder path" });
    if (method === "GET" && path === "/api/kerr/ops/checks") return json(res, 200, { checks: checksFor(cwd) });
    if (method === "GET" && path === "/api/kerr/ops/issues") { const out = await openIssues(cwd, deps.github); return out.ok ? json(res, 200, out) : json(res, 409, out); }
    if (method === "GET" && path === "/api/kerr/ops/ci") { const out = await ciState(cwd, deps.github); return out.ok ? json(res, 200, out) : json(res, 409, out); }
    if (method === "POST" && path === "/api/kerr/ops/merge") return json(res, 200, await mergeWorktree(cwd));
    return PASS;
  };
}

export const kerrOpsRoutes: RouteHandler = createKerrOpsRoutes({ dataDir: () => DATA_DIR, github: { token: () => githubToken(), fetch: (input, init) => fetch(input, init) } });
