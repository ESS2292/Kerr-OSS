/** A link in a chat line that opens one page of Settings: `kerr://settings/<page>` (or legacy `openmausbot://settings/<page>`). */
export const SETTINGS_LINK_PREFIX = "kerr://settings/";
const LEGACY_SETTINGS_LINK_PREFIX = "openmausbot://settings/";

export const settingsLink = (page: string): string => `${SETTINGS_LINK_PREFIX}${page}`;

/** The page a settings link names, or null for any other address. */
export function settingsLinkPage(href: string): string | null {
  const value = href.trim();
  const lower = value.toLowerCase();
  const prefix = lower.startsWith(SETTINGS_LINK_PREFIX)
    ? SETTINGS_LINK_PREFIX
    : lower.startsWith(LEGACY_SETTINGS_LINK_PREFIX)
      ? LEGACY_SETTINGS_LINK_PREFIX
      : null;
  if (!prefix) return null;
  const page = value.slice(prefix.length);
  return /^[a-z]{2,32}$/.test(page) ? page : null;
}
