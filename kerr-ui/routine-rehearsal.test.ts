import { describe, expect, it } from "vitest";
import { rehearseRoutine, zonedInstant } from "./routine-rehearsal";

const tz = "America/New_York";
const at = (hh: number, mm: number, zone = tz, d = 9) => zonedInstant(2026, 12, d, hh, mm, zone);

describe("routine rehearsal", () => {
  const base = { schedule: { type: "daily" as const, time: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] }, timeZone: tz, from: at(0, 0), to: at(23, 59), policy: "run-once-after-wake" as const };

  it("turns a run missed during sleep into one catch-up run, however many times the PC wakes", () => {
    const r = rehearseRoutine({ ...base, asleep: { start: at(8, 30), end: at(9, 45) }, wakes: [at(9, 45), at(9, 46)] });
    expect(r.runs).toHaveLength(1);
    expect(r.runs[0]).toMatchObject({ due: at(9, 0), at: at(9, 45), status: "caught-up" });
    expect(r.pending).toBe(1);
    expect(r.next?.at).toBe(at(9, 0, tz, 10));
  });

  it("skips the missed run under the skip policy and runs normally when awake", () => {
    expect(rehearseRoutine({ ...base, policy: "skip-missed", asleep: { start: at(8, 30), end: at(9, 45) }, wakes: [at(9, 45)] }).runs[0]!.status).toBe("skipped");
    expect(rehearseRoutine({ ...base, asleep: null, wakes: [] }).runs[0]).toMatchObject({ status: "runs", at: at(9, 0) });
  });

  it("catches up the most recent eligible occurrence only", () => {
    const r = rehearseRoutine({
      ...base, schedule: { type: "interval", anchorAt: at(8, 0), everyMinutes: 60 },
      from: at(8, 0), to: at(12, 0), asleep: { start: at(8, 0), end: at(10, 45) }, wakes: [at(10, 45), at(10, 46)],
    });
    expect(r.runs.map(run => [run.due, run.status])).toEqual([
      [at(8, 0), "skipped"], [at(9, 0), "skipped"], [at(10, 0), "caught-up"], [at(11, 0), "runs"],
    ]);
  });

  it("recomputes the clock when the sample time zone changes", () => {
    const la = "America/Los_Angeles";
    const r = rehearseRoutine({ ...base, timeZone: la, from: at(0, 0, la), to: at(23, 59, la), asleep: null, wakes: [] });
    expect(r.runs[0]!.at).toBe(at(9, 0, la));
    expect(r.runs[0]!.at).not.toBe(at(9, 0));
  });

  it("says when a schedule is beyond the rehearsal", () => {
    expect(rehearseRoutine({ ...base, schedule: { type: "cron", expression: "0 9 * * 1-5" }, asleep: null, wakes: [] }).unsupported).toBeTruthy();
  });
});
