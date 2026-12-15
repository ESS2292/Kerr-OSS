// Which of MausBot's settings pages Kerr shows, and where a request for a page lands.
import { isSettingsPage } from "@/components/settings/settings-pages";
import type { AppSettingsSection, SettingsPageId } from "@/state/store";

/** Pages Kerr does not show: a MausBot Cloud account and plan, team people, fleet installations, Cloud storage. */
export const LEFT_OUT: readonly SettingsPageId[] = ["account", "plan", "people", "installations", "storage"];
/** Kerr's own pages beside MausBot's: Connect apps, and Engines and billing (what the Fuel tab held). */
export type KerrSettingsPage = SettingsPageId | "apps" | "engines" | "home";

/** The page a request lands on: Kerr's own pages pass, anything Kerr leaves out falls back to the first page. */
export function landingPage(requested: KerrSettingsPage, shown: readonly SettingsPageId[]): KerrSettingsPage {
  if (requested === "apps" || requested === "engines" || requested === "home" || shown.includes(requested as SettingsPageId)) return requested;
  return shown[0] ?? "apps";
}

/** Older section names reused screens still send, mapped the way MausBot's settings window maps them. Requests about
 * a MausBot Cloud account go to the overview, since Kerr has no such account. */
const OLD: Partial<Record<AppSettingsSection, { page: SettingsPageId; anchor?: string }>> = {
  desktopWorkspaces: { page: "app", anchor: "your-computers" },
  experimental: { page: "bots", anchor: "early" },
  connections: { page: "ai", anchor: "ai-keys" },
  decisionModel: { page: "ai", anchor: "routing" },
  imageGeneration: { page: "ai", anchor: "images" },
  engines: { page: "ai", anchor: "providers" },
  phone: { page: "devices", anchor: "phones" },
  companion: { page: "devices", anchor: "phones" },
  remote: { page: "devices", anchor: "reach" },
  computer: { page: "desktops" },
  logins: { page: "vault" },
  activity: { page: "data" },
  backups: { page: "transfer", anchor: "take-out" },
  skills: { page: "bots", anchor: "skills" },
  import: { page: "transfer", anchor: "bring-in" },
  updates: { page: "app", anchor: "updates" },
};

export function settingsRequest(section: AppSettingsSection): { page: SettingsPageId; anchor?: string } {
  if (isSettingsPage(section)) return LEFT_OUT.includes(section) ? { page: "overview" } : { page: section };
  return OLD[section] ?? { page: "overview" };
}
