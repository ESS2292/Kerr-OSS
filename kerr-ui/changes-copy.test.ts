import { describe, expect, it } from "vitest";
import { noCheckpointMessage, NO_CHECKPOINT_MESSAGE, NON_GIT_MESSAGE } from "./changes-copy";

describe("changes empty state", () => {
  it("explains that sessions still work outside Git", () => {
    expect(noCheckpointMessage(false)).toBe(NON_GIT_MESSAGE);
    expect(NON_GIT_MESSAGE).toContain("Sessions still work here");
  });

  it("keeps the normal checkpoint message for Git and unknown folders", () => {
    expect(noCheckpointMessage(true)).toBe(NO_CHECKPOINT_MESSAGE);
    expect(noCheckpointMessage(null)).toBe(NO_CHECKPOINT_MESSAGE);
  });
});
