import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSessionLoops,
  createSessionLoopStore,
  nextLoopDelay,
  parseLoopCommand,
  loopDigest,
  type SessionLoop,
} from "./session-loops.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const NOW = 1_700_000_000_000;

function loop(over: Partial<SessionLoop> = {}): SessionLoop {
  return {
    id: "loop-1",
    botId: "b1",
    threadId: "t1",
    prompt: "check the deploy",
    cadence: { kind: "fixed", intervalMs: 300_000 },
    nextAt: NOW,
    ticks: 0,
    maxTicks: 100,
    forever: false,
    state: "active",
    createdAt: NOW,
    ...over,
  };
}

describe("loop command parsing", () => {
  it("parses fixed intervals and options", () => {
    expect(parseLoopCommand("5m check the deploy --times 3 --later")).toEqual({
      prompt: "check the deploy",
      intervalMs: 300_000,
      times: 3,
      forever: false,
      later: true,
      until: undefined,
    });
    expect(parseLoopCommand("1h30m check --until queue depth reaches zero")).toMatchObject({
      prompt: "check",
      intervalMs: 5_400_000,
      until: "queue depth reaches zero",
    });
  });

  it("parses self-paced loops without an interval", () => {
    expect(parseLoopCommand("keep an eye on the migration")).toMatchObject({
      prompt: "keep an eye on the migration",
      intervalMs: null,
      forever: false,
    });
  });
});

describe("loop cadence", () => {
  it("keeps a fixed interval", () => {
    expect(nextLoopDelay(loop({ cadence: { kind: "fixed", intervalMs: 300_000 } }), "same", "same", NOW)).toBe(300_000);
  });

  it("backs off self-paced loops and resets when the output changes", () => {
    const self = loop({ cadence: { kind: "self", floorMs: 60_000, ceilingMs: 900_000, currentMs: 240_000 } });
    expect(nextLoopDelay(self, "same", "same", NOW)).toBe(480_000);
    expect(nextLoopDelay(self, "same", "different", NOW)).toBe(60_000);
    expect(nextLoopDelay(loop({ cadence: { kind: "self", floorMs: 60_000, ceilingMs: 900_000, currentMs: 900_000 } }), "same", "same", NOW)).toBe(900_000);
  });

  it("uses a stable digest that ignores timestamps", () => {
    expect(loopDigest("checked at 2026-12-08T03:00:00Z")).toBe(loopDigest("checked at 2026-12-08T04:00:00Z"));
  });
});

describe("session loop store", () => {
  it("keeps one loop per thread and persists it", () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-loops-"));
    dirs.push(dir);
    const store = createSessionLoopStore(dir);
    store.upsert(loop());
    store.upsert(loop({ id: "loop-2", prompt: "new", nextAt: NOW + 1 }));
    expect(store.get("t1")).toMatchObject({ id: "loop-2", prompt: "new" });
    expect(createSessionLoopStore(dir).get("t1")).toMatchObject({ id: "loop-2", prompt: "new" });
    store.remove("t1");
    expect(store.get("t1")).toBeNull();
  });
});

describe("session loop runner", () => {
  it("passes the loop to the until judge so it can use the loop's bot", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-loops-"));
    dirs.push(dir);
    const store = createSessionLoopStore(dir);
    let judged: SessionLoop | null = null;
    const loops = createSessionLoops({
      store,
      alive: () => true,
      busy: () => false,
      goalActive: () => false,
      start: async () => "deployment is live",
      until: async (loop) => { judged = loop; return true; },
      now: () => NOW,
    });
    try {
      const command = parseLoopCommand("5m check the deploy --until deployment is live")!;
      loops.create({ botId: "b1", threadId: "t1", command });
      await vi.waitFor(() => expect(store.get("t1")?.state).toBe("done"));
      expect(judged).toMatchObject({ botId: "b1", threadId: "t1", until: "deployment is live" });
      expect(store.get("t1")?.ticks).toBe(1);
    } finally {
      loops.close();
    }
  });
});