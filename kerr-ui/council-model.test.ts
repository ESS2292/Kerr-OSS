import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  BUILT_IN_COUNCILS,
  COUNCIL_PROMPT_CAP,
  MAX_COUNCIL_REFERENCES,
  councilCostLabel,
  councilPrompt,
  validateCouncil,
  type CouncilPreset,
} from "./council-model";
import { CouncilPicker } from "./CouncilPicker";

describe("council presets", () => {
  it("ships Review and Fast presets that validate", () => {
    expect(BUILT_IN_COUNCILS.map((preset) => preset.name)).toEqual(["Review", "Fast"]);
    for (const preset of BUILT_IN_COUNCILS) {
      expect(validateCouncil(preset), preset.id).toEqual({ ok: true, errors: [] });
    }
  });

  it("rejects missing models and unknown fields", () => {
    const missing = validateCouncil({ ...BUILT_IN_COUNCILS[0], references: [{ instanceId: "claude" }] });
    expect(missing.ok).toBe(false);
    expect(missing.errors.join(" ")).toContain("references[0].model");

    const extra = validateCouncil({ ...BUILT_IN_COUNCILS[0], script: "rm -rf /" });
    expect(extra.ok).toBe(false);
    expect(extra.errors.join(" ")).toContain("script");

    const none = validateCouncil({ ...BUILT_IN_COUNCILS[0], references: [] });
    expect(none.ok).toBe(false);

    const tooMany: CouncilPreset = {
      ...BUILT_IN_COUNCILS[0],
      references: Array.from({ length: MAX_COUNCIL_REFERENCES + 1 }, (_, index) => ({ instanceId: `e${index}`, model: "m" })),
    };
    expect(validateCouncil(tooMany).ok).toBe(false);
  });

  it("labels fan-out cost", () => {
    expect(councilCostLabel(BUILT_IN_COUNCILS[0]!)).toBe("3 models · 1 answer");
    expect(councilCostLabel(BUILT_IN_COUNCILS[1]!)).toBe("2 models · Lower cost");
  });

  it("builds a bounded prompt that names the council and keeps the request", () => {
    const prompt = councilPrompt(BUILT_IN_COUNCILS[0]!, "  review this diff  ");
    expect(prompt).toContain("Council: Review");
    expect(prompt).toContain("References: claude/claude-sonnet-4-5, google/gemini-2.5-pro");
    expect(prompt).toContain("Aggregator: openai/gpt-5");
    expect(prompt).toContain("review this diff");
    expect(prompt.endsWith("  review this diff")).toBe(false);
    expect(councilPrompt(BUILT_IN_COUNCILS[0]!, "   ")).toBe("");

    const long = councilPrompt(BUILT_IN_COUNCILS[0]!, "x".repeat(COUNCIL_PROMPT_CAP + 500));
    expect(long).toHaveLength(COUNCIL_PROMPT_CAP);
    expect(long.endsWith("x")).toBe(true);
  });
});

describe("CouncilPicker", () => {
  it("renders an accessible radio group with a cost label for each council", () => {
    const html = renderToStaticMarkup(createElement(CouncilPicker, {
      presets: BUILT_IN_COUNCILS,
      selectedId: "review",
      onSelect: () => {},
    }));
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="Kerr councils"');
    expect(html).toContain('role="radio"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain("Review");
    expect(html).toContain("3 models · 1 answer");
    expect(html).toContain("Fast");
    expect(html).toContain("2 models · Lower cost");
  });
});
import { councilPresetsFor } from "./council-model";

describe("council presets from the live catalog", () => {
  it("uses available models and keeps the aggregator first", () => {
    const presets = councilPresetsFor([
      { instanceId: "claude", model: "sonnet" },
      { instanceId: "openai", model: "gpt" },
      { instanceId: "google", model: "gemini" },
    ]);
    expect(presets.map((preset) => preset.id)).toEqual(["review", "fast"]);
    expect(presets[0]?.aggregator).toEqual({ instanceId: "claude", model: "sonnet" });
    expect(presets[0]?.references).toEqual([
      { instanceId: "openai", model: "gpt" },
      { instanceId: "google", model: "gemini" },
    ]);
  });

  it("offers no council when only one model is available", () => {
    expect(councilPresetsFor([{ instanceId: "claude", model: "sonnet" }])).toEqual([]);
    expect(councilPresetsFor([])).toEqual([]);
  });

  it("falls back to distinct models when only one engine exists", () => {
    const presets = councilPresetsFor([
      { instanceId: "claude", model: "sonnet" },
      { instanceId: "claude", model: "haiku" },
    ]);
    expect(presets[0]?.aggregator).toEqual({ instanceId: "claude", model: "sonnet" });
    expect(presets[0]?.references).toEqual([{ instanceId: "claude", model: "haiku" }]);
  });
});
