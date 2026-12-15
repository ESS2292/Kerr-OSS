import { describe, expect, it } from "vitest";
import { calibrateMetric, classifyImprovement, type ImprovementCalibration } from "./improvement-metric.ts";

const samples = [100, 102, 98, 101, 99, 100, 101, 99];

describe("improvement metric", () => {
  it("calibrates baseline and noise band", () => {
    const calibration = calibrateMetric({ samples, direction: "lower", knownWin: { value: 80, testsPassed: true } });
    expect(calibration.baseline).toBeCloseTo(100, 5);
    expect(calibration.noiseBand).toBeGreaterThan(0);
    expect(calibration.trusted).toBe(true);
    expect(calibration.knownWin?.passed).toBe(true);
  });

  it("rejects an unvalidated known win", () => {
    const calibration = calibrateMetric({ samples, direction: "lower", knownWin: { value: 99, testsPassed: true } });
    expect(calibration.trusted).toBe(false);
    expect(calibration.knownWin?.passed).toBe(false);
  });

  it("keeps a tested win beyond the noise band", () => {
    const calibration = calibrateMetric({ samples, direction: "lower", knownWin: { value: 80, testsPassed: true } });
    expect(classifyImprovement(calibration, { value: 80, testsPassed: true, changedTests: false, files: ["src/a.ts"] }, { allowlist: ["src"] }))
      .toMatchObject({ verdict: "keep" });
    expect(classifyImprovement(calibration, { value: 99, testsPassed: true, changedTests: false, files: ["src/a.ts"] }, { allowlist: ["src"] }))
      .toMatchObject({ verdict: "inconclusive" });
  });

  it("reverts failed tests, changed tests, and out-of-allowlist edits", () => {
    const calibration = calibrateMetric({ samples, direction: "lower", knownWin: { value: 80, testsPassed: true } });
    for (const candidate of [
      { value: 80, testsPassed: false, changedTests: false, files: ["src/a.ts"] },
      { value: 80, testsPassed: true, changedTests: true, files: ["src/a.ts"] },
      { value: 80, testsPassed: true, changedTests: false, files: ["scripts/x.ts"] },
    ]) {
      expect(classifyImprovement(calibration, candidate, { allowlist: ["src"] }).verdict).toBe("revert");
    }
  });

  it("does not trust a metric without a known win", () => {
    const calibration: ImprovementCalibration = calibrateMetric({ samples, direction: "lower" });
    expect(calibration.trusted).toBe(false);
    expect(classifyImprovement(calibration, { value: 50, testsPassed: true, changedTests: false, files: ["src/a.ts"] }, { allowlist: ["src"] }).verdict)
      .toBe("inconclusive");
  });

  it("reverts broader permissions, weakened checks, failed unseen counterexamples, or worse replay quality", () => {
    const calibration = calibrateMetric({ samples, direction: "lower", knownWin: { value: 80, testsPassed: true } });
    expect(classifyImprovement(calibration, {
      value: 70, testsPassed: true, changedTests: false, broaderPermissions: true, files: ["src/a.ts"],
    }, { allowlist: ["src"] }).verdict).toBe("revert");
    expect(classifyImprovement(calibration, {
      value: 70, testsPassed: true, changedTests: false, weakenedChecks: true, files: ["src/a.ts"],
    }, { allowlist: ["src"] }).verdict).toBe("revert");
    expect(classifyImprovement(calibration, {
      value: 70, testsPassed: true, changedTests: false, files: ["src/a.ts"],
      replay: { knownFailureFixed: true, passingControlPassed: true, unseenCounterexamplePassed: false },
    }, { allowlist: ["src"] }).verdict).toBe("revert");
    expect(classifyImprovement(calibration, {
      value: 70, testsPassed: true, changedTests: false, files: ["src/a.ts"],
      replay: { knownFailureFixed: true, passingControlPassed: true, unseenCounterexamplePassed: true, qualityDelta: -0.5 },
    }, { allowlist: ["src"] }).verdict).toBe("revert");
  });
});