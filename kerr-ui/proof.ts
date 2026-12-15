// Proof attached to a diff: a check that ran against one exact revision of a changed file, next to the requirement it
// stands for. Editing the file changes its revision, so an old pass reads as stale instead of as proof.
import type { FileChange } from "./diff-view";

export type ProofStatus = "passed" | "failed" | "skipped";
export type Proof = {
  path: string;
  revision: string;
  requirement: string;
  command: string;
  status: ProofStatus;
  /** Runner output, or the reason a check was skipped. */
  output: string;
  ranAt: number;
  exitCode: number | null;
  reviewer?: string;
};
export type ProofState = "none" | "passed" | "failed" | "skipped" | "stale";

/** A short content hash of a file's diff: the revision a check covers. */
export function revisionOf(file: Pick<FileChange, "path" | "hunks">): string {
  let h = 0x811c9dc5;
  const text = `${file.path}\n${file.hunks.map((x) => `${x.header}\n${x.lines.join("\n")}`).join("\n")}`;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** A pass counts only for the revision it ran on; failed and skipped keep their own states. */
export function proofState(proof: Proof | undefined, revision: string): ProofState {
  if (!proof) return "none";
  if (proof.revision !== revision) return "stale";
  return proof.status;
}

export function proofLabel(state: ProofState, proof?: Proof): string {
  switch (state) {
    case "none": return "No check yet";
    case "passed": return `Passed on revision ${proof!.revision.slice(0, 7)}`;
    case "failed": return `Failed on revision ${proof!.revision.slice(0, 7)}`;
    case "skipped": return `Skipped: ${proof!.output || "no reason given"}`;
    case "stale": return `Stale: the check covers ${proof!.revision.slice(0, 7)}; the file changed since. Rerun it or record an exception.`;
  }
}

const key = (threadId: string) => `kerr.proof.${threadId}`;
export function readProofs(threadId: string): Record<string, Proof> {
  try { return JSON.parse(localStorage.getItem(key(threadId)) ?? "{}") as Record<string, Proof>; } catch { return {}; }
}
export function saveProof(threadId: string, proof: Proof): Record<string, Proof> {
  const next = { ...readProofs(threadId), [proof.path]: proof };
  try { localStorage.setItem(key(threadId), JSON.stringify(next)); } catch { /* this view only */ }
  return next;
}
