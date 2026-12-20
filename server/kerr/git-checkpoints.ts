// Hidden Git ref checkpoints (`refs/kerr/checkpoints/<session>/<turn>`):
// Snapshots the full workspace (tracked + untracked non-ignored files) via an isolated temporary GIT_INDEX_FILE
// so the user's branch history, staging area, and working tree are never polluted.
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const CHECKPOINT_REF_PREFIX = "refs/kerr/checkpoints/";
const SAFE_SEGMENT = /^[A-Za-z0-9._-]{1,64}$/;
const FULL_REF = /^refs\/kerr\/checkpoints\/[A-Za-z0-9._-]{1,64}\/[A-Za-z0-9._-]{1,64}$/;
const GIT_TIMEOUT_MS = 15_000;

export type GitCheckpoint = {
  ref: string;
  sessionId: string;
  turnId: string;
  commit: string;
  createdAt: string;
  message: string;
};

type GitRunResult = { ok: true; stdout: string } | { ok: false; error: string };

function runGit(cwd: string, args: string[], envExtra?: NodeJS.ProcessEnv): Promise<GitRunResult> {
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        env: envExtra ? { ...process.env, ...envExtra } : process.env,
      },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, error: (stderr || err.message || "git failed").trim().slice(0, 400) });
          return;
        }
        resolve({ ok: true, stdout });
      },
    );
  });
}

function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  if (!cleaned || cleaned === "." || cleaned === ".." || cleaned.includes("..")) return fallback;
  return SAFE_SEGMENT.test(cleaned) ? cleaned : fallback;
}

export function checkpointRefName(sessionId: string, turnId: string): string {
  return `${CHECKPOINT_REF_PREFIX}${sanitizeSegment(sessionId, "session")}/${sanitizeSegment(turnId, `t-${Date.now()}`)}`;
}

export function isValidCheckpointRef(ref: string): boolean {
  return FULL_REF.test(ref) && !ref.includes("..");
}

/** Captures a workspace snapshot into a hidden Git ref without modifying HEAD, branches, or the real index. */
export async function createCheckpoint(
  cwd: string,
  sessionId: string,
  turnId: string,
  message = "Kerr checkpoint",
): Promise<{ ok: true; checkpoint: GitCheckpoint } | { ok: false; error: string }> {
  const top = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return { ok: false, error: "Not a git repository" };

  const ref = checkpointRefName(sessionId, turnId);
  const head = await runGit(cwd, ["rev-parse", "--verify", "HEAD"]);
  const tempDir = mkdtempSync(join(tmpdir(), "kerr-ckpt-idx-"));
  const tempIndex = join(tempDir, "index");
  const idxEnv = {
    GIT_INDEX_FILE: tempIndex,
    GIT_AUTHOR_NAME: "Kerr Checkpoint",
    GIT_AUTHOR_EMAIL: "checkpoint@kerr.local",
    GIT_COMMITTER_NAME: "Kerr Checkpoint",
    GIT_COMMITTER_EMAIL: "checkpoint@kerr.local",
  };

  try {
    if (head.ok) {
      const readTree = await runGit(cwd, ["read-tree", head.stdout.trim()], idxEnv);
      if (!readTree.ok) return { ok: false, error: readTree.error };
    }
    const addAll = await runGit(cwd, ["add", "-A"], idxEnv);
    if (!addAll.ok) return { ok: false, error: addAll.error };

    const treeRes = await runGit(cwd, ["write-tree"], idxEnv);
    if (!treeRes.ok) return { ok: false, error: treeRes.error };
    const treeOid = treeRes.stdout.trim();

    const commitArgs = ["commit-tree", treeOid];
    if (head.ok) commitArgs.push("-p", head.stdout.trim());
    commitArgs.push("-m", message.trim().slice(0, 240) || "Kerr checkpoint");
    const commitRes = await runGit(cwd, commitArgs, idxEnv);
    if (!commitRes.ok) return { ok: false, error: commitRes.error };
    const commitOid = commitRes.stdout.trim();

    const upd = await runGit(cwd, ["update-ref", ref, commitOid]);
    if (!upd.ok) return { ok: false, error: upd.error };

    const [, , , safeSession, safeTurn] = ref.split("/");
    return {
      ok: true,
      checkpoint: {
        ref,
        sessionId: safeSession,
        turnId: safeTurn,
        commit: commitOid,
        createdAt: new Date().toISOString(),
        message: message.trim().slice(0, 240) || "Kerr checkpoint",
      },
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/** Lists hidden Kerr checkpoints newest-first, optionally scoped to one session. */
export async function listCheckpoints(cwd: string, sessionId?: string): Promise<GitCheckpoint[]> {
  const prefix = sessionId ? `${CHECKPOINT_REF_PREFIX}${sanitizeSegment(sessionId, "session")}/` : CHECKPOINT_REF_PREFIX;
  const res = await runGit(cwd, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname)\t%(objectname)\t%(committerdate:iso-strict)\t%(subject)",
    prefix,
  ]);
  if (!res.ok) return [];
  const items: GitCheckpoint[] = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [ref, commit, createdAt, ...rest] = line.split("\t");
    if (!ref || !commit || !isValidCheckpointRef(ref)) continue;
    const [, , , sId, tId] = ref.split("/");
    items.push({ ref, sessionId: sId, turnId: tId, commit, createdAt: createdAt ?? "", message: rest.join("\t") });
  }
  return items;
}

