// External review packet: a crew's result for someone outside Kerr, as one self-contained file locked to a revision.
// The reviewer sends back a short decision; a decision for an older revision never approves a newer one.
import type { Job } from "./crew-engine";
import { crewMarkdown } from "./crew-share";

export const PACKET_DAYS = 7;
export type ReviewDecision = { verdict: "approve" | "revise"; revision: string; note: string };

function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** The revision a packet stands for: the job's parts, their commits and states. Any new commit makes a new revision. */
export function jobRevision(job: Pick<Job, "id" | "state" | "parts">): string {
  return hash(`${job.id}\n${job.state}\n${job.parts.map((p) => `${p.id}:${p.state}:${p.commit ?? p.episode?.commit ?? ""}:${p.score ?? ""}`).join("\n")}`);
}

export function reviewPacketMarkdown(job: Job, now = new Date()): string {
  const revision = jobRevision(job);
  const expires = new Date(now.getTime() + PACKET_DAYS * 24 * 60 * 60 * 1000);
  return [
    `> **Review packet · revision ${revision}** · prepared ${now.toLocaleDateString()} · reply by ${expires.toLocaleDateString()}`,
    "> Includes the request, each part with its writer, reviewer, score and commit, and the checks that ran. No workspace access, files or transcripts are included.",
    "",
    crewMarkdown(job, now),
    "",
    "## Your decision",
    "",
    "Reply with one line, exactly in this form:",
    "",
    "```",
    `DECISION: approve | revise · REVISION: ${revision} · NOTE: what to change, if anything`,
    "```",
    "",
  ].join("\n");
}

export function parseDecision(text: string): ReviewDecision | null {
  const m = /DECISION:\s*(approve|revise)\b[\s\S]*?REVISION:\s*([0-9a-f]{8})\b(?:[\s\S]*?NOTE:\s*([\s\S]*))?/i.exec(text);
  if (!m) return null;
  return { verdict: m[1]!.toLowerCase() as ReviewDecision["verdict"], revision: m[2]!.toLowerCase(), note: (m[3] ?? "").trim().slice(0, 2000) };
}

/** What a pasted decision means for the job as it is now. */
export function judgeDecision(job: Job, decision: ReviewDecision): { applies: boolean; message: string } {
  const current = jobRevision(job);
  if (decision.revision !== current) return { applies: false, message: `This decision is for revision ${decision.revision}; the job is now at ${current}. Kept as history; send a fresh packet for the current revision.` };
  if (decision.verdict === "approve") return { applies: true, message: `Approved revision ${current}${decision.note ? `: ${decision.note}` : ""}.` };
  return { applies: true, message: `Revision requested on ${current}: ${decision.note || "no note given"}` };
}
