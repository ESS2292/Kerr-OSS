// A coding crew job as Markdown to share: what was asked, how it ended, every part with who wrote and reviewed it,
// the reviewer's score and commit, the checks that ran, and the log. Plain Markdown, so it pastes into a PR, an issue
// or a team chat as-is.
import type { Job, Part } from "./crew-engine";

const STATE: Record<Job["state"], string> = {
  planning: "Planning", "split-approval": "Waiting for the split to be approved", working: "In progress", merging: "Merging",
  "final-review": "Waiting for final review", done: "Done", "needs-you": "Needs attention", failed: "Failed", cancelled: "Cancelled",
};
const PART: Record<Part["state"], string> = { waiting: "Waiting", writing: "Writing", reviewing: "In review", revising: "Revising", approved: "Approved", failed: "Failed" };

const model = (pick?: { model: string }) => (pick ? pick.model.replace(/^[a-z_]+::/, "") : "");
const oneLine = (text: string) => text.trim().replace(/\s+/g, " ");

export function crewMarkdown(job: Job, when = new Date()): string {
  const name = (id: string) => job.crew.find((c) => c.id === id)?.name ?? id;
  const coderModel = (id: string, pick?: { model: string }) => model(pick) || job.crew.find((c) => c.id === id)?.model || "";
  const out: string[] = [`# ${job.title}`, ""];
  out.push(`_Shared from Kerr, ${when.toLocaleDateString()}. Coding crew: ${job.crew.map((c) => c.name).join(", ")}; lead ${name(job.lead)}._`, "");
  out.push(`**Result:** ${STATE[job.state]}`);
  if (job.blocker) out.push(`**Blocked on:** ${oneLine(job.blocker)}`);
  out.push("");
  const request = job.request.trim();
  if (request && request !== job.title.trim()) out.push("## Request", "", request, "");

  if (job.parts.length) {
    out.push("## Parts", "");
    job.parts.forEach((p, i) => {
      out.push(`### ${i + 1}. ${p.title}`, "");
      if (p.detail.trim()) out.push(p.detail.trim(), "");
      const writer = `${name(p.writer)}${coderModel(p.writer, p.writerModel) ? ` (${coderModel(p.writer, p.writerModel)})` : ""}`;
      const reviewer = `${name(p.reviewer)}${coderModel(p.reviewer, p.reviewerModel) ? ` (${coderModel(p.reviewer, p.reviewerModel)})` : ""}`;
      out.push(`- State: ${PART[p.state]}${p.rounds ? `, ${p.rounds + 1} review rounds` : ""}`);
      out.push(`- Written by ${writer}, reviewed by ${reviewer}`);
      if (p.score !== undefined) out.push(`- Reviewer's score: ${p.score}/10`);
      const commit = p.commit ?? p.episode?.commit;
      if (commit) out.push(`- Commit: \`${commit.slice(0, 12)}\``);
      if (p.dependsOn?.length) out.push(`- Depends on: ${p.dependsOn.map((id) => job.parts.find((x) => x.id === id)?.title ?? id).join(", ")}`);
      if (p.files?.length) out.push(`- Files: ${p.files.map((f) => `\`${f}\``).join(", ")}`);
      for (const a of p.acceptance ?? []) out.push(`- Criterion: ${oneLine(a)}`);
      out.push("");
      if (p.episode?.summary.trim()) out.push(p.episode.summary.trim(), "");
      if (p.episode?.reviewerNotes.trim()) out.push(`> Reviewer: ${oneLine(p.episode.reviewerNotes)}`, "");
    });
  }

  if (job.verification?.length) {
    out.push("## Checks", "");
    if (job.verificationCommand) out.push(`Command: \`${job.verificationCommand}\``, "");
    for (const v of job.verification) out.push(`- ${v.ok ? "Passed" : "Failed"}: ${v.stage}, ${(v.durationMs / 1000).toFixed(1)} s${v.timedOut ? ", timed out" : ""}`);
    out.push("");
  }

  if (job.log.length) {
    out.push("## Log", "");
    for (const l of job.log) out.push(`- ${new Date(l.at).toLocaleTimeString()}: ${oneLine(l.text)}`);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

export function crewFileName(job: Job, ext = "md"): string {
  const slug = job.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${slug || "crew-job"}.${ext}`;
}
