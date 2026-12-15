// A file's proof in the Changes panel: the requirement it meets, the check that ran on this exact revision and its
// output. You type and run the check yourself; a later edit to the file marks an old pass stale.
import { useState } from "react";
import { runInFolder } from "./client";
import type { FileChange } from "./diff-view";
import { proofLabel, proofState, revisionOf, saveProof, type Proof } from "./proof";

export function ProofControl({ file, cwd, threadId, proofs, onSaved }: { file: FileChange; cwd: string; threadId: string; proofs: Record<string, Proof>; onSaved: (next: Record<string, Proof>) => void }) {
  const revision = revisionOf(file);
  const proof = proofs[file.path];
  const state = proofState(proof, revision);
  const [open, setOpen] = useState(false);
  const [requirement, setRequirement] = useState(proof?.requirement ?? "");
  const [command, setCommand] = useState(proof?.command ?? "");
  const [reviewer, setReviewer] = useState(proof?.reviewer ?? "");
  const [busy, setBusy] = useState(false);
  const record = (patch: Pick<Proof, "status" | "output" | "exitCode">) => onSaved(saveProof(threadId, { path: file.path, revision, requirement: requirement.trim(), command: command.trim(), ranAt: Date.now(), ...(reviewer.trim() ? { reviewer: reviewer.trim() } : {}), ...patch }));
  const run = async () => {
    setBusy(true);
    try { const r = await runInFolder(cwd, command.trim()); record({ status: r.code === 0 && !r.timedOut ? "passed" : "failed", output: r.output.slice(-4000), exitCode: r.code }); }
    catch (e) { record({ status: "failed", output: e instanceof Error ? e.message : String(e), exitCode: null }); }
    finally { setBusy(false); }
  };
  return (
    <span className="proof">
      <button type="button" className={`proof-badge ${state}`} aria-expanded={open} title={proofLabel(state, proof)} onClick={() => setOpen((v) => !v)}>
        {state === "none" ? "Add proof" : state === "passed" ? "Proof ✓" : state === "stale" ? "Proof stale" : state === "failed" ? "Check failed" : "Check skipped"}
      </button>
      {open && (
        <span className="proof-pop" role="group" aria-label={`Proof for ${file.path}`}>
          <span className="quiet">{proofLabel(state, proof)}</span>
          <label>Requirement<input value={requirement} onChange={(e) => setRequirement(e.target.value)} placeholder="What this change must do" /></label>
          <label>Check command <small>runs in the session folder; only enter one you trust</small><input className="mono" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="e.g. pnpm vitest run src/settings" /></label>
          <label>Independent reviewer <small>optional</small><input value={reviewer} onChange={(e) => setReviewer(e.target.value)} placeholder="Who checked it" /></label>
          <span className="proof-actions">
            <button type="button" className="primary small" disabled={busy || !command.trim()} onClick={() => void run()}>{busy ? "Running" : "Run check on this revision"}</button>
            <button type="button" className="ghost small" disabled={busy} onClick={() => record({ status: "skipped", output: requirement.trim() ? `Exception recorded for: ${requirement.trim()}` : "Exception recorded by the reviewer", exitCode: null })}>Record an exception</button>
          </span>
          {proof && <details><summary>Runner output · revision {proof.revision.slice(0, 7)}{proof.exitCode !== null ? ` · exit ${proof.exitCode}` : ""}</summary><pre className="mono">{proof.output || "(no output)"}</pre></details>}
        </span>
      )}
    </span>
  );
}
