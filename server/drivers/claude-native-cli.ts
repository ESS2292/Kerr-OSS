// Read-only status & sign-in URL helper for the user's unmodified native `claude` CLI.
//
// Compliance boundary:
// - This helper ONLY inspects whether the native `claude` binary is installed and signed in on
//   the user's own machine, and validates any official sign-in URL emitted by `claude`.
// - It NEVER reads, stores, extracts, or forwards consumer claude.ai OAuth tokens into the
//   Claude Agent SDK (`server/drivers/claude-sdk-policy.ts` remains strictly fail-closed).
import { execFile } from "node:child_process";

const ALLOWED_SIGNIN_HOSTS = new Set([
  "claude.ai",
  "www.claude.ai",
  "claude.com",
  "www.claude.com",
  "console.anthropic.com",
  "anthropic.com",
]);

const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g");

export type NativeClaudeCliStatus = {
  installed: boolean;
  version: string | null;
  signedIn: boolean;
  accountHint: string | null;
  signInUrl: string | null;
  /** Always true: SDK turns still require ANTHROPIC_API_KEY, Bedrock, Vertex, Foundry, or apiKeyHelper. */
  sdkRequiresApiKeyOrCloud: true;
  note: string;
};

export type ExecProbe = (
  cmd: string,
  args: string[],
) => Promise<{ ok: boolean; stdout: string; stderr: string; code?: string | number }>;

function defaultExecProbe(cmd: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string; code?: string | number }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 5000, maxBuffer: 512 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const errno = err as NodeJS.ErrnoException;
        resolve({ ok: false, stdout: stdout ?? "", stderr: stderr ?? err.message, code: errno.code });
        return;
      }
      resolve({ ok: true, stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

/** Validates that a sign-in URL uses HTTPS on an official Anthropic/Claude domain with no embedded credentials. */
export function extractSafeClaudeSignInUrl(rawText: string): string | null {
  const clean = stripAnsi(rawText);
  const matches = clean.match(/https:\/\/[^\s"'<>]+/gi) ?? [];
  for (const candidate of matches) {
    const trimmed = candidate.replace(/[.,;)\]]+$/, "");
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:") continue;
      if (parsed.username || parsed.password) continue;
      if (!ALLOWED_SIGNIN_HOSTS.has(parsed.hostname.toLowerCase())) continue;
      return parsed.toString();
    } catch {
      // Ignore malformed candidates.
    }
  }
  return null;
}

function parseAccountHint(text: string): string | null {
  const clean = stripAnsi(text);
  // Support JSON output (`claude auth status --json`) or plain text lines without exposing tokens.
  try {
    const obj = JSON.parse(clean) as { email?: unknown; account?: unknown; loggedIn?: unknown };
    if (typeof obj.email === "string" && obj.email.includes("@")) return obj.email.trim();
    if (typeof obj.account === "string" && obj.account.trim()) return obj.account.trim().slice(0, 80);
  } catch {
    // Plain text fallback.
  }
  const email = clean.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  return email ? email[0] : null;
}

/** Probes the unmodified native `claude` CLI without ever reading or forwarding credentials. */
export async function probeNativeClaudeCli(execProbe: ExecProbe = defaultExecProbe): Promise<NativeClaudeCliStatus> {
  const ver = await execProbe("claude", ["--version"]);
  if (!ver.ok && ver.code === "ENOENT") {
    return {
      installed: false,
      version: null,
      signedIn: false,
      accountHint: null,
      signInUrl: null,
      sdkRequiresApiKeyOrCloud: true,
      note: "Native `claude` CLI was not found on PATH. Install Claude Code natively for terminal use, or configure ANTHROPIC_API_KEY / Bedrock / Vertex / Foundry for Kerr's Agent SDK.",
    };
  }

  const versionLine = stripAnsi(`${ver.stdout}\n${ver.stderr}`)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean) ?? null;

  const auth = await execProbe("claude", ["auth", "status"]);
  const combined = stripAnsi(`${auth.stdout}\n${auth.stderr}`);
  const signInUrl = extractSafeClaudeSignInUrl(combined);

  let signedIn = false;
  try {
    const parsed = JSON.parse(auth.stdout.trim()) as { loggedIn?: unknown; authenticated?: unknown };
    if (typeof parsed.loggedIn === "boolean") signedIn = parsed.loggedIn;
    else if (typeof parsed.authenticated === "boolean") signedIn = parsed.authenticated;
  } catch {
    const lower = combined.toLowerCase();
    const explicitlyOut = /not logged in|logged out|unauthenticated|run [`'"]?claude login/.test(lower);
    const explicitlyIn = /logged in|authenticated|active session/.test(lower);
    signedIn = auth.ok && explicitlyIn && !explicitlyOut;
  }

  return {
    installed: ver.ok || auth.code !== "ENOENT",
    version: versionLine ? versionLine.slice(0, 120) : null,
    signedIn,
    accountHint: signedIn ? parseAccountHint(combined) : null,
    signInUrl: signedIn ? null : signInUrl,
    sdkRequiresApiKeyOrCloud: true,
    note: signedIn
      ? "Native `claude` CLI is signed in for direct terminal sessions. Kerr's Agent SDK still enforces API key or cloud provider auth."
      : "Run `claude auth login` in your terminal to sign in to the unmodified native CLI, or configure ANTHROPIC_API_KEY for Kerr's Agent SDK.",
  };
}
