import { describe, expect, it } from "vitest";
import { describeSchedule, formatNextRun } from "./routines-client";

describe("routines client helpers", () => {
  it("describes daily, weekday, interval, and cron schedules clearly", () => {
    expect(describeSchedule({ type: "daily", time: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] })).toBe("Daily · 09:00");
    expect(describeSchedule({ type: "daily", time: "08:30", weekdays: [1, 2, 3, 4, 5] })).toBe("Weekdays · 08:30");
    expect(describeSchedule({ type: "interval", everyMinutes: 120, anchorAt: 0 })).toBe("Every 2h");
    expect(describeSchedule({ type: "interval", everyMinutes: 45, anchorAt: 0 })).toBe("Every 45m");
    expect(describeSchedule({ type: "cron", expression: "0 9 * * 1" })).toBe("Cron 0 9 * * 1");
  });

  it("formats next-run countdown cleanly", () => {
    const now = 1_000_000;
    expect(formatNextRun(null, now)).toBe("Paused");
    expect(formatNextRun(now - 500, now)).toBe("Due now");
    expect(formatNextRun(now + 25 * 60_000, now)).toBe("in 25m");
    expect(formatNextRun(now + 135 * 60_000, now)).toBe("in 2h 15m");
  });
});
