import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deliverPacket, diffPackets, previousPacket, readPackets, settlePacket } from "./handoff-packets.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const dir = () => { const d = mkdtempSync(join(tmpdir(), "kerr-packets-")); roots.push(d); return d; };
const agents = ["head", "qa"];

describe("handoff packets", () => {
  it("records a repeated delivery once and versions a changed one", () => {
    const d = dir();
    const first = { from: "head", to: "qa", thread: "t1", scope: "Check all desktop platforms", constraints: ["Sample settings fixture"], pinned: ["Preserve the existing model route"] };
    const a = deliverPacket(d, first, agents, 1);
    const again = deliverPacket(d, first, agents, 2);
    expect(again).toMatchObject({ ok: true, duplicate: true });
    expect(readPackets(d)).toHaveLength(1);
    const b = deliverPacket(d, { ...first, scope: "Check Windows first", constraints: ["Sample settings fixture", "Keyboard-only acceptance step"] }, agents, 3);
    expect(b.ok && b.packet.revision).toBe(2);
    if (!a.ok || !b.ok) throw new Error("delivery failed");
    expect(diffPackets(previousPacket(readPackets(d), b.packet), b.packet)).toEqual({
      added: ["Keyboard-only acceptance step"], removed: [], pinnedAdded: [], pinnedRemoved: [],
      scope: { before: "Check all desktop platforms", after: "Check Windows first" },
    });
  });
  it("keeps a returned packet with its author until a revision arrives, and refuses bad input", () => {
    const d = dir();
    const out = deliverPacket(d, { from: "head", to: "qa", scope: "Review", constraints: [] }, agents);
    if (!out.ok) throw new Error(out.error);
    expect(settlePacket(d, out.packet.id, "returned", "Which fixture?")).toMatchObject({ status: "returned", returnNote: "Which fixture?" });
    expect(settlePacket(d, out.packet.id, "acknowledged")).toBeNull();
    expect(deliverPacket(d, { from: "head", to: "head", scope: "x" }, agents).ok).toBe(false);
    expect(deliverPacket(d, { from: "head", to: "qa", scope: " " }, agents).ok).toBe(false);
  });
});
