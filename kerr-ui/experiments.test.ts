import { describe, expect, it } from "vitest";
import { claimOf, experimentPlan, experimentReady, proposeExperiment, recordExperimentOutcome, resultLine } from "./experiments";

const posts = [
  { id: "p1", memberKey: "claude::opus", step: "answer", text: "List filtering causes the input lag. It runs on every key." },
  { id: "p2", memberKey: "claude::opus", step: "final", text: "**List filtering** causes input lag. More detail here." },
  { id: "p3", memberKey: "gpt::sol", step: "final", text: "Rendering the rows causes the input lag, not filtering." },
];
const name = (k: string) => k.split("::")[0]!;

describe("decision experiments", () => {
  it("preserves the earlier measured result and evidence when a person records a different outcome", () => {
    const proposal = { ...proposeExperiment("c1", "q1", posts, "claude::opus", "gpt::sol", 1000)!,
      test: "Replay search", variable: "Row rendering", passCondition: "Latency falls below 100 ms", owner: "Mina" };
    const first = recordExperimentOutcome(proposal, { result: "supports-a", measured: "70 ms", evidence: "timings.csv row 2", followUp: "Repeat tomorrow" }, 2000);
    const second = recordExperimentOutcome(first, { result: "inconclusive", measured: "110 ms", evidence: "timings.csv row 5", followUp: "" }, 3000);
    expect(second.revisions).toEqual([
      { revision: 1, at: 2000, result: "supports-a", measured: "70 ms", evidence: "timings.csv row 2", followUp: "Repeat tomorrow", expected: "Latency falls below 100 ms", owner: "Mina" },
      { revision: 2, at: 3000, result: "inconclusive", measured: "110 ms", evidence: "timings.csv row 5", followUp: "", expected: "Latency falls below 100 ms", owner: "Mina" },
    ]);
    expect(second.claims[0].postId).toBe("p2");
  });
  it("builds two claims linked to their authors and posts, from each seat's final answer", () => {
    const x = proposeExperiment("c1", "q1", posts, "claude::opus", "gpt::sol", 1000)!;
    expect(x.claims).toEqual([
      { memberKey: "claude::opus", postId: "p2", text: "List filtering causes input lag." },
      { memberKey: "gpt::sol", postId: "p3", text: "Rendering the rows causes the input lag, not filtering." },
    ]);
    expect(x.result).toBe("pending");
    expect(proposeExperiment("c1", "q1", posts, "claude::opus", "claude::opus")).toBeNull();
  });
  it("needs a test, one variable and a decision rule, and keeps an inconclusive result inconclusive", () => {
    const x = proposeExperiment("c1", "q1", posts, "claude::opus", "gpt::sol")!;
    expect(experimentReady(x)).toBe(false);
    const ready = { ...x, test: "Replay the same search twice", variable: "row rendering on/off", passCondition: "If disabling rendering removes the delay, B leads" };
    expect(experimentReady(ready)).toBe(true);
    expect(resultLine({ ...ready, result: "inconclusive" }, name)).toMatch(/^Inconclusive/);
    expect(experimentPlan(ready, name)).toContain("Change only: row rendering on/off");
  });
  it("keeps a short claim whole", () => {
    expect(claimOf("Use a cache.")).toBe("Use a cache.");
  });
});
