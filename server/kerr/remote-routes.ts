// Multi-route remote access & automatic failover helper:
// Orders candidate Kerr server routes by priority (local -> lan -> tailscale -> ssh -> tunnel),
// probes `/api/health` with bounded timeouts, and generates safe `kerr://pair` deep links.

export type RemoteRouteKind = "local" | "lan" | "tailscale" | "ssh" | "tunnel";

export type RemoteRoute = {
  id: string;
  kind: RemoteRouteKind;
  url: string;
  label?: string;
};

export type RouteProbeResult = {
  route: RemoteRoute;
  reachable: boolean;
  latencyMs: number | null;
  status: number | null;
  error?: string;
};

export const ROUTE_PRIORITY: Record<RemoteRouteKind, number> = {
  local: 0,
  lan: 1,
  tailscale: 2,
  ssh: 3,
  tunnel: 4,
};

/** Validates a candidate route URL: strictly http(s) with no embedded username/password. */
export function normalizeRouteUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** Deduplicates, validates, and sorts routes by deterministic priority (local -> lan -> tailscale -> ssh -> tunnel). */
export function sortRoutesByPriority(routes: RemoteRoute[]): RemoteRoute[] {
  const seen = new Set<string>();
  const clean: RemoteRoute[] = [];
  for (const r of routes) {
    const normalized = normalizeRouteUrl(r.url);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    clean.push({ ...r, url: normalized });
  }
  return clean.sort((a, b) => {
    const diff = ROUTE_PRIORITY[a.kind] - ROUTE_PRIORITY[b.kind];
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });
}

export type RouteFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** Probes candidate routes in parallel and returns the highest-priority healthy route (with full probe diagnostics). */
export async function selectBestRoute(
  routes: RemoteRoute[],
  options: { fetchImpl?: RouteFetch; timeoutMs?: number; healthPath?: string } = {},
): Promise<{ selected: RemoteRoute | null; results: RouteProbeResult[] }> {
  const ordered = sortRoutesByPriority(routes);
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = Math.max(200, Math.min(options.timeoutMs ?? 2500, 15_000));
  const healthPath = options.healthPath ?? "/api/health";

  const results = await Promise.all(
    ordered.map(async (route): Promise<RouteProbeResult> => {
      const started = Date.now();
      const target = `${route.url}${healthPath.startsWith("/") ? healthPath : `/${healthPath}`}`;
      try {
        const res = await fetchImpl(target, {
          method: "GET",
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
          redirect: "error",
        });
        await res.body?.cancel().catch(() => undefined);
        const latencyMs = Date.now() - started;
        return { route, reachable: res.ok, latencyMs, status: res.status };
      } catch (err) {
        return {
          route,
          reachable: false,
          latencyMs: null,
          status: null,
          error: err instanceof Error ? err.message : "unreachable",
        };
      }
    }),
  );

  // Pick the highest-priority reachable route (results preserve deterministic priority ordering).
  const winner = results.find((r) => r.reachable)?.route ?? null;
  return { selected: winner, results };
}

/** Builds a `kerr://pair` deep link encoding priority-ordered candidate routes and a short-lived pairing code. */
export function buildPairingDeepLink(input: {
  routes: RemoteRoute[];
  code: string;
  hostLabel?: string;
}): string {
  const ordered = sortRoutesByPriority(input.routes);
  const params = new URLSearchParams();
  if (input.hostLabel?.trim()) params.set("host", input.hostLabel.trim().slice(0, 64));
  params.set("code", input.code.trim());
  for (const r of ordered) {
    params.append("route", `${r.kind}:${r.url}`);
  }
  return `kerr://pair?${params.toString()}`;
}
