export const ARTIFACT_REVIEW_MAX_BYTES = 32 * 1024 * 1024;

type ArtifactReview = { digest: string; reviewedAt: number };
const receiptKey = (id: string) => `kerr.artifactReview.v1:${id}`;
const isDigest = (digest: unknown) => typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest);

export async function artifactDigest(blob: Blob): Promise<string> {
  if (blob.size > ARTIFACT_REVIEW_MAX_BYTES) throw new Error("Artifact reviews support files up to 32 MiB.");
  const bytes = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function readArtifactReview(id: string): ArtifactReview | null {
  try {
    const receipt = JSON.parse(localStorage.getItem(receiptKey(id)) ?? "null") as ArtifactReview | null;
    return receipt && isDigest(receipt.digest) && Number.isFinite(receipt.reviewedAt) ? receipt : null;
  } catch {
    return null;
  }
}

export function saveArtifactReview(id: string, digest: string): ArtifactReview {
  if (!isDigest(digest)) throw new Error("Kerr could not identify the reviewed version.");
  const receipt = { digest, reviewedAt: Date.now() };
  try {
    localStorage.setItem(receiptKey(id), JSON.stringify(receipt));
  } catch {
    throw new Error("Kerr could not save this review on this device.");
  }
  return receipt;
}
