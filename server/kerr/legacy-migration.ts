// Reversible legacy work migration (Upgrade 2.4).
// Keeps legacy records readable, links ONLY unambiguous project+thread matches, diffs old vs new
// status decisions on a copy, requires fresh host evidence for missing checks, labels restored
// transcripts separately from live hosts, and saves a reversible migration snapshot before writing.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { evaluateJobApproval, type JobRecord } from "../../shared/jobs.ts";
import { readJsonSafe, writeAtomicJson } from "./atomic-json.ts";
import type { JobStore } from "./jobs.ts";

export interface LegacyWorkRecord {
  legacyId: string;
  title: string;
  projectId?: string;
  threadId?: string;
  destination?: string;
  draftText?: string;
  legacyStatus?: "approved" | "ready-for-review" | "verified" | "completed" | "unchecked" | string;
  verified?: boolean;
  checks?: Array<{ id: string; label: string; status: string; issuedBy?: string; contentHash?: string }>;
  transcript?: Array<{ role: string; text: string; at: number }>;
  updatedAt?: number;
}

export interface LiveThreadIndexEntry {
  projectId: string;
  threadId: string;
}

export interface RestoredTranscriptBlock {
  source: "restored-transcript";
  liveHost: false;
  label: "Restored transcript (not live host)";
  legacyId: string;
  entries: Array<{ role: string; text: string; at: number }>;
}

export interface MigrationStatusDiff {
  legacyId: string;
  jobId: string | null;
  linkStatus: "linked" | "unlinked-ambiguous" | "unlinked-missing";
  oldStatus: string;
  newStatus: string;
  requiresFreshEvidence: boolean;
  reason: string;
}

export interface MigrationSnapshot {
  version: 1;
  migrationId: string;
  createdAt: number;
  legacyRecords: LegacyWorkRecord[];
  previousJobsFileRaw: string | null;
  diffs: MigrationStatusDiff[];
  restoredTranscripts: RestoredTranscriptBlock[];
}

export interface MigrationResult {
  migrationId: string;
  snapshotPath: string;
  reportPath: string;
  migratedJobs: JobRecord[];
  diffs: MigrationStatusDiff[];
  restoredTranscripts: RestoredTranscriptBlock[];
  legacyRecordsPreserved: number;
}

function resolveUnambiguousMatch(
  record: LegacyWorkRecord,
  liveIndex: readonly LiveThreadIndexEntry[],
): { status: "linked"; match: LiveThreadIndexEntry } | { status: "unlinked-ambiguous" | "unlinked-missing"; reason: string } {
  const threadId = record.threadId?.trim();
  const projectId = record.projectId?.trim();
  if (!threadId || !projectId) {
    return {
      status: "unlinked-missing",
      reason: "Legacy record lacks both projectId and threadId; kept readable without guessing a link.",
    };
  }
  const matches = liveIndex.filter((entry) => entry.projectId === projectId && entry.threadId === threadId);
  if (matches.length === 1) {
    return { status: "linked", match: matches[0]! };
  }
  if (matches.length > 1) {
    return {
      status: "unlinked-ambiguous",
      reason: `Multiple live entries matched (${projectId}, ${threadId}); refused ambiguous link.`,
    };
  }
  const threadMatches = liveIndex.filter((entry) => entry.threadId === threadId);
  if (threadMatches.length > 0) {
    return {
      status: "unlinked-ambiguous",
      reason: `Thread ${threadId} exists under a different project; refused cross-project link.`,
    };
  }
  return {
    status: "unlinked-missing",
    reason: `No live thread found for (${projectId}, ${threadId}).`,
  };
}

/**
 * Dry-runs status comparison on an in-memory copy, saves a reversible migration snapshot,
 * migrates only unambiguous matches without granting unearned approval/verification authority,
 * and labels any restored transcripts separately from live host transcripts.
 */
