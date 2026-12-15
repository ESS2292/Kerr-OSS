import { describe, expect, it } from "vitest";
import { buildReceipt, receiptMarkdown } from "./receipt";

const base = {
  title: "Fix login callback",
  model: "Claude Sonnet 5",
  files: ["auth/callback.ts", "tests/login.test.ts", "auth/callback.ts"],
  tests: "passed" as const,
  approvals: 2,
  cost: 0.42,
  startedAt: 1_000,
  endedAt: 253_000,
  answer: "Login now returns to the original page.",
};

describe("work receipts", () => {
  it("collects the proof a person needs", () => {
    const receipt = buildReceipt(base);
    expect(receipt.files).toEqual(["auth/callback.ts", "tests/login.test.ts"]);
    expect(receipt.tests).toBe("Passed");
    expect(receipt.approvals).toBe(2);
    expect(receipt.cost).toBe("$0.42");
    expect(receipt.duration).toBe("4m 12s");
  });

  it("never claims a test result that did not run", () => {
    expect(buildReceipt({ ...base, tests: "not-run" }).tests).toBe("Not run");
    expect(buildReceipt({ ...base, tests: "failed" }).tests).toBe("Failed");
  });

  it("handles missing cost and duration honestly", () => {
    const receipt = buildReceipt({ ...base, cost: null, startedAt: null, endedAt: null });
    expect(receipt.cost).toBe("Not reported");
    expect(receipt.duration).toBe("Not reported");
  });

  it("exports a compact markdown receipt", () => {
    const md = receiptMarkdown(buildReceipt(base));
    expect(md).toContain("# Fix login callback");
    expect(md).toContain("Claude Sonnet 5");
    expect(md).toContain("auth/callback.ts");
    expect(md).toContain("Tests: Passed");
    expect(md).toContain("$0.42");
    expect(md).toContain("Login now returns");
  });
});
