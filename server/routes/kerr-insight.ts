// Kerr's read-only git readings over HTTP (server/kerr/insight.ts): the branch map, the repo atlas and the day recap.
// Admin scope only, like the rest of Kerr's git. Atlas and branches are cached half a minute per folder.
import { isAbsolute } from "node:path";
import { branchGraph, dayStats, repoAtlas } from "../kerr/insight.ts";
import { PASS, type RouteHandler } from "./pass.ts";

const TTL = 30_000;

export function createKerrInsightRoutes(now: () => number = Date.now): RouteHandler {
  const cache = new Map<string, { at: number; value: unknown }>();
  const cached = async (key: string, read: () => Promise<unknown>) => {
    const hit = cache.get(key);
    if (hit && now() - hit.at < TTL) return hit.value;
    const value = await read();
    cache.set(key, { at: now(), value });
    if (cache.size > 64) cache.delete(cache.keys().next().value!);
    return value;
  };
  return async ({ res, url, path, method, auth, json }) => {
    if (!path.startsWith("/api/kerr/insight/") || method !== "GET") return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Kerr's git readings require the admin scope" });
    const cwd = url.searchParams.get("cwd") ?? "";
    if (!isAbsolute(cwd)) return json(res, 400, { error: "cwd must be a full folder path" });
    if (path === "/api/kerr/insight/branches") {
      const graph = await cached(`b:${cwd}`, () => branchGraph(cwd));
      return graph ? json(res, 200, graph) : json(res, 409, { error: "Not a git repository" });
    }
    if (path === "/api/kerr/insight/atlas") {
      const folders = await cached(`a:${cwd}`, () => repoAtlas(cwd));
      return folders ? json(res, 200, { folders }) : json(res, 409, { error: "Not a git repository" });
    }
    if (path === "/api/kerr/insight/day") {
      const since = url.searchParams.get("since") ?? "midnight";
      if (!/^[\w:. -]{1,40}$/.test(since)) return json(res, 400, { error: "Bad since" });
      const stats = await cached(`d:${cwd}:${since}`, () => dayStats(cwd, since));
      return stats ? json(res, 200, stats) : json(res, 409, { error: "Not a git repository" });
    }
    return PASS;
  };
}

export const kerrInsightRoutes: RouteHandler = createKerrInsightRoutes();
