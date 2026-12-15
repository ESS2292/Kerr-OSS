import { describe, expect, it } from "vitest";
import { hiddenWhileSignedOut, orderSections, SECTION_BADGE_LABEL, SECTION_CATEGORY_LABEL, visibleRows } from "./model-sections";
import type { CatalogModel } from "./switch-preview";

const m = (model: string, extra: Partial<CatalogModel> = {}): CatalogModel =>
  ({ instanceId: "e", model, engine: "E", label: model, local: false, signedIn: true, available: true, ...extra }) as CatalogModel;

describe("model picker sections", () => {
  it("keeps this computer and subscriptions first and puts API-key engines last", () => {
    const out = orderSections([
      ["OpenAI", [m("gpt", { access: "api" })]],
      ["Claude Code", [m("opus", { access: "subscription" })]],
      ["On this computer", [m("qwen", { local: true })]],
      ["My gateway", [m("x", { access: "custom" })]],
      ["Codex", [m("gpt-6", { access: "subscription" })]],
    ]);
    expect(out.map((s) => `${s.kind}:${s.title}`)).toEqual(["local:On this computer", "subscription:Claude Code", "subscription:Codex", "other:My gateway", "api:OpenAI"]);
    expect(SECTION_BADGE_LABEL).toEqual({ local: "Local", subscription: "Subscription", other: "Custom", api: "API key" });
    expect(SECTION_CATEGORY_LABEL.subscription).toContain("Subscriptions");
    expect(SECTION_CATEGORY_LABEL.api).toContain("API keys");
  });
  it("shows five, then all on Show more or while searching, and never hides the model in use", () => {
    const list = Array.from({ length: 12 }, (_, i) => m(`m${i}`));
    expect(visibleRows(list, { expanded: false, searching: false })).toHaveLength(5);
    expect(visibleRows(list, { expanded: true, searching: false })).toHaveLength(12);
    expect(visibleRows(list, { expanded: false, searching: true })).toHaveLength(12);
    expect(visibleRows(list, { expanded: false, searching: false, current: list[9] }).map((x) => x.model)).toEqual(["m0", "m1", "m2", "m3", "m4", "m9"]);
    expect(visibleRows(list.slice(0, 4), { expanded: false, searching: false })).toHaveLength(4);
  });
  it("hides signed-out engines except local models, the model in use and the ChatGPT plan", () => {
    expect(hiddenWhileSignedOut(m("a", { signedIn: false }))).toBe(true);
    expect(hiddenWhileSignedOut(m("a", { signedIn: false, local: true }))).toBe(false);
    expect(hiddenWhileSignedOut(m("a", { signedIn: false, instanceId: "chatgpt" }))).toBe(false);
    expect(hiddenWhileSignedOut(m("a", { signedIn: false }), { instanceId: "e", model: "a" })).toBe(false);
    expect(hiddenWhileSignedOut(m("a"))).toBe(false);
  });
});
