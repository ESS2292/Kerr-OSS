import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// Kerr ships with no PostHog project of its own: the daily check-in must never reach upstream's.
vi.hoisted(() => { delete process.env.KERR_POSTHOG_KEY; });
import { createDailyCheckin } from "./daily-checkin.ts";

describe("Kerr's daily check-in without a Kerr key", () => {
  it("sends nothing, even with the switch on", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "kerr-checkin-"));
    try {
      const fetch = vi.fn(async () => new Response(null, { status: 200 }));
      const checkin = createDailyCheckin({ dataDir, enabled: () => true, kind: "docker", version: "0.1.195", platform: "win32", fetch: fetch as unknown as typeof globalThis.fetch });
      expect(await checkin.opened()).toBe(false);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
