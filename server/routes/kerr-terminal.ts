// The Code tab terminal over HTTP. Admin scope only: a terminal is a shell on this computer, the same power the admin
// already has over sessions. The client long-polls output; one shell per open panel, closed with the panel or when idle.
import { isAbsolute } from "node:path";
import { createTerminals, type Terminals } from "../kerr/terminal.ts";
import { PASS, type RouteHandler } from "./pass.ts";

const ID = /^[0-9a-f-]{36}$/;
const MAX_WAIT_MS = 25_000;

/** A terminal GET held open until output arrives. It is a long poll, so workspace maintenance must not wait on it. */
export function isTerminalWait(method: string, url: URL): boolean {
  return method === "GET" && /^\/api\/kerr\/terminal\/[0-9a-f-]{36}$/.test(url.pathname) && url.searchParams.has("wait");
}

export function createKerrTerminalRoutes(terms: Terminals): RouteHandler {
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    if (path !== "/api/kerr/terminal" && !path.startsWith("/api/kerr/terminal/")) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "The terminal requires the admin scope" });
    if (path === "/api/kerr/terminal") {
      if (method !== "POST") return PASS;
      const cwd = (await readBody(req) as { cwd?: unknown } | null)?.cwd;
      if (typeof cwd !== "string" || !isAbsolute(cwd)) return json(res, 400, { error: "cwd must be a full folder path" });
      const opened = terms.open(cwd);
      return opened.ok ? json(res, 200, { id: opened.id }) : json(res, 400, { error: opened.error });
    }
    const [, , , , id, action] = path.split("/");
    if (!id || !ID.test(id)) return json(res, 400, { error: "bad terminal id" });
    if (method === "GET" && !action) {
      const since = Math.max(0, Number(url.searchParams.get("since")) || 0);
      const waitMs = Math.min(MAX_WAIT_MS, Math.max(0, Number(url.searchParams.get("wait")) || 0));
      let out;
      if (waitMs > 0) {
        const gone = new AbortController();
        res.once("close", () => gone.abort());
        out = await terms.wait(id, since, waitMs, gone.signal);
        if (res.writableEnded || res.destroyed) return;
      } else out = terms.read(id, since);
      return out ? json(res, 200, out) : json(res, 404, { error: "That terminal is closed" });
    }
    if (method === "POST" && action === "input") {
      const text = (await readBody(req) as { text?: unknown } | null)?.text;
      if (typeof text !== "string" || text.length > 8000) return json(res, 400, { error: "text is required" });
      return terms.input(id, text) ? json(res, 200, { ok: true }) : json(res, 409, { error: "That terminal has exited" });
    }
    if (method === "DELETE" && !action) return json(res, terms.close(id) ? 200 : 404, { ok: true });
    return PASS;
  };
}

const shared = createTerminals();
process.once("exit", () => shared.closeAll());
export const kerrTerminalRoutes: RouteHandler = createKerrTerminalRoutes(shared);
