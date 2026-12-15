// A crew job as a subway map: each part is a line that runs through the same stations (split, write, review,
// approved), the lines meet at Merge, and the job runs on to final review and done. Pure: where each part's train is.
import type { Job, Part } from "./crew-engine";

export const STATIONS = ["Split", "Write", "Review", "Approved", "Merge", "Final review", "Done"] as const;
const PART_STOP: Record<Part["state"], number> = { waiting: 0, writing: 1, revising: 1, reviewing: 2, approved: 3, failed: -1 };

/** The station a part's train sits at (0..6), and whether it stopped there failed. */
export function partStop(part: Part, job: Pick<Job, "state">): { stop: number; failed: boolean } {
  if (part.state === "failed") return { stop: Math.max(1, Math.min(2, part.rounds ? 2 : 1)), failed: true };
  const own = PART_STOP[part.state];
  if (part.state !== "approved") return { stop: own, failed: false };
  const tail = job.state === "merging" ? 4 : job.state === "final-review" ? 5 : job.state === "done" ? 6 : 3;
  return { stop: tail, failed: false };
}

/** The job's own position past the merge (null before it), for the shared trunk line. */
export function trunkStop(job: Pick<Job, "state">): number | null {
  return job.state === "merging" ? 4 : job.state === "final-review" ? 5 : job.state === "done" ? 6 : null;
}