/** Restores the working tree to a stored hidden checkpoint ref after taking an automatic safety snapshot. */
export async function restoreCheckpoint(
  cwd: string,
  ref: string,
  options: { saveSafetySnapshot?: boolean } = {},
): Promise<{ ok: true; restoredRef: string; safetyRef?: string } | { ok: false; error: string }> {
  if (!isValidCheckpointRef(ref)) return { ok: false, error: "Invalid checkpoint ref" };
  const verified = await runGit(cwd, ["rev-parse", "--verify", `${ref}^{commit}`]);
  if (!verified.ok) return { ok: false, error: "Checkpoint ref not found" };

  const top = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return { ok: false, error: "Not a git repository" };
  const repoRoot = top.stdout.trim();

  let safetyRef: string | undefined;
  if (options.saveSafetySnapshot !== false) {
    const [, , , sId] = ref.split("/");
    const safety = await createCheckpoint(cwd, sId, `pre-restore-${Date.now()}`, `Safety snapshot before restoring ${ref}`);
    if (safety.ok) safetyRef = safety.checkpoint.ref;
  }

  // Replace working tree files from checkpoint tree without touching HEAD or creating commits on the user's branch.
  const checkout = await runGit(repoRoot, ["checkout", ref, "--", "."]);
  if (!checkout.ok) return { ok: false, error: checkout.error };

  // Remove any tracked or untracked non-ignored files that did not exist in the checkpoint snapshot.
  const [listedOthers, listedTracked, listedThen] = await Promise.all([
    runGit(repoRoot, ["ls-files", "--others", "--exclude-standard"]),
    runGit(repoRoot, ["ls-files"]),
    runGit(repoRoot, ["ls-tree", "-r", "--name-only", ref]),
  ]);
  if (listedThen.ok) {
    const allowed = new Set(listedThen.stdout.split(/\r?\n/).filter(Boolean));
    const currentFiles = new Set<string>([
      ...(listedOthers.ok ? listedOthers.stdout.split(/\r?\n/).filter(Boolean) : []),
      ...(listedTracked.ok ? listedTracked.stdout.split(/\r?\n/).filter(Boolean) : []),
    ]);
    for (const rel of currentFiles) {
      if (!allowed.has(rel) && !rel.startsWith("..") && !rel.includes("\0")) {
        rmSync(join(repoRoot, rel), { recursive: true, force: true });
      }
    }
  }
  // Reset index back to HEAD so restored working-tree changes appear cleanly as unstaged diff vs HEAD.
  await runGit(repoRoot, ["reset", "-q", "HEAD"]);
  return { ok: true, restoredRef: ref, ...(safetyRef ? { safetyRef } : {}) };
}

/** Prunes old checkpoints for a session, keeping the newest `keep` refs. */
export async function pruneCheckpoints(cwd: string, sessionId: string, keep = 20): Promise<number> {
  const all = await listCheckpoints(cwd, sessionId);
  const toDelete = all.slice(Math.max(0, keep));
  let deleted = 0;
  for (const ckpt of toDelete) {
    const res = await runGit(cwd, ["update-ref", "-d", ckpt.ref]);
    if (res.ok) deleted += 1;
  }
  return deleted;
}
