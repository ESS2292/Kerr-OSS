// How an agent's name reads in Kerr: words typed in all capitals become title case, except brands and acronyms.
// Kerr's own screens and the reused chat both use it, so one agent never reads "Claude" in one place and "CLAUDE" in
// another. Stored names are never changed.
import { agentWordingOn } from "@/lib/agent-words";

const KEEP_CAPS = new Set(["NVIDIA", "IBM", "AWS", "AI", "XAI", "API", "CEO", "CTO", "QA", "UX", "UI", "SRE"]);
const BRANDS: Record<string, string> = { OPENAI: "OpenAI", GITHUB: "GitHub", SPACEX: "SpaceX", DEEPSEEK: "DeepSeek", CHATGPT: "ChatGPT", YOUTUBE: "YouTube", LINKEDIN: "LinkedIn", TIKTOK: "TikTok" };

/** A name as it reads best: words typed in all capitals become title case, except brands and acronyms. */
export function displayName(name: string): string {
  return name.split(/(\s+)/).map((word) => {
    if (!/^[A-Z0-9]{3,}$/.test(word) || !/[A-Z]/.test(word)) return word;
    if (BRANDS[word]) return BRANDS[word]!;
    if (KEEP_CAPS.has(word)) return word;
    return word[0] + word.slice(1).toLowerCase();
  }).join("");
}

/** The reused chat's name for a bot: Kerr's reading in a Kerr build, the name as stored everywhere else. */
export function shownBotName(name: string): string {
  return agentWordingOn() ? displayName(name) : name;
}
