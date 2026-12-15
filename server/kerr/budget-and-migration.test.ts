import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { evaluateJobApproval } from "../../shared/jobs.ts";
import { createBudgetStore, formatBudgetSpend } from "./budget-reservations.ts";
import { createJobStore } from "./jobs.ts";
import { migrateLegacyWorkRecords, readMigrationSnapshot, restoreMigrationSnapshot } from "./legacy-migration.ts";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kerr-b2-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("2.3 atomic shared budget reservations", () => {
  it("races two children when one unit remains, persists totals across restart, releases unused reservations, and holds metered work on unknown usage", async () => {
    const dir = tempDir();
    const store1 = createBudgetStore(dir, () => 1_000);
    store1.initAccount({
      parentId: "JOB-001",
      metered: true,
      limitUsd: 1.0,
      maxTurns: 2,
      maxRetries: 1,
      maxDepth: 2,
      deadlineAt: 10_000,
    });

    // Enforce depth and deadline atomically before reserving.
    expect(store1.reserve({
      parentId: "JOB-001",
      childId: "too-deep",
      operationId: "op-deep",
      spendUsd: 0.1,
      turns: 1,
      depth: 3,
    }, 1_500)).toMatchObject({ ok: false, code: "depth_exceeded" });

    expect(store1.reserve({
      parentId: "JOB-001",
      childId: "late-child",
      operationId: "op-late",
      spendUsd: 0.1,
      turns: 1,
      depth: 1,
      deadlineAt: 20_000,
    }, 1_500)).toMatchObject({ ok: false, code: "deadline_exceeded" });

    // Race two children concurrently for the single remaining $1.00 budget unit!
    const [rA, rB] = await Promise.all([
      Promise.resolve().then(() => store1.reserve({
        parentId: "JOB-001",
        childId: "child-A",
        operationId: "op-child-A",
        spendUsd: 0.8,
        turns: 1,
        retries: 1,
        depth: 1,
      }, 2_000)),
      Promise.resolve().then(() => store1.reserve({
        parentId: "JOB-001",
        childId: "child-B",
        operationId: "op-child-B",
        spendUsd: 0.8,
        turns: 1,
        retries: 1,
        depth: 1,
      }, 2_000)),
    ]);

    const winners = [rA, rB].filter((r) => r.ok);
    const losers = [rA, rB].filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    const winner = winners[0]!;
    if (!winner.ok) return;

    // Reload across simulated restart: reservation persists and blocks child B.
    const store2 = createBudgetStore(dir, () => 2_500);
    expect(store2.summarize("JOB-001")).toMatchObject({
      reservedUsd: 0.8,
      remainingUsd: 0.2,
      reservedTurns: 1,
      remainingTurns: 1,
    });

    // Settle winner once with actualSpendUsd=0.35 (releases $0.45 unused back to parent); settling twice is idempotent!
    const s1 = store2.settle({
      parentId: "JOB-001",
      reservationId: winner.reservation.id,
      operationId: "op-child-A",
      actualSpendUsd: 0.35,
      actualTurns: 1,
      actualRetries: 0,
    }, 3_000);
    expect(s1.ok).toBe(true);
    const s2 = store2.settle({
      parentId: "JOB-001",
      reservationId: winner.reservation.id,
      operationId: "op-child-A",
      actualSpendUsd: 0.35,
      actualTurns: 1,
      actualRetries: 0,
    }, 3_100);
    expect(s2.ok).toBe(true);
    if (s2.ok) expect(s2.duplicate).toBe(true);

    // Reload again after restart: spent is $0.35 (not double-charged) and $0.65 remains.
    const store3 = createBudgetStore(dir, () => 4_000);
    expect(store3.summarize("JOB-001")).toMatchObject({
      spentUsd: 0.35,
      reservedUsd: 0,
      remainingUsd: 0.65,
      usedTurns: 1,
      remainingTurns: 1,
    });

    // Reserve a second child, then release it unused -> pool returns cleanly.
    const rC = store3.reserve({
      parentId: "JOB-001",
      childId: "child-C",
      operationId: "op-child-C",
      spendUsd: 0.5,
      turns: 1,
      depth: 1,
    }, 4_500);
    expect(rC.ok).toBe(true);
    if (!rC.ok) return;
    store3.release("JOB-001", rC.reservation.id, 4_600);
    expect(store3.summarize("JOB-001")).toMatchObject({ reservedUsd: 0, remainingUsd: 0.65, remainingTurns: 1 });

    // Missing usage MUST display "unknown" (never $0) and hold further metered work!
    const rD = store3.reserve({
      parentId: "JOB-001",
      childId: "child-D",
      operationId: "op-child-D",
      spendUsd: 0.5,
      turns: 1,
      depth: 1,
    }, 5_000);
    expect(rD.ok).toBe(true);
    if (!rD.ok) return;
    const settledUnknown = store3.settle({
      parentId: "JOB-001",
      reservationId: rD.reservation.id,
      operationId: "op-child-D",
      actualSpendUsd: null,
      actualTurns: 1,
      usageKnown: false,
    }, 5_200);
    expect(settledUnknown.ok).toBe(true);
    if (settledUnknown.ok) {
      expect(settledUnknown.summary.usageStatus).toBe("unknown");
      expect(settledUnknown.summary.displaySpend).toBe("unknown");
      expect(settledUnknown.summary.heldForUnknownUsage).toBe(true);
    }
    expect(formatBudgetSpend(null, "unknown")).toBe("unknown");

    // Next metered reservation MUST be held!
    const held = store3.reserve({
      parentId: "JOB-001",
      childId: "child-E",
      operationId: "op-child-E",
      spendUsd: 0.01,
      turns: 0,
      depth: 1,
    }, 5_500);
    expect(held).toMatchObject({ ok: false, code: "allowance_unknown" });
  });
});

