import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "kerr.css"), "utf8");

describe("model switcher placement", () => {
  it("anchors the header popover to the trigger's right edge", () => {
    const rule = css.match(/^\.switcher-panel\s*\{([^}]*)\}/m)?.[1] ?? "";
    expect(rule).toMatch(/left:\s*auto/);
    expect(rule).toMatch(/right:\s*0/);
  });
});
