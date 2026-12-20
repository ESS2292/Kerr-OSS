import { describe, expect, it } from "vitest";
import { CommandOutputHub } from "./command-output-hub.ts";

describe("CommandOutputHub", () => {
  it("streams chunks to live subscribers and replays snapshots with afterSeq cursor", () => {
    const hub = new CommandOutputHub({ maxBytesPerChannel: 8192 });
    const received: string[] = [];
    const unsub = hub.subscribe("cmd-1", (chunk) => received.push(chunk.text));

    const c1 = hub.append("cmd-1", "line 1\n", "stdout", 100);
    const c2 = hub.append("cmd-1", "err 2\n", "stderr", 101);
    unsub();
    hub.append("cmd-1", "line 3\n", "stdout", 102);

    expect(received).toEqual(["line 1\n", "err 2\n"]);
    expect(c1?.seq).toBe(1);
    expect(c2?.seq).toBe(2);

    const full = hub.snapshot("cmd-1");
    expect(full.chunks.map((c) => c.text)).toEqual(["line 1\n", "err 2\n", "line 3\n"]);
    expect(full.truncatedBytes).toBe(0);

    const delta = hub.snapshot("cmd-1", 1);
    expect(delta.chunks.map((c) => c.seq)).toEqual([2, 3]);
  });

  it("enforces bounded per-channel byte caps and tracks truncatedBytes", () => {
    const hub = new CommandOutputHub({ maxBytesPerChannel: 4096, maxChannels: 4 });
    for (let i = 0; i < 40; i++) {
      hub.append("noisy", `${String(i).padStart(4, "0")}:${"x".repeat(250)}\n`);
    }
    const snap = hub.snapshot("noisy");
    expect(snap.totalBytes).toBeLessThanOrEqual(4096);
    expect(snap.truncatedBytes).toBeGreaterThan(0);
    // Newest chunk must still be present in the ring buffer tail.
    expect(snap.chunks[snap.chunks.length - 1]?.text.startsWith("0039:")).toBe(true);
  });

  it("evicts least-recently-used channels and ignores writes after close", () => {
    const hub = new CommandOutputHub({ maxChannels: 4 });
    for (let i = 1; i <= 6; i++) {
      hub.append(`ch-${i}`, `hello ${i}`);
    }
    expect(hub.stats().channels).toBe(4);
    expect(hub.snapshot("ch-1").chunks).toEqual([]);
    expect(hub.snapshot("ch-6").chunks.length).toBe(1);

    hub.close("ch-6");
    expect(hub.append("ch-6", "after close")).toBeNull();
    expect(hub.snapshot("ch-6").closed).toBe(true);
  });
});
