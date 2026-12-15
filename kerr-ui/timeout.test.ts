import { describe, expect, it } from "vitest";
import { withTimeout } from "./timeout";

describe("withTimeout", () => {
  it("resolves when the work finishes in time", async () => {
    await expect(withTimeout(Promise.resolve("ok"), 50, "too slow")).resolves.toBe("ok");
  });

  it("rejects with the given message when the work never settles", async () => {
    await expect(withTimeout(new Promise(() => {}), 5, "too slow")).rejects.toThrow("too slow");
  });
});
