import { describe, expect, it, vi } from "vitest";
import { credentialFailureStatus, rotateRuntimeCredential } from "./runtime-credential-failover.ts";

describe("runtime credential failover", () => {
  it("reads 401, 402 and 429 from engine failure text without matching a 401(k)", () => {
    expect(credentialFailureStatus("xAI HTTP 401: invalid bearer token")).toBe(401);
    expect(credentialFailureStatus("API Error: 402 Payment Required")).toBe(402);
    expect(credentialFailureStatus("HTTP 429 rate limit exceeded")).toBe(429);
    expect(credentialFailureStatus("401 Unauthorized")).toBe(401);
    expect(credentialFailureStatus("Rebalance my 401(k): The AI stopped")).toBeNull();
    expect(credentialFailureStatus("The model changed 42 files")).toBeNull();
  });

  it("marks the failed key, reloads the next key, and retries once", async () => {
    const calls: string[] = [];
    const result = await rotateRuntimeCredential({
      key: "thread:message",
      providerId: "openai",
      failureText: "HTTP 401 invalid api key",
      noteFailure: () => { calls.push("mark"); return "key-1"; },
      hasNext: () => { calls.push("next"); return true; },
      reload: async () => { calls.push("reload"); },
      retry: async () => { calls.push("retry"); return true; },
    });
    expect(result).toBe("retried");
    expect(calls).toEqual(["mark", "next", "reload", "retry"]);

    const second = await rotateRuntimeCredential({
      key: "thread:message",
      providerId: "openai",
      failureText: "HTTP 401 invalid api key",
      noteFailure: () => { calls.push("mark"); return "key-2"; },
      hasNext: () => true,
      reload: async () => { calls.push("reload"); },
      retry: async () => { calls.push("retry"); return true; },
    });
    expect(second).toBe("already-retried");
    expect(calls).toEqual(["mark", "next", "reload", "retry"]);
  });

  it("does not reload or retry when the failure is not a credential refusal or no next key exists", async () => {
    const reload = vi.fn(async () => undefined);
    const retry = vi.fn(async () => true);
    expect(await rotateRuntimeCredential({
      key: "a", providerId: "openai", failureText: "the model produced a bad answer",
      noteFailure: () => "key", hasNext: () => true, reload, retry,
    })).toBe("not-credential-failure");
    expect(await rotateRuntimeCredential({
      key: "b", providerId: "openai", failureText: "HTTP 429 rate limit",
      noteFailure: () => "key", hasNext: () => false, reload, retry,
    })).toBe("no-next-key");
    expect(reload).not.toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();
  });
});