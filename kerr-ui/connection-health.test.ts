import { describe, expect, it } from "vitest";
import { connectionStatus, integrationRows, modelRows } from "./connection-health";

describe("connection health", () => {
  const now = Date.UTC(2026, 11, 10);
  it("marks an expired verification stale and never upgrades an unavailable account to ready", () => {
    expect(connectionStatus("ready", now - 25 * 60 * 60 * 1000, now)).toBe("stale");
    expect(connectionStatus("unknown", now - 25 * 60 * 60 * 1000, now)).toBe("unknown");
    expect(connectionStatus("ready", undefined, now)).toBe("unknown");
  });

  it("marks an absent authentication signal and partial app inventory unknown", () => {
    expect(modelRows({ instances: [{ instanceId: "model", snapshot: { state: "available" }, access: "subscription" }] }, now))
      .toEqual([expect.objectContaining({ capability: "Models", status: "unknown" })]);
    expect(integrationRows({ configured: true, inventoryComplete: false, services: { drive: { connected: false, pending: false } } }, now))
      .toEqual([expect.objectContaining({ status: "unknown" })]);
  });
});
