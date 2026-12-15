// The crew's final review in one place: each part's writer, its reviewer, whether that review was independent,
// branch dependencies/overlapping files, and exact commit + tree comparison between tested and offered files.
import { detectOverlappingFiles, type Job, type OverlappingFile } from "./crew-engine";

export type ReviewRow = { part: string; writer: string; writerModel: string; reviewer: string; reviewerModel: string; independent: boolean; commit: string | null; dependsOn: string[] };
export type FinalReview = {
  rows: ReviewRow[];
  testedCommit: string | null;
  testedTreeHash: string | null;
  offeredTreeHash: string | null;
  treeMatches: boolean;
  overlaps: OverlappingFile[];
  blocked: string | null;
};

const modelOf = (job: Job, id: string, pick?: { model: string }) => pick?.model ?? job.crew.find((c) => c.id === id)?.model ?? "";

export function finalReview(job: Job): FinalReview {
  const name = (id: string) => job.crew.find((c) => c.id === id)?.name ?? id;
  const rows = job.parts.map((p): ReviewRow => {
    const writerModel = modelOf(job, p.writer, p.writerModel);
    const reviewerModel = modelOf(job, p.reviewer, p.reviewerModel);
    return {
      part: p.title,
      writer: name(p.writer),
      writerModel,
      reviewer: name(p.reviewer),
      reviewerModel,
      independent: p.writer !== p.reviewer && writerModel !== reviewerModel,
      commit: p.commit ?? p.episode?.commit ?? null,
      dependsOn: (p.dependsOn ?? []).map((depId) => job.parts.find((x) => x.id === depId)?.title ?? depId),
    };
  });
  const checks = job.verification ?? [];
  const failed = checks.find((c) => !c.ok);
  const lastPass = [...checks].reverse().find((c) => c.ok && c.commit);
  const testedTreeHash = job.testedTreeHash ?? [...checks].reverse().find((c) => c.ok && c.treeHash)?.treeHash ?? null;
  const offeredTreeHash = job.mergeTreeHash ?? testedTreeHash;
  const treeMatches = !testedTreeHash || !offeredTreeHash || testedTreeHash === offeredTreeHash;
  const overlaps = job.mergeOverlaps && job.mergeOverlaps.length > 0
    ? job.mergeOverlaps
    : detectOverlappingFiles(job.parts);

  let blocked: string | null = null;
  if (failed) {
    blocked = `A check failed (${failed.stage}${failed.timedOut ? ", timed out" : ""}). Fix it or recheck before approving.`;
  } else if (job.verificationCommand && !checks.some((c) => c.stage === "User-configured integration check" && c.ok)) {
    blocked = "The integration check has not passed on this result yet.";
  } else if (job.journeyCommand && !checks.some((c) => c.stage === "User journey replay check" && c.ok)) {
    blocked = "The user journey replay check has not passed on this result yet.";
  } else if (!treeMatches) {
    blocked = `Merged files changed after verification (tested tree ${testedTreeHash?.slice(0, 10)} vs offered ${offeredTreeHash?.slice(0, 10)}). Recheck before approving.`;
  }
  return {
    rows,
    testedCommit: lastPass?.commit ?? job.mergeCommit ?? null,
    testedTreeHash,
    offeredTreeHash,
    treeMatches,
    overlaps,
    blocked,
  };
}
