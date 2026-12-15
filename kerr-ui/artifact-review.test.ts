import { afterEach, expect, it, vi } from "vitest";
import { ARTIFACT_REVIEW_MAX_BYTES, artifactDigest, readArtifactReview, saveArtifactReview } from "./artifact-review";

afterEach(() => vi.unstubAllGlobals());

it("tells same-size revisions apart and recognizes identical bytes", async () => {
  const first = await artifactDigest(new Blob(["v1"]));
  expect(await artifactDigest(new Blob(["v1"]))).toBe(first);
  expect(await artifactDigest(new Blob(["v2"]))).not.toBe(first);
  expect(first).toMatch(/^[a-f0-9]{64}$/);
  await expect(artifactDigest(new Blob([new Uint8Array(ARTIFACT_REVIEW_MAX_BYTES + 1)]))).rejects.toThrow(/32 MiB/);
});

it("records each reviewed revision independently and discards malformed receipts", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
  const first = saveArtifactReview("one", "a".repeat(64));
  const other = saveArtifactReview("two", "b".repeat(64));
  expect(readArtifactReview("one")).toEqual(first);
  expect(readArtifactReview("two")).toEqual(other);
  for (const key of values.keys()) values.set(key, '{"digest":"invalid","reviewedAt":10}');
  expect(readArtifactReview("one")).toBeNull();
});

it("does not report a saved review when local storage is unavailable", () => {
  vi.stubGlobal("localStorage", { setItem() { throw new Error("quota"); } });
  expect(() => saveArtifactReview("one", "a".repeat(64))).toThrow(/save/i);
});
