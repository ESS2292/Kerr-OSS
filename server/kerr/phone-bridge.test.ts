import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  KerrPhoneBridge,
  detectLocalPhoneUrls,
  extractQuickTunnelUrl,
  resolveCloudflared,
} from "./phone-bridge.ts";

function fakeChild() {
  const child = new EventEmitter() as ChildProcess & EventEmitter;
  child.stdout = new EventEmitter() as ChildProcess["stdout"];
  child.stderr = new EventEmitter() as ChildProcess["stderr"];
  Object.defineProperty(child, "exitCode", { value: null, writable: true });
  child.kill = vi.fn(() => {
    Object.defineProperty(child, "exitCode", { value: 0, writable: true });
    child.emit("exit", 0, "SIGTERM");
    return true;
  }) as ChildProcess["kill"];
  return child;
}

describe("extractQuickTunnelUrl", () => {
  it("extracts trycloudflare.com URLs from cloudflared stderr banner", () => {
    const line = "2026-12-06T03:00:00Z INF |  https://Alpha-Beta-123.trycloudflare.com  |";
    expect(extractQuickTunnelUrl(line)).toBe("https://alpha-beta-123.trycloudflare.com");
  });

  it("ignores non-quick-tunnel URLs", () => {
    expect(extractQuickTunnelUrl("https://example.com/foo")).toBeNull();
  });
});

describe("resolveCloudflared", () => {
  it("finds bundled binary relative to packaged server module when resourcesPath is absent", () => {
    const found = resolveCloudflared({
      platform: "win32",
      arch: "x64",
      env: {},
      resourcesPath: undefined,
      moduleDir: "C:\\app\\resources\\server",
      cwd: "C:\\work",
      exists: (p) => p.replace(/\//g, "\\").toLowerCase() === "c:\\app\\resources\\cloudflared\\cloudflared.exe",
    });
    expect(found).toContain("cloudflared.exe");
  });

  it("finds dev dist-native binary when packaged path is absent", () => {
    const found = resolveCloudflared({
      platform: "win32",
      arch: "x64",
      env: {},
      resourcesPath: undefined,
      moduleDir: "C:\\repo\\server\\kerr",
      cwd: "C:\\repo",
      exists: (p) => p.replace(/\//g, "\\").toLowerCase().endsWith("dist-native\\cloudflared\\win32-x64\\cloudflared.exe"),
    });
    expect(found).toContain("win32-x64");
  });
});

describe("detectLocalPhoneUrls", () => {
  it("orders Tailscale addresses ahead of LAN and skips loopback", () => {
    const hints = detectLocalPhoneUrls(8799, {
      lo: [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: true, cidr: "127.0.0.1/8" }],
      "Wi-Fi": [{ address: "192.168.1.42", netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:01", internal: false, cidr: "192.168.1.42/24" }],
      Tailscale: [{ address: "100.88.10.4", netmask: "255.255.255.255", family: "IPv4", mac: "00:00:00:00:00:02", internal: false, cidr: "100.88.10.4/32" }],
    });
    expect(hints.map((h) => [h.kind, h.url])).toEqual([
      ["tailscale", "http://100.88.10.4:8799/kerr.html#phone"],
      ["lan", "http://192.168.1.42:8799/kerr.html#phone"],
    ]);
  });
});

describe("KerrPhoneBridge", () => {
  it("starts cloudflared, resolves once the HTTPS URL is printed, and stops cleanly", async () => {
    const child = fakeChild();
    const spawnFn = vi.fn(() => child) as unknown as typeof import("node:child_process").spawn;
    const bridge = new KerrPhoneBridge({
      port: () => 8799,
      resolveBinary: () => "C:\\cloudflared.exe",
      spawnFn,
      localUrls: () => [],
      now: () => 1700000000000,
    });

    const startPromise = bridge.start();
    expect(bridge.status().state).toBe("starting");
    child.stderr?.emit("data", Buffer.from("INF | https://kerr-test-99.trycloudflare.com |\n"));
    const live = await startPromise;
    expect(live.state).toBe("live");
    expect(live.url).toBe("https://kerr-test-99.trycloudflare.com");
    expect(live.startedAt).toBe(1700000000000);
    expect(spawnFn).toHaveBeenCalledTimes(1);

    // Calling start() again while live reuses the existing tunnel.
    const again = await bridge.start();
    expect(again.url).toBe("https://kerr-test-99.trycloudflare.com");
    expect(spawnFn).toHaveBeenCalledTimes(1);

    const stopped = bridge.stop();
    expect(stopped.state).toBe("stopped");
    expect(stopped.url).toBeNull();
    expect(child.kill).toHaveBeenCalled();
  });

  it("reports a clear error when cloudflared is unavailable", async () => {
    const bridge = new KerrPhoneBridge({
      port: () => 8799,
      resolveBinary: () => null,
      localUrls: () => [],
    });
    const result = await bridge.start();
    expect(result.state).toBe("error");
    expect(result.hasCloudflared).toBe(false);
    expect(result.error).toContain("cloudflared");
  });
});
