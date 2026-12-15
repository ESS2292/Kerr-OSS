import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OATHBREAKER_ENDPOINT, OATHBREAKER_MODEL_LIMITS, OATHBREAKER_OUTPUT } from "../shared/oathbreaker-provider.ts";
import { opencodeConfigDir } from "./drivers/acp/opencode-go.ts";
import { OPENAI_COMPATIBLE_NPM } from "./model-catalog/presets.ts";

export type OathbreakerKeyCheck = "ok" | "refused" | "unreachable";

/** GET /models answers without a key, so only /account/balance proves one (https://oathbreaker.ai/docs). */
export async function checkOathbreakerKey(key: string, timeoutMs = 10_000): Promise<OathbreakerKeyCheck> {
  try {
    const response = await fetch(`${OATHBREAKER_ENDPOINT.url}/account/balance`, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    await response.body?.cancel().catch(() => {});
    if (response.ok) return "ok";
    return response.status === 401 || response.status === 403 ? "refused" : "unreachable";
  } catch {
    return "unreachable";
  }
}

const PROVIDER_KEY = "oathbreaker";

type JsonObject = Record<string, unknown>;
const objectOr = (value: unknown): JsonObject =>
  value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};

/** Adds (key given) or removes (null) Oathbreaker in OpenCode's global config, so the Code tab lists its models.
 * The block follows https://oathbreaker.ai/agents. It carries the key, so the file is kept to its owner (0600). */
export function syncOpenCodeOathbreaker(key: string | null, env: Record<string, string | undefined> = process.env): void {
  const dir = opencodeConfigDir(env);
  const path = join(dir, "opencode.json");
  let config: JsonObject = { $schema: "https://opencode.ai/config.json" };
  if (existsSync(path)) {
    try {
      config = objectOr(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      // A file OpenCode cannot read either: leave it for the person rather than overwrite it.
      return;
    }
  } else if (key === null) {
    return;
  }
  const providers = objectOr(config.provider);
  if (key === null) {
    if (!Object.hasOwn(providers, PROVIDER_KEY)) return;
    delete providers[PROVIDER_KEY];
  } else {
    providers[PROVIDER_KEY] = {
      name: OATHBREAKER_ENDPOINT.name,
      npm: OPENAI_COMPATIBLE_NPM,
      options: { baseURL: OATHBREAKER_ENDPOINT.url, apiKey: key },
      models: Object.fromEntries(OATHBREAKER_MODEL_LIMITS.map(({ id, context }) => [id, {
        name: id,
        tool_call: true,
        limit: { context, output: OATHBREAKER_OUTPUT },
      }])),
    };
  }
  config.provider = providers;
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {}
}
