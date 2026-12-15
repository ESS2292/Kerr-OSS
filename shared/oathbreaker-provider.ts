/** Oathbreaker (oathbreaker.ai): prepaid, OpenAI-compatible, keys start `ob_sk_`. GET /models answers without a key. */
export const OATHBREAKER_ENDPOINT = { name: "Oathbreaker", url: "https://oathbreaker.ai/v1" } as const;

/** From GET https://oathbreaker.ai/v1/models, checked 2026-12-04; the flagship first. `context` is its context_length. */
export const OATHBREAKER_MODEL_LIMITS = [
  { id: "oathbreaker-glm-5.3", context: 131_072 },
  { id: "oathbreaker-glm-5.3-flash", context: 131_072 },
  { id: "oathbreaker-kimi-k3.1-pro", context: 524_288 },
  { id: "oathbreaker-deepseek-v4.1-flash", context: 65_536 },
  { id: "oathbreaker-deepseek-v4.1-flash-fast", context: 65_536 },
] as const;

export const OATHBREAKER_MODELS = OATHBREAKER_MODEL_LIMITS.map((model) => model.id);

/** The output cap https://oathbreaker.ai/agents gives OpenCode. */
export const OATHBREAKER_OUTPUT = 32_768;

export function isOathbreakerOrigin(url: string): boolean {
  try {
    return new URL(url).origin === "https://oathbreaker.ai";
  } catch {
    return false;
  }
}
