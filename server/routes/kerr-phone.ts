// Kerr Phone Connect HTTP routes (/api/kerr/phone/*).
// Admin/owner-only: controls the local cloudflared tunnel (quick or persistent named) & auto-start settings.
import type { KerrPhoneBridge, PhoneBridgeConfigPatch } from "../kerr/phone-bridge.ts";
import { ownerOrAdmin } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./pass.ts";

export interface KerrPhoneRouteDeps {
  bridge: Pick<KerrPhoneBridge, "status" | "start" | "stop"> & Partial<Pick<KerrPhoneBridge, "updateConfig">>;
  disabled?: () => string | null;
}

export function createKerrPhoneRoutes(deps: KerrPhoneRouteDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (!path.startsWith("/api/kerr/phone/")) return PASS;
    if (!ownerOrAdmin(auth)) {
      return json(res, 403, { error: "Kerr phone bridge controls require admin access." });
    }
    const disabledReason = deps.disabled?.() ?? null;
    if (disabledReason && (method === "POST" || method === "PATCH")) {
      return json(res, 403, { error: disabledReason });
    }

    if (method === "GET" && path === "/api/kerr/phone/status") {
      return json(res, 200, deps.bridge.status());
    }
    if (method === "POST" && path === "/api/kerr/phone/start") {
      const status = await deps.bridge.start();
      return json(res, status.state === "live" ? 200 : 503, status);
    }
    if (method === "POST" && path === "/api/kerr/phone/stop") {
      const status = deps.bridge.stop();
      return json(res, 200, status);
    }
    if (method === "PATCH" && path === "/api/kerr/phone/config" && deps.bridge.updateConfig) {
      const body = (await readBody(req)) as PhoneBridgeConfigPatch | null;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return json(res, 400, { error: "JSON object required." });
      }
      try {
        return json(res, 200, deps.bridge.updateConfig({
          ...(typeof body.autoStart === "boolean" ? { autoStart: body.autoStart } : {}),
          ...(typeof body.namedToken === "string" ? { namedToken: body.namedToken } : {}),
          ...(typeof body.namedUrl === "string" ? { namedUrl: body.namedUrl } : {}),
        }));
      } catch (error) {
        return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    return json(res, 404, { error: `no route: ${method} ${path}` });
  };
}
