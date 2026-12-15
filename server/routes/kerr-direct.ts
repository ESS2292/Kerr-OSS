// Settings › AI › Ollama and Z.ai (Emilio, 2026-12-01): Kerr talks to the local Ollama and to Z.ai's GLM Coding Plan
// directly over HTTP, with no agent CLI (Hermes, Codex, OpenCode) in between. Admin scope only.
// GET  /api/kerr/direct                   what is there: Ollama's models, which is loaded, each one's working context,
//                                         and Kerr's direct engine for Ollama and for Z.ai, when connected.
// POST /api/kerr/direct/test              one tiny real answer through a connection, timed.
// POST /api/kerr/direct/ollama/context    a 16k-context copy of a model (Ollama's OpenAI routes cannot set num_ctx).
import { findOllama, ollamaOrigin, onOllamaPort } from "../drivers/ollama.ts";
import { kerrEngines, textCall, type KerrEngines } from "../kerr/engines.ts";
import type { OllamaStatus } from "../../shared/local-model.ts";
import { PASS, type RouteHandler } from "./pass.ts";

const ZAI_CODING = ["https://api.z.ai/api/coding/paas/v4", "https://open.bigmodel.cn/api/coding/paas/v4"];
/** Ollama's context when a model sets none and the request cannot (its /v1 routes), as measured on Emilio's PC. */
const OLLAMA_DEFAULT_CTX = 4096;
const WORKING_CTX = 16_384;
const MODEL_NAME = /^[\w.-]+(?:\/[\w.-]+)*(?::[\w.-]+)?$/;

type Deps = { find: () => Promise<OllamaStatus>; fetcher: typeof fetch };
type Saved = { driver?: string; config?: unknown };
const urlOf = (c: Saved | undefined) => String((c?.config as { url?: unknown } | undefined)?.url ?? "").replace(/\/+$/, "");
const isOllama = (c: Saved | undefined) => c?.driver === "openai-compat"
  && ((c.config as { catalog?: unknown } | undefined)?.catalog === "ollama" || onOllamaPort(urlOf(c)));
const isZai = (c: Saved | undefined) => c?.driver === "openai-compat" && ZAI_CODING.includes(urlOf(c));

function find(engines: KerrEngines, test: (c: Saved | undefined) => boolean) {
  return engines.instances().find((i) => test(engines.configOf?.(i.instanceId)));
}

/** The context a model really works with through /v1: its own num_ctx, else Ollama's default; and what it could take. */
function contextOf(show: unknown): { ctx: number; max: number | null } {
  const s = (show ?? {}) as { parameters?: unknown; model_info?: Record<string, unknown> };
  const set = /(?:^|\n)\s*num_ctx\s+(\d+)/.exec(typeof s.parameters === "string" ? s.parameters : "")?.[1];
  const max = Object.entries(s.model_info ?? {}).find(([k]) => k.endsWith(".context_length"))?.[1];
  return { ctx: set ? Number(set) : OLLAMA_DEFAULT_CTX, max: typeof max === "number" ? max : null };
}

export function createKerrDirectRoutes(engines: () => KerrEngines | null, deps: Deps = { find: () => findOllama([], { capabilities: true }), fetcher: fetch }): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/kerr/direct" && !path.startsWith("/api/kerr/direct/")) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Connections need the admin scope" });
    const e = engines();

    if (path === "/api/kerr/direct" && method === "GET") {
      const status = await deps.find();
      const origin = status.url;
      const ask = (p: string, body?: unknown) => deps.fetcher(`${origin}${p}`, { method: body ? "POST" : "GET", ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(3000) })
        .then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const ready = status.state === "ready";
      const [ps, shows] = await Promise.all([
        ready ? ask("/api/ps") : null,
        ready ? Promise.all(status.models.map((m) => ask("/api/show", { model: m.name }).then((show) => [m.name, contextOf(show)] as const))) : [],
      ]);
      const loaded = ((ps as { models?: { name?: string }[] } | null)?.models ?? []).map((m) => m.name).filter((n): n is string => Boolean(n));
      const ollama = e ? find(e, isOllama) : undefined;
      const zai = e ? find(e, isZai) : undefined;
      return json(res, 200, {
        ollama: { status, loaded, contexts: Object.fromEntries(shows), instanceId: ollama?.instanceId ?? null },
        zai: zai ? { instanceId: zai.instanceId, models: (zai.models.options ?? []).map((o) => o.id) } : { instanceId: null },
      });
    }

    if (path === "/api/kerr/direct/test" && method === "POST") {
      const body = (await readBody(req)) as { instanceId?: unknown; model?: unknown } | null;
      if (typeof body?.instanceId !== "string" || typeof body.model !== "string") return json(res, 400, { error: "instanceId and model are required" });
      const call = e ? textCall(e, { instanceId: body.instanceId, model: body.model, label: "", engine: "", direct: true }) : null;
      if (!call) return json(res, 404, { error: "No such connection" });
      const started = Date.now();
      try {
        const text = await call("Reply with exactly: OK", { signal: AbortSignal.timeout(90_000), timeoutMs: 90_000, onUsage: () => undefined });
        return json(res, 200, { ok: true, ms: Date.now() - started, text: text.trim().slice(0, 200) });
      } catch (failure) {
        return json(res, 200, { ok: false, ms: Date.now() - started, error: failure instanceof Error ? failure.message : String(failure) });
      }
    }

    if (path === "/api/kerr/direct/ollama/context" && method === "POST") {
      const body = (await readBody(req)) as { model?: unknown } | null;
      const from = typeof body?.model === "string" ? body.model.trim() : "";
      if (!MODEL_NAME.test(from)) return json(res, 400, { error: "That is not an Ollama model name" });
      const model = from.endsWith("-16k") ? from : `${from.replace(/:latest$/, "")}-16k`;
      const status = await deps.find();
      const made = await deps.fetcher(`${ollamaOrigin(status.url)}/api/create`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, from, parameters: { num_ctx: WORKING_CTX } }), signal: AbortSignal.timeout(120_000),
      }).then((r) => r.ok, () => false);
      return made ? json(res, 200, { ok: true, model }) : json(res, 502, { error: `Ollama could not make ${model}` });
    }
    return PASS;
  };
}

export const kerrDirectRoutes: RouteHandler = createKerrDirectRoutes(kerrEngines);
