// HTTP routes for Kerr's automatic MausBot & OpenCode upstream upgrade checker (/api/kerr/upstream-upgrades/*).
import type { UpstreamUpgradeChecker } from "../kerr/upstream-upgrades.ts";
import { ownerOrAdmin } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./pass.ts";

export interface KerrUpgradesRouteDeps {
  checker: UpstreamUpgradeChecker;
}

export function createKerrUpgradeRoutes(deps: KerrUpgradesRouteDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (!path.startsWith("/api/kerr/upstream-upgrades")) return PASS;
    if (!ownerOrAdmin(auth)) {
      return json(res, 403, { error: "Upgrade checker controls require admin access." });
    }

    if (method === "GET" && path === "/api/kerr/upstream-upgrades") {
      const current = deps.checker.status();
      if (current.checkedAt === null) {
        return json(res, 200, await deps.checker.check({ force: false }));
      }
      return json(res, 200, current);
    }

    if (method === "POST" && path === "/api/kerr/upstream-upgrades/check") {
      return json(res, 200, await deps.checker.check({ force: true }));
    }

    if (method === "POST" && path === "/api/kerr/upstream-upgrades/ack") {
      const body = (await readBody(req)) as { sha?: unknown } | null;
      if (typeof body?.sha !== "string" || !body.sha.trim()) {
        return json(res, 400, { error: "A commit SHA is required." });
      }
      try {
        return json(res, 200, deps.checker.acknowledgeMausBot(body.sha));
      } catch (error) {
        return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }

    return json(res, 404, { error: `no route: ${method} ${path}` });
  };
}
