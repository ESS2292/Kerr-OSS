// Kerr change review: every engine's edits as per-hunk diffs against the checkpoint taken before each turn, with
// per-hunk reject and whole-checkpoint restore. Works on the shadow repository in server/checkpoints.ts, so the user's
// own .git is never read or written, and it reaches only folders that were already checkpointed.
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { snapshot, withShadow } from "../checkpoints.ts";

const COMMIT = /^[0-9a-f]{40}$/;

export interface Hunk {
  id: string;
  header: string;
  lines: string[];
}

export interface FileChange {
  path: string;
  status: "added" | "deleted" | "modified";
  binary: boolean;
  hunks: Hunk[];
  /** The file's diff header, kept to rebuild a single-hunk patch. */
  head: string;
}

export interface Checkpoint {
  hash: string;
  at: number;
}

export function turnLabel(threadId: string): string {
  return `turn ${threadId.slice(0, 8)}`;
}

export function parseUnifiedDiff(text: string): FileChange[] {
  const files: FileChange[] = [];
  let file: FileChange | null = null;
  let hunk: Hunk | null = null;
  const headLines: string[] = [];
  const close = () => {
    if (hunk && file) file.hunks.push(withId(file.path, hunk));
    hunk = null;
  };
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      close();
      if (file) files.push(file);
      const path = line.slice("diff --git ".length).split(" b/").at(-1) ?? "";
      file = { path, status: "modified", binary: false, hunks: [], head: "" };
      headLines.length = 0;
      headLines.push(line);
      continue;
    }
    if (!file) continue;
    if (line.startsWith("@@")) {
      close();
      if (!file.head) file.head = headLines.join("\n");
      hunk = { id: "", header: line, lines: [] };
      continue;
    }
    if (hunk) {
      if (line.startsWith("+") || line.startsWith("-") || line.startsWith(" ") || line.startsWith("\\")) hunk.lines.push(line);
      continue;
    }
    headLines.push(line);
    if (line.startsWith("new file mode")) file.status = "added";
    else if (line.startsWith("deleted file mode")) file.status = "deleted";
    else if (line.startsWith("Binary files")) file.binary = true;
  }
  close();
  if (file) {
    if (!file.head) file.head = headLines.join("\n");
    files.push(file);
  }
  return files;
}

function withId(path: string, hunk: Hunk): Hunk {
  const id = createHash("sha1").update(`${path}\n${hunk.header}\n${hunk.lines.join("\n")}`).digest("hex").slice(0, 12);
  return { ...hunk, id };
}

export function singleHunkPatch(file: FileChange, hunk: Hunk): string {
  return `${file.head}\n${hunk.header}\n${hunk.lines.join("\n")}\n`;
}

export async function listCheckpoints(botId: string, cwd: string, threadId: string): Promise<Checkpoint[] | null> {
  return withShadow(botId, cwd, async (git) => {
    const log = await git(["log", "--format=%H%x1f%ct%x1f%s", "-n", "500"]).catch(() => "");
    return log.split("\n").filter(Boolean).map((row) => row.split("\x1f"))
      .filter(([, , subject]) => subject === turnLabel(threadId))
      .map(([hash, at]) => ({ hash: hash!, at: Number(at) * 1000 }));
  });
}

/** What changed in the folder since checkpoint `from`, as files and hunks. */
export async function changesSince(botId: string, cwd: string, from: string): Promise<FileChange[] | null> {
  if (!COMMIT.test(from)) return null;
  return withShadow(botId, cwd, async (git) => parseUnifiedDiff(await git(["diff", "--cached", "--no-color", "--no-renames", "--no-ext-diff", "-U3", from])));
}

export type RejectResult = { ok: true } | { ok: false; reason: "not-found" | "conflict" | "binary" | "unavailable" };

/** Undo one hunk in the working folder, only when it still applies cleanly in reverse. */
export async function rejectHunk(botId: string, cwd: string, from: string, hunkId: string): Promise<RejectResult> {
  if (!COMMIT.test(from)) return { ok: false, reason: "not-found" };
  const result = await withShadow<RejectResult>(botId, cwd, async (git) => {
    const files = parseUnifiedDiff(await git(["diff", "--cached", "--no-color", "--no-renames", "--no-ext-diff", "-U3", from]));
    for (const file of files) {
      const hunk = file.hunks.find((entry) => entry.id === hunkId);
      if (!hunk) continue;
      if (file.binary) return { ok: false, reason: "binary" };
      const patch = singleHunkPatch(file, hunk);
      try {
        await git(["apply", "--reverse", "--check", "--recount", "-"], patch);
      } catch {
        return { ok: false, reason: "conflict" };
      }
      await git(["apply", "--reverse", "--recount", "-"], patch);
      return { ok: true };
    }
    return { ok: false, reason: "not-found" };
  });
  return result ?? { ok: false, reason: "unavailable" };
}

export type RestoreResult = { ok: true; recovery: string | null; removed: string[] } | { ok: false; reason: "not-found" | "unavailable" };

/** Put the folder back to checkpoint `hash`. A recovery checkpoint of the current state is taken first. */
export async function restoreCheckpoint(botId: string, cwd: string, hash: string): Promise<RestoreResult> {
  if (!COMMIT.test(hash)) return { ok: false, reason: "not-found" };
  const recovery = await snapshot(botId, cwd, "kerr recovery before restore");
  const result = await withShadow<RestoreResult>(botId, cwd, async (git) => {
    const exists = await git(["cat-file", "-t", hash]).then((type) => type.trim() === "commit", () => false);
    if (!exists) return { ok: false, reason: "not-found" };
    const status = await git(["diff", "--cached", "--name-status", "--no-renames", "-z", hash]);
    const fields = status.split("\0").filter(Boolean);
    const removed: string[] = [];
    const root = resolve(cwd);
    for (let i = 0; i + 1 < fields.length; i += 2) {
      if (!fields[i]!.startsWith("A")) continue;
      const target = resolve(join(root, fields[i + 1]!));
      if (!target.startsWith(root + sep)) continue;
      rmSync(target, { force: true });
      removed.push(fields[i + 1]!);
    }
    await git(["checkout", hash, "--", "."]);
    return { ok: true, recovery, removed };
  });
  return result ?? { ok: false, reason: "unavailable" };
}
