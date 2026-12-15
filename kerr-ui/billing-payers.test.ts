import { describe, expect, it } from "vitest";
import { blockedUnderPlanOnly, estimateCrew, unconfirmedPayers } from "./cost-estimates";
import { catalogPayer } from "./run-estimate";

describe("payers from the model catalog", () => {
  const catalog = [
    { instanceId: "claude", model: "opus", local: false, access: "subscription" as const },
    { instanceId: "anthropicApi", model: "opus", local: false, access: "api" as const },
    { instanceId: "ollama", model: "ollama::qwen", local: true },
  ];
  it("names each payer from the catalog and calls an unknown model unconfirmed, not a plan", () => {
    expect(catalogPayer(catalog, { instanceId: "claude", model: "opus" })).toBe("plan");
    expect(catalogPayer(catalog, { instanceId: "anthropicApi", model: "opus" })).toBe("metered");
    expect(catalogPayer(catalog, { instanceId: "ollama", model: "ollama::qwen" })).toBe("local");
    expect(catalogPayer(catalog, { instanceId: "mystery", model: "x" })).toBe("unknown");
  });
  it("blocks pay-per-token seats under subscription and local only, and only flags unconfirmed ones", () => {
    const e = estimateCrew([{ engine: "claude", model: "opus", payer: "plan" }, { engine: "anthropicApi", model: "opus", payer: "metered" }, { engine: "mystery", model: "x", payer: "unknown" }]);
    expect(blockedUnderPlanOnly(e.payers).map((p) => p.kind)).toEqual(["metered"]);
    expect(unconfirmedPayers(e.payers).map((p) => p.kind)).toEqual(["unknown"]);
  });
});
