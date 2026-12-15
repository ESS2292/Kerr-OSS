import { expect, it } from "vitest";
import { clearArtifactSource, readArtifactSource, requestArtifactSource } from "./artifact-source";

it("retains a source for a lazily mounted destination and guards against clearing a newer selection", () => {
  requestArtifactSource("thread-a", "message-old");
  const old = readArtifactSource();
  expect(old).toMatchObject({ threadId: "thread-a", messageId: "message-old" });
  requestArtifactSource("thread-b", "message-new");
  const current = readArtifactSource();
  clearArtifactSource(old!);
  expect(readArtifactSource()).toBe(current);
  expect(current).toMatchObject({ threadId: "thread-b", messageId: "message-new" });
  clearArtifactSource(current!);
  expect(readArtifactSource()).toBeNull();
});
