// Opt-in niche signals for Kerr's Brain. Nothing scans until the person asks;
// the source module caches results and only returns public http(s) links.
import { getSignals } from "../kerr/signals.ts";
import { PASS, type RouteHandler } from "./pass.ts";

export const kerrSignalRoutes: RouteHandler = async ({ res, url, path, method, auth, json }) => {
  if (path !== "/api/kerr/signals") return PASS;
  if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Signal radar requires the admin scope" });
  if (method !== "GET") return PASS;
  const query = (url.searchParams.get("q") ?? "").slice(0, 200);
  const scan = await getSignals(query);
  return json(res, 200, scan);
};
