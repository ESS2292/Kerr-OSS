import { describe, expect, it } from "vitest";
import {
  buildPairingDeepLink,
  normalizeRouteUrl,
  selectBestRoute,
  sortRoutesByPriority,
  type RemoteRoute,
} from "./remote-routes.ts";

describe("multi-route remote failover", () => {
  it("normalizes safe http(s) URLs and rejects unsafe schemes or embedded credentials", () => {
    expect(normalizeRouteUrl("https://kerr.ts.net/")).toBe("https://kerr.ts.net");
    expect(normalizeRouteUrl("http://192.168.1.50:3948///")).toBe("http://192.168.1.50:3948");
    expect(normalizeRouteUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeRouteUrl("https://user:secret@kerr.ts.net")).toBeNull();
  });

  it("sorts routes deterministically by local -> lan -> tailscale -> ssh -> tunnel and deduplicates", () => {
    const routes: RemoteRoute[] = [
      { id: "tun", kind: "tunnel", url: "https://tun.example.com" },
      { id: "ts", kind: "tailscale", url: "https://my-box.tail123.ts.net" },
      { id: "lan", kind: "lan", url: "http://192.168.1.42:3948/" },
      { id: "lan-dup", kind: "lan", url: "http://192.168.1.42:3948" },
      { id: "loc", kind: "local", url: "http://127.0.0.1:3948" },
    ];
    const sorted = sortRoutesByPriority(routes);
    expect(sorted.map((r) => r.kind)).toEqual(["local", "lan", "tailscale", "tunnel"]);
  });

  it("fails over cleanly from unreachable LAN to reachable Tailscale over tunnel", async () => {
    const routes: RemoteRoute[] = [
      { id: "tun", kind: "tunnel", url: "https://tun.example.com" },
      { id: "ts", kind: "tailscale", url: "https://my-box.tail123.ts.net" },
      { id: "lan", kind: "lan", url: "http://192.168.1.42:3948" },
    ];

    const { selected, results } = await selectBestRoute(routes, {
      fetchImpl: async (url) => {
        const s = String(url);
        if (s.includes("192.168.1.42")) throw new Error("EHOSTUNREACH");
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    expect(selected?.kind).toBe("tailscale");
    expect(results.map((r) => [r.route.kind, r.reachable])).toEqual([
      ["lan", false],
      ["tailscale", true],
      ["tunnel", true],
    ]);
  });

  it("builds a clean kerr://pair deep link with priority-ordered routes", () => {
    const link = buildPairingDeepLink({
      hostLabel: "dev-workstation",
      code: "PAIR-9876",
      routes: [
        { id: "tun", kind: "tunnel", url: "https://tun.example.com" },
        { id: "lan", kind: "lan", url: "http://192.168.1.42:3948" },
      ],
    });
    expect(link.startsWith("kerr://pair?")).toBe(true);
    const parsed = new URL(link);
    expect(parsed.searchParams.get("host")).toBe("dev-workstation");
    expect(parsed.searchParams.get("code")).toBe("PAIR-9876");
    expect(parsed.searchParams.getAll("route")).toEqual([
      "lan:http://192.168.1.42:3948",
      "tunnel:https://tun.example.com",
    ]);
  });
});
