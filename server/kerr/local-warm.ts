// Loads the room's local models into memory while the person is still typing, so a local model's first answer does not
// wait 20 to 35 s for Ollama to load it (measured on Emilio's PC). Best effort: a failure changes nothing.
import type { ChatMember } from "./engines.ts";

const LOCAL = "ollama::";
const WARM_COOLDOWN_MS = 5 * 60_000;
const recentWarms = new Map<string, number>();

export function ollamaHost(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.OLLAMA_HOST?.trim();
  if (!raw) return "http://127.0.0.1:11434";
  const withScheme = /^https?:\/\//.test(raw) ? raw : `http://${raw}`;
  return withScheme.replace(/\/+$/, "").replace("0.0.0.0", "127.0.0.1");
}

export async function warmLocalModels(
  members: readonly ChatMember[],
  o: { fetcher?: (url: string, init?: RequestInit) => Promise<Response>; host?: string } = {},
): Promise<string[]> {
  const fetcher = o.fetcher ?? fetch;
  const host = o.host ?? ollamaHost();
  const useCache = !o.fetcher;
  const now = Date.now();
  const models = [...new Set(members.filter((m) => m.model.startsWith(LOCAL)).map((m) => m.model.slice(LOCAL.length)).filter(Boolean))];
  const toWarm = useCache ? models.filter((m) => now - (recentWarms.get(`${host}::${m}`) ?? 0) >= WARM_COOLDOWN_MS) : models;
  if (!toWarm.length) return [];
  const results = await Promise.all(toWarm.map(async (model) => {
    try {
      // An empty prompt only loads the model; keep_alive keeps it loaded through the question.
      const r = await fetcher(`${host}/api/generate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, keep_alive: "15m" }), signal: AbortSignal.timeout(60_000) });
      if (r.ok) {
        if (useCache) recentWarms.set(`${host}::${model}`, Date.now());
        return model;
      }
    } catch { /* Ollama not running: the question still runs, the model just loads on its first answer. */ }
    return null;
  }));
  return results.filter((m): m is string => m !== null);
}
