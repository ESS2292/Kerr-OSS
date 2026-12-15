// One local redaction pass that runs before any export format, so Markdown and the web page hide the same things.
// Pattern matches are a review aid, not a guarantee: the owner reads the final text in the preview before it leaves.

export type RedactOptions = {
  /** Replace machine paths (C:\Users\…, /Users/…, /home/…) with [local path]. */
  paths: boolean;
  /** Replace things shaped like API keys and tokens with [secret]. */
  secrets: boolean;
  /** Replace the session or chat title with a neutral one. */
  neutralTitle: boolean;
};

export const DEFAULT_REDACT: RedactOptions = { paths: true, secrets: true, neutralTitle: true };

const WINDOWS_PATH = /\b[A-Za-z]:\\(?:[^\s\\/:*?"<>|`'()[\]]+\\?)+/g;
const UNC_PATH = /\\\\[^\s\\]+\\[^\s`'"()[\]]+/g;
const POSIX_HOME = /(?:~|\/(?:Users|home|root|mnt\/c\/Users))\/[^\s`'"()[\]]*/g;
const SECRETS: RegExp[] = [
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b(Bearer)\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
  /\b((?:api[_-]?key|secret|token|password|passwd)\s*[:=]\s*)["']?[^\s"']{6,}["']?/gi,
];

export type Redaction = { text: string; title: string; replaced: { paths: number; secrets: number } };

export function redact(text: string, title: string, options: RedactOptions = DEFAULT_REDACT): Redaction {
  let out = text;
  let paths = 0;
  let secrets = 0;
  if (options.secrets) {
    for (const re of SECRETS) {
      out = out.replace(re, (_m, keep?: string) => { secrets++; return typeof keep === "string" && /[:=]\s*$|bearer$/i.test(keep) ? `${keep}${/bearer$/i.test(keep) ? " " : ""}[secret]` : "[secret]"; });
    }
  }
  if (options.paths) {
    for (const re of [WINDOWS_PATH, UNC_PATH, POSIX_HOME]) out = out.replace(re, () => { paths++; return "[local path]"; });
  }
  const shownTitle = options.neutralTitle ? "Shared result" : options.paths ? title.replace(WINDOWS_PATH, "[local path]").replace(POSIX_HOME, "[local path]") : title;
  return { text: out, title: shownTitle, replaced: { paths, secrets } };
}
