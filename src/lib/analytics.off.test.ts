import { afterEach, describe, expect, it, vi } from "vitest";

const loads = vi.fn();
vi.mock("posthog-js", () => {
  loads();
  return { default: { init: vi.fn(), capture: vi.fn(), opt_in_capturing: vi.fn(), opt_out_capturing: vi.fn() } };
});

describe("analytics without a Kerr key", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); loads.mockClear(); });

  it("is off, never loads posthog-js and drops every event", async () => {
    vi.stubEnv("VITE_KERR_POSTHOG_KEY", "");
    const analytics = await import("./analytics");
    const { analyticsAvailable } = await import("./analytics-key");
    expect(analyticsAvailable()).toBe(false);
    expect(analytics.analyticsEnabled()).toBe(false);
    analytics.setAnalyticsEnabled(true);
    expect(analytics.analyticsEnabled()).toBe(false);
    await analytics.initAnalytics();
    analytics.track("app_opened", { anything: true });
    expect(loads).not.toHaveBeenCalled();
  });

  it("hides the usage analytics entry from settings search", async () => {
    vi.stubEnv("VITE_KERR_POSTHOG_KEY", "");
    const { SETTINGS_INDEX } = await import("@/components/settings/settings-index");
    const entry = SETTINGS_INDEX.find((item) => item.id === "analytics");
    expect(entry?.when?.({} as never)).toBe(false);
  });
});
