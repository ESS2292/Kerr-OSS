import { describe, expect, it } from "vitest";
import type { KerrEngineInstance, KerrEngines } from "./engines.ts";
import { routineBillingRefusal } from "./routine-billing.ts";

const inst = (id: string): KerrEngineInstance => ({ instanceId: id, driverKind: id, displayName: id, enabled: true, models: { options: [{ id: `${id}-m` }] } });
const engines: KerrEngines = { instances: () => [inst("claude"), inst("openaiApi")], access: (id) => (id === "openaiApi" ? "api" : "subscription"), signedIn: () => true, book: () => undefined };

describe("routine billing", () => {
  it("holds a run whose model bills per token, judging the routine's own model before its agent's", () => {
    const plan = { instanceId: "claude", model: "claude-m" };
    const metered = { instanceId: "openaiApi", model: "openaiApi-m" };
    expect(routineBillingRefusal(engines, "subscriptions-only", plan)).toBeNull();
    expect(routineBillingRefusal(engines, "subscriptions-only", plan, metered)).toMatch(/pay-per-token/);
    expect(routineBillingRefusal(engines, "subscriptions-only", metered, plan)).toBeNull();
    expect(routineBillingRefusal(engines, "allow-metered", metered)).toBeNull();
    expect(routineBillingRefusal(null, "subscriptions-only", metered)).toBeNull();
    expect(routineBillingRefusal(engines, "subscriptions-only", { instanceId: "fake", model: "x" })).toBeNull();
    expect(routineBillingRefusal(engines, "subscriptions-only", { instanceId: "claude", model: "unlisted" })).toBeNull();
    expect(routineBillingRefusal(engines, "subscriptions-only", { instanceId: "openaiApi", model: "unlisted" })).toMatch(/pay-per-token/);
  });
});
