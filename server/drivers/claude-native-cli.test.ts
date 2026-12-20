import { describe, expect, it } from "vitest";
import { extractSafeClaudeSignInUrl, probeNativeClaudeCli, stripAnsi } from "./claude-native-cli.ts";

describe("native Claude CLI read-only probe", () => {
  it("strips ANSI escapes and only accepts official HTTPS Anthropic/Claude sign-in URLs", () => {
    const ansi = "\u001b[32mOpen https://claude.ai/oauth/authorize?code=123 to continue.\u001b[0m";
    expect(stripAnsi(ansi)).toBe("Open https://claude.ai/oauth/authorize?code=123 to continue.");
    expect(extractSafeClaudeSignInUrl(ansi)).toBe("https://claude.ai/oauth/authorize?code=123");

    // Reject untrusted hosts, plain HTTP, or embedded credentials.
    expect(extractSafeClaudeSignInUrl("http://claude.ai/login")).toBeNull();
    expect(extractSafeClaudeSignInUrl("https://evil-claude.ai.example.com/login")).toBeNull();
    expect(extractSafeClaudeSignInUrl("https://user:pass@claude.ai/login")).toBeNull();
  });

  it("reports missing binary cleanly without throwing", async () => {
    const status = await probeNativeClaudeCli(async () => ({ ok: false, stdout: "", stderr: "not found", code: "ENOENT" }));
    expect(status.installed).toBe(false);
    expect(status.signedIn).toBe(false);
    expect(status.sdkRequiresApiKeyOrCloud).toBe(true);
  });

  it("parses JSON signed-in state and preserves SDK compliance boundary", async () => {
    const status = await probeNativeClaudeCli(async (_cmd, args) => {
      if (args[0] === "--version") return { ok: true, stdout: "2.1.42 (Claude Code)\n", stderr: "" };
      return { ok: true, stdout: JSON.stringify({ loggedIn: true, email: "dev@example.com" }), stderr: "" };
    });
    expect(status.installed).toBe(true);
    expect(status.version).toBe("2.1.42 (Claude Code)");
    expect(status.signedIn).toBe(true);
    expect(status.accountHint).toBe("dev@example.com");
    expect(status.signInUrl).toBeNull();
    expect(status.sdkRequiresApiKeyOrCloud).toBe(true);
  });

  it("extracts official sign-in URL when native CLI is logged out", async () => {
    const status = await probeNativeClaudeCli(async (_cmd, args) => {
      if (args[0] === "--version") return { ok: true, stdout: "2.1.42\n", stderr: "" };
      return {
        ok: false,
        stdout: "Not logged in. Visit https://claude.ai/login to authenticate.",
        stderr: "",
      };
    });
    expect(status.installed).toBe(true);
    expect(status.signedIn).toBe(false);
    expect(status.signInUrl).toBe("https://claude.ai/login");
  });
});
