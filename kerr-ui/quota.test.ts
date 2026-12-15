import { describe, expect, it } from "vitest";
import { outOfQuota, quotaNote } from "./quota";

const now = Date.UTC(2026, 10, 30, 20, 0);
describe("out-of-quota engines", () => {
  it("is out while its engine is held, until the reset if known", () => {
    const limits = [{ engine: "qwen", blocked: true, resetsAt: now + 3_600_000 }, { engine: "kimi", blocked: true, resetsAt: null }, { engine: "codex", blocked: false, resetsAt: now + 60_000 }];
    expect(outOfQuota(limits, "qwen", now)).toEqual({ until: now + 3_600_000 });
    expect(outOfQuota(limits, "kimi", now)).toEqual({ until: null });
    expect(outOfQuota(limits, "codex", now)).toBeNull();
    expect(outOfQuota(limits, "claude", now)).toBeNull();
  });
  it("is back once the reset has passed", () => {
    expect(outOfQuota([{ engine: "qwen", blocked: true, resetsAt: now - 1 }], "qwen", now)).toBeNull();
  });
  it("says when it comes back", () => {
    expect(quotaNote({ until: null }, now)).toBe("Out of quota");
    expect(quotaNote({ until: now + 3_600_000 }, now)).toMatch(/^Out of quota until \S/);
  });
});
