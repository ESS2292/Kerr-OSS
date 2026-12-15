import { describe, expect, it } from "vitest";
import type { ChatMember } from "./chats-client";
import { activePresetId, buildSeatPresets, formatCouncilMarkdown } from "./chats-presets";

const seat = (seatName: string, id: string, model = `${id}-pro`): ChatMember => ({
  instanceId: id,
  model,
  label: model,
  engine: seatName,
  direct: true,
  seatId: `bot:${id}`,
  seatName,
});

const twelve: ChatMember[] = [
  seat("ZEN", "zen", "zen-1"),
  seat("FREE MODEL ROUTER", "openrouter", "openrouter:free"),
  seat("LOCAL", "ollama", "ollama::qwen3"),
  seat("GOOGLE", "google", "gemini-2.5-pro"),
  seat("SPACEX", "xai", "grok-4"),
  seat("GITHUB", "github", "copilot-gpt"),
  seat("OPENAI", "openai", "gpt-5"),
  seat("META", "meta", "llama-4"),
  seat("CLAUDE", "claude", "claude-opus-4"),
  seat("AMAZON", "amazon", "nova-pro"),
  seat("OATHBREAKER", "oath", "custom-1"),
  seat("NVIDIA", "nvidia", "nemotron"),
];

describe("chats seat presets", () => {
  it("gives a model family one seat in Fast 4 and moves the next family up", () => {
    const room = [seat("ZEN", "zen", "claude-sonnet-5"), seat("CLAUDE", "claude", "claude-opus-5"), seat("OPENAI", "openai", "gpt-6-sol"), seat("GOOGLE", "google", "gemini-4-neon"), seat("SPACEX", "xai", "grok-4.6")];
    const p = buildSeatPresets(room);
    expect(p.fast4.map((m) => m.seatName)).toEqual(["CLAUDE", "OPENAI", "GOOGLE", "SPACEX"]);
    expect(p.full).toHaveLength(5);
  });

  it("picks 4 diverse flagship seats for Fast 4, 6 for Frontier 6, and all 12 for Full", () => {
    const p = buildSeatPresets(twelve);
    expect(p.full).toHaveLength(12);
    expect(p.fast4.map((m) => m.seatName)).toEqual(["CLAUDE", "OPENAI", "GOOGLE", "SPACEX"]);
    expect(p.frontier6.map((m) => m.seatName)).toEqual(["CLAUDE", "OPENAI", "GOOGLE", "SPACEX", "META", "AMAZON"]);
    expect(activePresetId(p.fast4, p)).toBe("fast4");
    expect(activePresetId(p.frontier6, p)).toBe("frontier6");
    expect(activePresetId(p.full, p)).toBe("full");
    expect(activePresetId(p.full.slice(0, 2), p)).toBe("custom");
  });

  it("formats council markdown with forecast stats cleanly", () => {
    const md = formatCouncilMarkdown({
      modeLabel: "Forecast",
      prompt: "Odds of launching by Q3?",
      title: "Delphi Forecast",
      author: "CLAUDE",
      body: "High confidence if testing holds.",
      forecast: { unit: "%", median: 72, min: 55, max: 85, estimates: [{ memberKey: "a::m", value: 72 }] },
      at: Date.UTC(2026, 11, 5),
    });
    expect(md).toContain("# Delphi Forecast");
    expect(md).toContain("**Median:** 72%");
    expect(md).toContain("High confidence if testing holds.");
  });
});
