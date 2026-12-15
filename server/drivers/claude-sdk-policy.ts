// Anthropic Claude Agent SDK authentication compliance policy.
//
// Anthropic's official Legal & Compliance guidance separates direct end-user use of the unmodified
// native `claude` CLI from third-party products invoking the Claude Agent SDK
// (`@anthropic-ai/claude-agent-sdk`). Third-party Agent SDK integrations must authenticate via
// Anthropic API keys, supported cloud inference providers (Amazon Bedrock, Google Vertex AI,
// Microsoft Foundry), a configured custom/local endpoint, or an enterprise `apiKeyHelper` — not by
// routing product turns through consumer claude.ai OAuth / subscription tokens.

export const CLAUDE_CONSUMER_OAUTH_ENV_KEYS = [
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
  "CLAUDE_CODE_OAUTH_SCOPES",
  "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
] as const;

export type ClaudeSdkAuthRoute =
  | "api-key"
  | "bedrock"
  | "vertex"
  | "foundry"
  | "custom-gateway"
  | "local-inject"
  | "api-key-helper"
  | "unsupported-consumer-oauth";

export const CLAUDE_SDK_UNSUPPORTED_OAUTH_ERROR =
  "Claude Agent SDK requires an Anthropic API key (ANTHROPIC_API_KEY), a supported cloud provider " +
  "(Amazon Bedrock, Google Vertex AI, or Microsoft Foundry), a configured custom/local endpoint, or " +
  "an apiKeyHelper. Consumer claude.ai subscription OAuth routing through the Agent SDK is disabled " +
  "by default for Anthropic policy compliance.";

function nonEmpty(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/** Case-insensitively strips consumer Claude Code OAuth env vars so they cannot be forwarded into SDK turns. */
export function stripConsumerOAuthEnv(env: Record<string, string | undefined>): void {
  const blocked = new Set(CLAUDE_CONSUMER_OAUTH_ENV_KEYS.map((key) => key.toUpperCase()));
  for (const key of Object.keys(env)) {
    if (blocked.has(key.toUpperCase())) delete env[key];
  }
}

export function resolveClaudeSdkAuthRoute(input: {
  env: NodeJS.ProcessEnv;
  config?: { bedrock?: boolean; managed?: boolean };
  localInjected?: boolean;
  apiKeyHelper?: string;
}): ClaudeSdkAuthRoute {
  if (input.localInjected === true) return "local-inject";
  if (input.config?.bedrock === true || input.env.CLAUDE_CODE_USE_BEDROCK === "1") return "bedrock";
  if (input.env.CLAUDE_CODE_USE_VERTEX === "1") return "vertex";
  if (input.env.CLAUDE_CODE_USE_FOUNDRY === "1") return "foundry";
  if (nonEmpty(input.env.ANTHROPIC_API_KEY)) return "api-key";
  if (nonEmpty(input.env.ANTHROPIC_BASE_URL) && nonEmpty(input.env.ANTHROPIC_AUTH_TOKEN)) return "custom-gateway";
  if (nonEmpty(input.apiKeyHelper)) return "api-key-helper";
  return "unsupported-consumer-oauth";
}

/** Returns null when the Agent SDK route uses a supported authentication method; otherwise a fail-closed refusal message. */
export function claudeSdkAuthViolation(input: {
  env: NodeJS.ProcessEnv;
  config?: { bedrock?: boolean; managed?: boolean };
  localInjected?: boolean;
  apiKeyHelper?: string;
}): string | null {
  return resolveClaudeSdkAuthRoute(input) === "unsupported-consumer-oauth"
    ? CLAUDE_SDK_UNSUPPORTED_OAUTH_ERROR
    : null;
}