describe("2.4 reversible legacy work migration", () => {
  it("links only unambiguous matches, downgrades missing checks without authority, labels restored transcripts, and reverses cleanly", () => {
    const dir = tempDir();
    const jobStore = createJobStore(dir, () => 1_000);
    // Pre-existing live job to verify rollback restores exact prior store state.
    const existing = jobStore.resolveOrCreate({ projectId: "proj-1", threadId: "t-existing", title: "Live Job" });

    const migration = migrateLegacyWorkRecords({
      dataDir: dir,
      jobStore,
      liveIndex: [
        { projectId: "proj-1", threadId: "t-leg-1" },
        { projectId: "proj-2", threadId: "t-cross" },
      ],
      legacyRecords: [
        {
          legacyId: "leg-1",
          projectId: "proj-1",
          threadId: "t-leg-1",
          title: "Legacy approved draft",
          destination: "client@example.test",
          draftText: "Old quote text",
          legacyStatus: "approved",
          verified: true,
          transcript: [{ role: "assistant", text: "Earlier conversation", at: 500 }],
        },
        {
          legacyId: "leg-cross",
          projectId: "proj-1",
          threadId: "t-cross", // belongs to proj-2 -> ambiguous/cross-project!
          title: "Wrong project record",
          legacyStatus: "verified",
        },
        {
          legacyId: "leg-missing",
          threadId: "t-orphan", // missing projectId
          title: "Orphan record",
          legacyStatus: "completed",
        },
      ],
      now: 2_000,
    });

    // Only the unambiguous (proj-1, t-leg-1) match is migrated.
    expect(migration.migratedJobs).toHaveLength(1);
    const migrated = migration.migratedJobs[0]!;
    expect(migrated.projectId).toBe("proj-1");
    expect(migrated.threadId).toBe("t-leg-1");
    // Migration MUST NOT grant approval or delivery authority without fresh checks!
    expect(evaluateJobApproval(migrated, 2_000).ok).toBe(false);
    expect(migrated.delivery).toBe("unsent");

    // Diff log records the downgrade and the two unlinked records.
    expect(migration.diffs).toEqual(expect.arrayContaining([
      expect.objectContaining({ legacyId: "leg-1", linkStatus: "linked", oldStatus: "approved", newStatus: "unchecked", requiresFreshEvidence: true }),
      expect.objectContaining({ legacyId: "leg-cross", linkStatus: "unlinked-ambiguous", jobId: null }),
      expect.objectContaining({ legacyId: "leg-missing", linkStatus: "unlinked-missing", jobId: null }),
    ]));

    // Restored transcript is labeled separately from a live host.
    expect(migration.restoredTranscripts).toHaveLength(1);
    expect(migration.restoredTranscripts[0]).toMatchObject({
      source: "restored-transcript",
      liveHost: false,
      label: "Restored transcript (not live host)",
    });

    // Legacy records remain readable in snapshot.
    const snap = readMigrationSnapshot(dir, migration.migrationId);
    expect(snap?.legacyRecords).toHaveLength(3);

    // Reversing the migration restores exact pre-migration job store!
    const reversed = restoreMigrationSnapshot(dir, migration.migrationId);
    expect(reversed).toEqual({ ok: true, restoredLegacyCount: 3 });
    const reloadedStore = createJobStore(dir, () => 3_000);
    expect(reloadedStore.list().map((j) => j.id)).toEqual([existing.id]);
  });
});
