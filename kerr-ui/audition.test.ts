import { describe, expect, it } from "vitest";
import { auditionAllowed, auditionFor, fingerprintOf, fixtureRevision } from "./audition";
import type { Bench } from "./ops";

const task = { id: "t1", title: "JSON edit", prompt: "Edit config.json", cwd: "/repo", check: "node check.js" };
const model = { instanceId: "ollama", model: "ollama::qwen2.5-coder:7b-16k", contextWindow: 16384 };
const bench = (fingerprint: string | undefined, passed: boolean[]): Bench => ({
  tasks: [task],
  configs: [{ id: "c1", label: "Qwen", profileId: "p", model: { instanceId: model.instanceId, model: model.model } }],
  runs: [{ id: "r", at: 0, label: "", results: passed.map((p, i) => ({ taskId: "t1", configId: "c1", startedAt: i, endedAt: i + 1, passed: p, interventions: 0, tokens: 0, cost: 0, fingerprint, fixture: fixtureRevision(task) })) }],
});

describe("model audition", () => {
  it("counts measured passes for the current model fingerprint and names failed tasks", () => {
    const a = auditionFor(bench(fingerprintOf(model), [true, false, true]), model);
    expect(a).toMatchObject({ state: "measured", passed: 2, total: 3, failedTasks: ["JSON edit"] });
  });
  it("marks results stale when the model fingerprint changes, and unmeasured with only capability labels", () => {
    expect(auditionFor(bench(fingerprintOf({ ...model, contextWindow: 4096 }), [true]), model).state).toBe("stale");
    expect(auditionFor(bench(undefined, [true]), model).state).toBe("stale");
    expect(auditionFor({ tasks: [task], configs: [], runs: [] }, model).state).toBe("unmeasured");
  });
  it("never lets a local-only profile spend money on an audition", () => {
    expect(auditionAllowed("metered", "subscriptions-only", true).ok).toBe(false);
    expect(auditionAllowed("metered", "allow-metered", false).ok).toBe(false);
    expect(auditionAllowed("metered", "allow-metered", true).ok).toBe(true);
    expect(auditionAllowed("local", "subscriptions-only", false).ok).toBe(true);
  });
});
