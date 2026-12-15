import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  compareSemver,
  createUpstreamUpgradeChecker,
  extractSemver,
} from "./upstream-upgrades.ts";

const dirs: string[] = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "kerr-upg-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("semver helpers", () => {
  it("compares versions ignoring leading v", () => {
    expect(compareSemver("v2.4.5", "2.3.2")).toBeGreaterThan(0);
    expect(compareSemver("2.4.5", "v2.4.5")).toBe(0);
    expect(compareSemver("2.3.2", "2.4.0")).toBeLessThan(0);
    expect(extractSemver("opencode v2.4.5 (win32)")).toBe("2.4.5");
  });
});

describe("createUpstreamUpgradeChecker", () => {
  it("checks both MausBot compare API and OpenCode latest release and persists snapshot", async () => {
    const dir = tempDir();
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("OpenMausBot/compare")) {
        return new Response(JSON.stringify({
          ahead_by: 2,
          html_url: "https://github.com/milind-soni/OpenMausBot/compare/abc...main",
          commits: [
            { sha: "1111111aaaa", html_url: "https://github.com/milind-soni/OpenMausBot/commit/111", commit: { message: "fix: first\nbody", author: { date: "2026-12-06T01:00:00Z" } } },
            { sha: "2222222bbbb", html_url: "https://github.com/milind-soni/OpenMausBot/commit/222", commit: { message: "feat: second", author: { date: "2026-12-06T02:00:00Z" } } },
          ],
        }), { status: 200 });
      }
      if (url.includes("OpenMausBot/releases/latest")) {
        return new Response(JSON.stringify({ tag_name: "v0.1.199" }), { status: 200 });
      }
      if (url.includes("opencode/releases/latest")) {
        return new Response(JSON.stringify({
          tag_name: "v2.5.0",
          published_at: "2026-12-06T03:00:00Z",
          html_url: "https://github.com/anomalyco/opencode/releases/tag/v2.5.0",
          body: "### Highlights\n- Faster MCP reconnects",
        }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const checker = createUpstreamUpgradeChecker({
      dataDir: () => dir,
      fetchFn,
      detectOpenCode: async () => ({ binary: "C:\\opencode.exe", version: "2.3.2" }),
      pinnedOpenCodeVersion: () => "2.4.5",
      now: () => 1_700_000_000_000,
    });

    const report = await checker.check({ force: true });
    expect(report.mausbot.hasUpdate).toBe(true);
    expect(report.mausbot.aheadBy).toBe(2);
    expect(report.mausbot.latestSha).toBe("2222222bbb");
    expect(report.mausbot.commits[0]?.message).toBe("feat: second");
    expect(report.opencode.hasUpdate).toBe(true);
    expect(report.opencode.pinnedBehind).toBe(true);
    expect(report.opencode.installedBehind).toBe(true);
    expect(report.opencode.latestVersion).toBe("2.5.0");

    const acked = checker.acknowledgeMausBot("2222222bbbb");
    expect(acked.mausbot.hasUpdate).toBe(false);
    expect(acked.mausbot.syncedSha).toBe("2222222bbbb");
  });
});