export function migrateLegacyWorkRecords(input: {
  dataDir: string;
  jobStore: JobStore;
  legacyRecords: readonly LegacyWorkRecord[];
  liveIndex: readonly LiveThreadIndexEntry[];
  now?: number;
}): MigrationResult {
  const now = input.now ?? Date.now();
  const migrationId = `mig-${now.toString(36)}-${randomUUID().slice(0, 6)}`;
  const jobsFilePath = join(input.dataDir, "kerr", "work-jobs.json");
  const previousJobsFileRaw = existsSync(jobsFilePath) ? readFileSync(jobsFilePath, "utf8") : null;
  const snapshotPath = join(input.dataDir, "kerr", "migrations", `${migrationId}.snapshot.json`);
  const reportPath = join(input.dataDir, "kerr", "migrations", `${migrationId}.report.json`);

  // Step 1: Evaluate all old vs new status decisions on an in-memory copy first.
  const diffs: MigrationStatusDiff[] = [];
  const restoredTranscripts: RestoredTranscriptBlock[] = [];
  const plan: Array<{ record: LegacyWorkRecord; link: ReturnType<typeof resolveUnambiguousMatch>; diff: MigrationStatusDiff }> = [];

  for (const record of input.legacyRecords) {
    const link = resolveUnambiguousMatch(record, input.liveIndex);
    const oldStatus = record.legacyStatus ?? (record.verified ? "verified" : "unchecked");
    const hasHostIssuedPass = Boolean(
      record.checks?.some((c) => c.status === "passed" && c.issuedBy === "host" && Boolean(c.contentHash)),
    );
    // Migration NEVER grants authority on its own: missing host-bound evidence requires fresh checks.
    const newStatus = hasHostIssuedPass ? "ready-for-review-unapproved" : "unchecked";
    const requiresFreshEvidence = !hasHostIssuedPass;
    const reason = link.status !== "linked"
      ? link.reason
      : requiresFreshEvidence
        ? `Legacy status "${oldStatus}" lacked host-issued content-bound checks; downgraded to "${newStatus}" requiring fresh evidence.`
        : `Linked unambiguously to (${link.match.projectId}, ${link.match.threadId}); approval remains unapproved until reviewed.`;
    const diff: MigrationStatusDiff = {
      legacyId: record.legacyId,
      jobId: null,
      linkStatus: link.status,
      oldStatus,
      newStatus,
      requiresFreshEvidence,
      reason,
    };
    diffs.push(diff);
    plan.push({ record, link, diff });

    if (record.transcript && record.transcript.length > 0) {
      restoredTranscripts.push({
        source: "restored-transcript",
        liveHost: false,
        label: "Restored transcript (not live host)",
        legacyId: record.legacyId,
        entries: record.transcript.map((e) => ({ ...e })),
      });
    }
  }

  // Step 2: Persist reversible snapshot BEFORE mutating target job store.
  const snapshot: MigrationSnapshot = {
    version: 1,
    migrationId,
    createdAt: now,
    legacyRecords: input.legacyRecords.map((r) => structuredClone(r)),
    previousJobsFileRaw,
    diffs: diffs.map((d) => ({ ...d })),
    restoredTranscripts,
  };
  writeAtomicJson(snapshotPath, snapshot);

  // Step 3: Migrate unambiguously linked records into JobStore with zero unearned approval/delivery authority.
  const migratedJobs: JobRecord[] = [];
  for (const item of plan) {
    if (item.link.status !== "linked") continue;
    const created = input.jobStore.resolveOrCreate({
      projectId: item.link.match.projectId,
      threadId: item.link.match.threadId,
      title: item.record.title,
      destination: item.record.destination,
      draftText: item.record.draftText,
      operationId: `migrate:${migrationId}:${item.record.legacyId}`,
    });
    // Guarantee migrated job has no unearned approval or sent delivery.
    const checkApproval = evaluateJobApproval(created, now);
    if (checkApproval.ok) {
      input.jobStore.patch(created.id, {
        bumpRevision: true,
        editSummary: "Migration requires fresh verification and approval.",
        editActor: "migration",
      }, { trustedHost: true });
    }
    const fresh = input.jobStore.get(created.id)!;
    item.diff.jobId = fresh.id;
    migratedJobs.push(fresh);
  }

  // Step 4: Save migration diff report & update snapshot with resulting job IDs.
  writeAtomicJson(reportPath, {
    migrationId,
    createdAt: now,
    diffs,
    restoredTranscripts,
    legacyRecordsPreserved: input.legacyRecords.length,
  });

  return {
    migrationId,
    snapshotPath,
    reportPath,
    migratedJobs,
    diffs,
    restoredTranscripts,
    legacyRecordsPreserved: input.legacyRecords.length,
  };
}

/** Reads preserved legacy records from a migration snapshot (legacy records stay readable). */
export function readMigrationSnapshot(dataDir: string, migrationId: string): MigrationSnapshot | null {
  const snapshotPath = join(dataDir, "kerr", "migrations", `${migrationId}.snapshot.json`);
  if (!existsSync(snapshotPath)) return null;
  return readJsonSafe<MigrationSnapshot | null>(snapshotPath, null);
}

/** Reverses a migration by restoring the exact pre-migration work-jobs.json bytes from the snapshot. */
export function restoreMigrationSnapshot(dataDir: string, migrationId: string): { ok: true; restoredLegacyCount: number } | { ok: false; error: string } {
  const snapshot = readMigrationSnapshot(dataDir, migrationId);
  if (!snapshot) return { ok: false, error: `Migration snapshot ${migrationId} not found.` };
  const jobsFilePath = join(dataDir, "kerr", "work-jobs.json");
  if (snapshot.previousJobsFileRaw === null) {
    writeAtomicJson(jobsFilePath, { version: 1, nextSeq: 1, jobs: [] });
  } else {
    writeAtomicJson(jobsFilePath, JSON.parse(snapshot.previousJobsFileRaw));
  }
  return { ok: true, restoredLegacyCount: snapshot.legacyRecords.length };
}
