import { describe, expect, it } from "vitest";
import { loadCommunityPacks, readIndex } from "./community-packs";
import { BUILT_IN_PACKS } from "./packs";

const valid = { ...BUILT_IN_PACKS[0]!, id: "community-example", name: "Community example" };

describe("community packs from the public repo", () => {
  it("keeps valid packs and counts the rest, never shadowing a built-in pack", () => {
    const builtIns = new Set(BUILT_IN_PACKS.map((p) => p.id));
    const read = readIndex({ packs: [valid, { id: "broken" }, BUILT_IN_PACKS[0], valid] }, builtIns);
    expect(read.packs.map((p) => p.id)).toEqual(["community-example"]);
    expect(read.rejected).toBe(3);
  });

  it("accepts every pack in the repo's own community/packs/index.json", async () => {
    const { readFileSync } = await import("node:fs");
    const body = JSON.parse(readFileSync(new URL("../community/packs/index.json", import.meta.url), "utf8")) as { packs: unknown[] };
    const read = readIndex(body, new Set(BUILT_IN_PACKS.map((p) => p.id)));
    expect(read.rejected).toBe(0);
    expect(read.packs.length).toBe(body.packs.length);
  });

  it("treats a missing list as empty and a network failure as a plain message", async () => {
    const missing = await loadCommunityPacks(new Set(), (async () => new Response("", { status: 404 })) as typeof fetch);
    expect(missing).toEqual({ packs: [], rejected: 0, error: null });
    const offline = await loadCommunityPacks(new Set(), (async () => { throw new TypeError("fetch failed"); }) as typeof fetch);
    expect(offline.error).toMatch(/could not load/);
  });
});
