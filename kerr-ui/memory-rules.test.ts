import { describe, expect, it } from "vitest";
import { effectiveRules, findConflicts, type MemoryRule } from "./memory-rules";

const rule = (id: string, value: string, scope: MemoryRule["scope"], extra: Partial<MemoryRule> = {}): MemoryRule =>
  ({ id, setting: "dependency review", value, scope, source: { kind: "chat", id: `src-${id}` }, owner: "Chief", at: Number(id.slice(1)) || 0, ...extra });

describe("team memory rules", () => {
  const standing = rule("r1", "Review every dependency change", { kind: "team" });
  const exception = rule("r2", "Skip review for this sample", { kind: "task", project: "app", task: "sample" }, { expiresAt: 100 });

  it("flags a contradiction on the same setting before it becomes shared memory", () => {
    expect(findConflicts([standing], exception, 10)).toEqual([{ incoming: exception, existing: standing }]);
    expect(findConflicts([standing], rule("r3", "review every dependency change", { kind: "team" }), 10)).toEqual([]);
  });
  it("shows a task exception only to that task, keeps it out of other projects, and drops it when it expires", () => {
    const rules = [standing, exception];
    expect(effectiveRules(rules, { project: "app", task: "sample", now: 10 }).map((r) => r.id)).toEqual(["r2"]);
    expect(effectiveRules(rules, { project: "other", task: "sample", now: 10 }).map((r) => r.id)).toEqual(["r1"]);
    expect(effectiveRules(rules, { project: "app", task: "sample", now: 200 }).map((r) => r.id)).toEqual(["r1"]);
    expect(effectiveRules(rules, { project: "app", task: "sample", now: 10 })[0]!.source).toEqual({ kind: "chat", id: "src-r2" });
  });
});
