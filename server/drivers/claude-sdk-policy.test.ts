import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { DEFAULT_FLEET } from "../instance-fleets.ts";
import { ClaudeDriver } from "./claude.ts";
import {
  CLAUDE_SDK_UNSUPPORTED_OAUTH_ERROR,
  claudeSdkAuthViolation,
  resolveClaudeSdkAuthRoute,
  stripConsumerOAuthEnv,
} from "./claude-sdk-policy.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "testing", "fake-claude-cli.ts");

describe("Claude Agent SDK authentication compliance policy", () => {
  it("classifies every supported commercial, cloud, gateway, and local auth route", () => {
    expect(resolveClaudeSdkAuthRoute({ env: { ANTHROPIC_API_KEY: "sk-ant-mock-key" } })).toBe("api-key");
    expect(resolveClaudeSdkAuthRoute({ env: { CLAUDE_CODE_USE_BEDROCK: "1" } })).toBe("bedrock");
    expect(resolveClaudeSdkAuthRoute({ env: {}, config: { bedrock: true } })).toBe("bedrock");
    expect(resolveClaudeSdkAuthRoute({ env: { CLAUDE_CODE_USE_VERTEX: "1" } })).toBe("vertex");
    expect(resolveClaudeSdkAuthRoute({ env: { CLAUDE_CODE_USE_FOUNDRY: "1" } })).toBe("foundry");
    expect(resolveClaudeSdkAuthRoute({
      env: { ANTHROPIC_BASE_URL: "https://gateway.example.test", ANTHROPIC_AUTH_TOKEN: "mock-token" },
    })).toBe("custom-gateway");
    expect(resolveClaudeSdkAuthRoute({ env: {}, apiKeyHelper: "/usr/local/bin/mock-helper" })).toBe("api-key-helper");
    expect(resolveClaudeSdkAuthRoute({ env: {}, localInjected: true })).toBe("local-inject");
  });

  it("fails closed when only consumer OAuth env vars or no supported SDK auth are present", () => {
    expect(resolveClaudeSdkAuthRoute({ env: {} })).toBe("unsupported-consumer-oauth");
    expect(resolveClaudeSdkAuthRoute({ env: { CLAUDE_CODE_OAUTH_TOKEN: "mock-consumer-oauth" } })).toBe("unsupported-consumer-oauth");
    expect(claudeSdkAuthViolation({ env: { CLAUDE_CODE_OAUTH_TOKEN: "mock-consumer-oauth" } })).toBe(CLAUDE_SDK_UNSUPPORTED_OAUTH_ERROR);
    expect(claudeSdkAuthViolation({ env: { ANTHROPIC_API_KEY: "sk-ant-mock-key" } })).toBeNull();
  });

  it("strips consumer OAuth env variables case-insensitively", () => {
    const env: Record<string, string | undefined> = {
      CLAUDE_CODE_OAUTH_TOKEN: "tok",
      claude_code_oauth_refresh_token: "ref",
      CLAUDE_CODE_OAUTH_SCOPES: "user:inference",
      CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: "3",
      ANTHROPIC_API_KEY: "sk-ant-keep",
    };
    stripConsumerOAuthEnv(env);
    expect(env).toEqual({ ANTHROPIC_API_KEY: "sk-ant-keep" });
  });

  it("enforces requireSupportedSdkAuth by default on DEFAULT_FLEET.claude", () => {
    const decoded = ClaudeDriver.decodeConfig(DEFAULT_FLEET.claude.config);
    expect(decoded.requireSupportedSdkAuth).toBe(true);
  });

  it("fails closed on snapshot, sendTurn, and generateReview when requireSupportedSdkAuth is set without supported credentials", async () => {
    const instance = await ClaudeDriver.create({
      instanceId: "claude-strict-test",
      displayName: "Claude strict",
      enabled: true,
      config: { cli: FAKE_CLI, permissionMode: "acceptEdits", requireSupportedSdkAuth: true },
      environment: { CLAUDE_CODE_OAUTH_TOKEN: "mock-consumer-oauth-token" },
    });
    try {
      const snap = await instance.snapshot();
      expect(snap.state).toBe("unavailable");
      expect(snap.reason).toBe(CLAUDE_SDK_UNSUPPORTED_OAUTH_ERROR);

      await expect(instance.adapter.sendTurn({
        threadId: "t-strict-1",
        text: "hello",
        cwd: process.cwd(),
      })).rejects.toThrow(CLAUDE_SDK_UNSUPPORTED_OAUTH_ERROR);

      await expect(instance.generateText!("review this")).rejects.toThrow(CLAUDE_SDK_UNSUPPORTED_OAUTH_ERROR);
      await expect(instance.reviewPermission!("review permission")).rejects.toThrow(CLAUDE_SDK_UNSUPPORTED_OAUTH_ERROR);
    } finally {
      await instance.dispose();
    }
  });

  it("allows snapshot when a mocked Anthropic API key or cloud provider flag is configured", async () => {
    const environments: Array<Record<string, string>> = [
      { ANTHROPIC_API_KEY: "sk-ant-mock-api-key" },
      { CLAUDE_CODE_USE_BEDROCK: "1" },
      { CLAUDE_CODE_USE_VERTEX: "1" },
      { CLAUDE_CODE_USE_FOUNDRY: "1" },
    ];
    for (const environment of environments) {
      const instance = await ClaudeDriver.create({
        instanceId: "claude-supported-test",
        displayName: "Claude supported",
        enabled: true,
        config: { cli: FAKE_CLI, permissionMode: "acceptEdits", requireSupportedSdkAuth: true },
        environment,
      });
      try {
        const snap = await instance.snapshot();
        expect(snap.state, JSON.stringify(environment)).toBe("available");
      } finally {
        await instance.dispose();
      }
    }
  });
});
