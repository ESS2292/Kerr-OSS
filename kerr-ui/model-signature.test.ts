import { describe, expect, it } from "vitest";
import { signatureColor, signatureOf, spreadHue } from "./model-signature";

describe("model signatures", () => {
  it("puts a profile model, a seat label and an engine id on the same family", () => {
    expect(signatureOf("claude-opus-5-5")?.family).toBe("Claude");
    expect(signatureOf("Claude Opus 5.5")?.family).toBe("Claude");
    expect(signatureOf("gpt-5.2-codex")?.family).toBe("ChatGPT");
    expect(signatureOf("ChatGPT")?.family).toBe("ChatGPT");
    expect(signatureOf("gemini-3-pro")?.family).toBe("Gemini");
    expect(signatureOf("grok-4")?.family).toBe("Grok");
    expect(signatureOf("glm-4.6")?.family).toBe("GLM");
  });

  it("leaves local and unknown models without a signature", () => {
    expect(signatureOf("llava-phi3")).toBeNull();
    expect(signatureOf("")).toBeNull();
    expect(signatureOf(null)).toBeNull();
  });

  it("falls back to a stable spread hue", () => {
    expect(spreadHue("x", 0)).toBe(195);
    expect(spreadHue("my-model")).toBe(spreadHue("my-model"));
    expect(signatureColor("Claude")).toBe("hsl(22 78% 62%)");
    expect(signatureColor("my-model", 50)).toMatch(/^hsl\(\d+ 70% 50%\)$/);
  });
});
