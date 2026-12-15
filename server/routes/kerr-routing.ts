// Unified server-owned routing decision endpoint for BOTH desktop (AskBox) and mobile (PhoneApp).
// Uses the exact same server-persisted AgentOutcomeMap, live billing policy, provider sign-in/quota
// status, and shared scoring algorithm from shared/routing.ts.
import {
  evaluateRoutingDecision,
  type BillingMode,
  type RoutableCandidate,
  type RoutingPlanRate,
  type RoutingSpeedSample,
} from "../../shared/routing.ts";
import { readAgentOutcomes } from "../kerr/agent-outcomes.ts";
import { readSettings } from "../kerr/settings.ts";
import { PASS, type RouteHandler } from "./pass.ts";

export const KERR_ROUTE_PATH = "/api/kerr/route";

export interface KerrRoutingDeps {
  dataDir: string;
  candidates(): RoutableCandidate[];
  billing?(): BillingMode;
}

export function createKerrRoutingRoutes(deps: KerrRoutingDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== KERR_ROUTE_PATH) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Routing requires the admin scope" });
    if (method !== "POST") return json(res, 405, { error: "Use POST." });

    let raw: unknown;
    try { raw = await readBody(req, 65_536); } catch { return json(res, 400, { error: "Send a routing request object." }); }
    const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const text = typeof body.text === "string" ? body.text.trim().slice(0, 8000) : "";
    if (!text) return json(res, 400, { error: "text is required" });

    const billing: BillingMode = deps.billing ? deps.billing() : readSettings(deps.dataDir).billing;
    const outcomes = readAgentOutcomes(deps.dataDir);
    const speeds = body.speeds && typeof body.speeds === "object" && !Array.isArray(body.speeds)
      ? body.speeds as Record<string, RoutingSpeedSample>
      : undefined;
    const planRates = Array.isArray(body.planRates) ? body.planRates as RoutingPlanRate[] : undefined;
    const requiredTools = Array.isArray(body.requiredTools)
      ? body.requiredTools.filter((t): t is string => typeof t === "string" && t.trim().length > 0).slice(0, 20)
      : undefined;
    const requiredApproval = typeof body.requiredApproval === "string" && body.requiredApproval.trim()
      ? body.requiredApproval.trim().slice(0, 40)
      : undefined;

    const candidates = deps.candidates();
    const decision = evaluateRoutingDecision({
      text,
      candidates,
      speeds,
      outcomes,
      planRates,
      billing,
      requiredTools,
      requiredApproval,
    });

    res.setHeader("cache-control", "no-store");
    return json(res, 200, {
      decision,
      outcomes,
      billing,
      source: "server",
    });
  };
}
