import { describe, expect, it } from "vitest";
import type { ModelCatalog } from "../../contracts.ts";
import { claudeSubscriptionInOpenCode, withoutClaudeSubscription } from "./opencode-go.ts";

// A home with no stored files, so only OPENCODE_AUTH_CONTENT counts.
const base = { HOME: "Z:/no-such-home", USERPROFILE: "Z:/no-such-home", XDG_DATA_HOME: "Z:/no-such-data", LOCALAPPDATA: "Z:/no-such-local" };
const oauth = JSON.stringify({ anthropic: { type: "oauth", access: "a", refresh: "r", expires: 1 } });
const catalog: ModelCatalog = { options: [{ id: "anthropic/claude-opus-5-5", label: "Opus" }, { id: "openai/gpt-5", label: "GPT" }], default: "anthropic/claude-opus-5-5" };

describe("Claude subscriptions never run through OpenCode", () => {
  it("spots a Claude Pro/Max sign-in stored in OpenCode", () => {
    expect(claudeSubscriptionInOpenCode({ ...base, OPENCODE_AUTH_CONTENT: oauth })).toBe(true);
    expect(claudeSubscriptionInOpenCode({ ...base, OPENCODE_AUTH_CONTENT: JSON.stringify({ anthropic: { type: "api", key: "sk-ant" } }) })).toBe(false);
    expect(claudeSubscriptionInOpenCode(base)).toBe(false);
  });
  it("drops Anthropic's models and moves the current pick off them", () => {
    const out = withoutClaudeSubscription(catalog, { ...base, OPENCODE_AUTH_CONTENT: oauth });
    expect(out.options.map((o) => o.id)).toEqual(["openai/gpt-5"]);
    expect(out.default).toBe("openai/gpt-5");
  });
  it("keeps them with an Anthropic API key, or with no subscription sign-in", () => {
    expect(withoutClaudeSubscription(catalog, { ...base, OPENCODE_AUTH_CONTENT: oauth, ANTHROPIC_API_KEY: "sk-ant" })).toBe(catalog);
    expect(withoutClaudeSubscription(catalog, base)).toBe(catalog);
  });
});
