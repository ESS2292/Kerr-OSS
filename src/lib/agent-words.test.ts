import { describe, expect, it } from "vitest";
import { agentWording } from "./agent-words";

describe("agentWording (Kerr calls bots agents)", () => {
  it("swaps bot words, keeping case and the article", () => {
    expect(agentWording("Choose which bots may use it.")).toBe("Choose which agents may use it.");
    expect(agentWording("Bots get passwords typed in. A bot asks first; give a bot's name.")).toBe("Agents get passwords typed in. An agent asks first; give an agent's name.");
    expect(agentWording("You and your bots")).toBe("You and your agents");
    expect(agentWording("New bot")).toBe("New agent");
    expect(agentWording("BOTS")).toBe("AGENTS");
  });
  it("leaves platform bots, product names and longer words alone", () => {
    expect(agentWording("Make a Telegram bot with BotFather, then a Slack bot and a Discord bot.")).toBe("Make a Telegram bot with BotFather, then a Slack bot and a Discord bot.");
    expect(agentWording("Move from Grok Bot")).toBe("Move from Grok Bot");
    expect(agentWording("chatbot, robots, bottle, {bot}")).toBe("chatbot, robots, bottle, {bot}");
  });
});

describe("Kerr's own text for MausBot strings that point at a command Kerr does not have", () => {
  it("has no command-line instructions", async () => {
    const { KERR_TEXT } = await import("./agent-words");
    for (const key of ["settings.experimental.browserWindows", "browser.notInstalled", "remote.serverPairing.chatOnly", "botAccess.browser.windowsUnavailable", "native.connect.tailnetSilentDevices"]) {
      expect(KERR_TEXT[key]).toBeTruthy();
      expect(KERR_TEXT[key]).not.toMatch(/openmausbot|`kerr|kerr serve|kerr pair/i);
    }
  });
});
