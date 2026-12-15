import { describe, expect, it } from "vitest";
import { starterOptions } from "./StarterTeams";
import type { CatalogModel } from "./switch-preview";

const model = (instanceId: string, engine: string, label: string, local = true): CatalogModel =>
  ({ instanceId, model: `ollama::${label}`, engine, label, local, signedIn: true, available: true }) as CatalogModel;

describe("starter team model list", () => {
  it("drops an exact repeat and tells same-named models apart by engine", () => {
    const opts = starterOptions([model("ollama", "Ollama", "gemma4:e2b"), model("ollama", "Ollama", "gemma4:e2b"), model("opencode", "OpenCode", "gemma4:e2b")]);
    expect(opts).toHaveLength(2);
    expect(new Set(opts.map((o) => o.hint)).size).toBe(2);
    expect(opts.map((o) => o.hint)).toEqual(["Free, on this PC · via Ollama", "Free, on this PC · via OpenCode"]);
  });
});
