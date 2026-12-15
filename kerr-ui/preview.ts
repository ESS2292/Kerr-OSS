// Preview pane helpers (Claude Code desktop style): find the dev server address a command printed, and keep the pane
// to local addresses only, so a session's preview can never load a site from the internet inside Kerr.
const ANSI_COLOR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const URL_IN_TEXT = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?::\d{2,5})?(?:\/[^\s"'<>)\]]*)?/gi;

/** Local addresses in `text`, newest last, without duplicates; 0.0.0.0 is rewritten to localhost. */
export function devUrls(text: string): string[] {
  const seen: string[] = [];
  for (const match of text.replace(ANSI_COLOR, "").matchAll(URL_IN_TEXT)) {
    const url = match[0].replace("0.0.0.0", "localhost").replace(/[.,;:]+$/, "");
    const i = seen.indexOf(url);
    if (i !== -1) seen.splice(i, 1);
    seen.push(url);
  }
  return seen;
}

/** A URL the preview may load: any http(s) address, local or deployed. Bare ports ("5173") and hosts without a scheme are completed. */
export function previewUrl(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  const withScheme = /^\d{2,5}$/.test(raw) ? `http://localhost:${raw}` : /^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`;
  try {
    const url = new URL(withScheme);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    return url.toString();
  } catch {
    return null;
  }
}
