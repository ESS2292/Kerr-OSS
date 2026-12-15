import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkLedger, workLedgerSnapshot, workLedgerTurnPrefix, type WorkLedgerIdentity } from "./work-ledger.ts";

const dirs: string[] = [];
const identity: WorkLedgerIdentity = { botId: "b1", threadId: "t1" };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "kerr-ledger-"));
  dirs.push(dir);
  return dir;
}

describe("work ledger", () => {
  it("writes state and an event atomically, then acknowledges the revision", () => {
    const dir = temp();
    const ledger = createWorkLedger(dir);
    const result = ledger.update(identity, { goal: "Migrate auth", phase: "verify", next: "Run tests", event: "gate added" });
    expect(result).toMatchObject({ ok: true, revision: 1 });
    const saved = ledger.get(identity)!;
    expect(saved).toMatchObject({ goal: "Migrate auth", phase: "verify", next: "Run tests", revision: 1 });
    expect(saved.events.at(-1)).toMatchObject({ phase: "verify", detail: "gate added" });
    expect(JSON.parse(readFileSync(join(dir, "work-ledger.json"), "utf8")).records["b1:t1"]).toMatchObject({ revision: 1 });
  });

  it("refuses a stale revision and a phase without an event", () => {
    const ledger = createWorkLedger(temp());
    ledger.update(identity, { goal: "g", phase: "one", event: "started" });
    expect(ledger.update(identity, { phase: "two" }, 9)).toMatchObject({ ok: false, error: "stale" });
    expect(ledger.update(identity, { phase: "two" }, 1)).toMatchObject({ ok: false, error: "event_required" });
    expect(ledger.get(identity)).toMatchObject({ phase: "one", revision: 1 });
  });

  it("rolls memory back when the durable write fails", () => {
    const dir = temp();
    const ledger = createWorkLedger(dir);
    ledger.update(identity, { goal: "g", phase: "one", event: "started" });
    // A directory at the file path makes the atomic rename fail.
    rmSync(join(dir, "work-ledger.json"));
    writeFileSync(join(dir, "work-ledger.json"), "not json");
    const blocked = createWorkLedger(dir);
    expect(blocked.update(identity, { next: "new step", event: "saved" })).toMatchObject({ ok: false, error: "storage" });
    expect(blocked.get(identity)).toBeNull();
  });

  it("isolates the same thread id under different bots", () => {
    const ledger = createWorkLedger(temp());
    ledger.update({ botId: "a", threadId: "same" }, { goal: "A", phase: "one", event: "start" });
    ledger.update({ botId: "b", threadId: "same" }, { goal: "B", phase: "one", event: "start" });
    expect(ledger.get({ botId: "a", threadId: "same" })?.goal).toBe("A");
    expect(ledger.get({ botId: "b", threadId: "same" })?.goal).toBe("B");
  });

  it("bounds snapshots and event history", () => {
    const ledger = createWorkLedger(temp());
    for (let i = 0; i < 30; i++) ledger.update(identity, { phase: `p${i}`, next: "x".repeat(100), event: `event ${i}` });
    const record = ledger.get(identity)!;
    expect(record.events.length).toBeLessThanOrEqual(20);
    expect(workLedgerSnapshot(record, 300).length).toBeLessThanOrEqual(300);
    expect(workLedgerSnapshot(record, 300)).toContain("Next:");
  });

  it("prefixes a post-compaction turn with durable work state", () => {
    const ledger = createWorkLedger(temp());
    ledger.update(identity, { goal: "Ship it", phase: "verify", next: "Run the gate", event: "gate added" });
    const prefix = workLedgerTurnPrefix(ledger.get(identity));
    expect(prefix).toContain("[Work state]");
    expect(prefix).toContain("Goal: Ship it");
    expect(prefix.endsWith("\n\n")).toBe(true);
    expect(workLedgerTurnPrefix(null)).toBe("");
  });
});