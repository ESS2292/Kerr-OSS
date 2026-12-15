// Kerr calls MausBot's bots agents. Reused English strings pass through this when Kerr turns it on; platform bots
// (Telegram, Slack, Discord, WhatsApp), Grok Bot and placeholders like {bot} keep their words.
const PLATFORM = /(Telegram|Slack|Discord|WhatsApp|Grok|Teams|Matrix)\s$/i;
const WORD = /(\b[Aa] )?(?<![{\w])(bot|Bot|BOT)(s|S)?('s)?\b(?!})/g;

let on = false;
export function setAgentWording(value: boolean): void { on = value; }
export function agentWordingOn(): boolean { return on; }

export function agentWording(text: string): string {
  if (!/bot/i.test(text)) return text;
  return text.replace(WORD, (match, article: string | undefined, bot: string, plural: string | undefined, owner: string | undefined, offset: number) => {
    const before = text.slice(0, offset + (article?.length ?? 0));
    if (PLATFORM.test(before) || (bot === "Bot" && /Grok\s$/.test(before))) return match;
    const agent = bot === "BOT" ? "AGENT" : bot === "Bot" ? "Agent" : "agent";
    const s = plural ? (plural === "S" ? "S" : "s") : "";
    const lead = article ? (article.startsWith("A") ? "An " : "an ") : "";
    return `${lead}${agent}${s}${owner ?? ""}`;
  });
}

/** Kerr's own English for MausBot strings that tell the person to run the `openmausbot` command. Kerr has no such
 * command, so these point at the screen that does the same thing. */
export const KERR_TEXT: Readonly<Record<string, string>> = {
  "settings.experimental.browserWindows": "Not available on this Windows machine yet: install the browser from an agent's computer panel (Browser).",
  "browser.notInstalled": "The browser isn't installed here yet. Turn on the browser switches in Settings → Desktops & browser and in the agent's Access settings, then open the agent's computer panel → Browser to install it.",
  "remote.serverPairing.chatOnly": "This device is connected with chat and approvals only, so it cannot pair others. On the computer running Kerr, open Settings → Devices to make a full-access code, and connect this device again with it.",
  "botAccess.browser.windowsUnavailable": "Not available on this Windows machine yet: install the browser from an agent's computer panel (Browser).",
  "native.connect.tailnetSilentDevices": "{host} is on your tailnet but didn't answer. Check that the computer is awake with Tailscale connected, and that Kerr is shared on Tailscale there in its Settings → Devices.",
};
