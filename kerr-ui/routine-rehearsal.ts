// Routine rehearsal: what a schedule would do across a sample day when the PC sleeps through a run, wakes (maybe twice)
// and a missed-run policy applies. Pure arithmetic on a local clock: it creates no routine and runs no tool.
import type { RoutineSchedule } from "./routines-client";
import { isRoutineCatchUpEligible } from "../shared/routine-catch-up";

export type MissedPolicy = "run-once-after-wake" | "skip-missed";
export type RehearsalInput = {
  schedule: RoutineSchedule;
  timeZone: string;
  /** The sample window, as instants. */
  from: number;
  to: number;
  /** When the PC was asleep: runs due inside are missed. */
  asleep: { start: number; end: number } | null;
  /** Wake events; several right after one sleep belong to the same missed run. */
  wakes: number[];
  policy: MissedPolicy;
};
export type RehearsedRun = { due: number; at: number | null; status: "runs" | "caught-up" | "skipped"; label: string };
export type Rehearsal = { runs: RehearsedRun[]; pending: number; next: { at: number; label: string } | null; unsupported?: string };

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function wall(at: number, timeZone: string): { y: number; m: number; d: number; hh: number; mm: number; weekday: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", weekday: "short", hourCycle: "h23" }).formatToParts(at).map((p) => [p.type, p.value]));
  return { y: +parts.year!, m: +parts.month!, d: +parts.day!, hh: +parts.hour!, mm: +parts.minute!, weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday!) };
}

/** The instant whose wall clock in `timeZone` reads the given date and time. */
export function zonedInstant(y: number, m: number, d: number, hh: number, mm: number, timeZone: string): number {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let at = guess;
  for (let i = 0; i < 3; i++) {
    const w = wall(at, timeZone);
    at += guess - Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm);
  }
  return at;
}

export const clockLabel = (at: number, timeZone: string) => new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric", minute: "2-digit" }).format(at);

function dueTimes(schedule: RoutineSchedule, timeZone: string, from: number, to: number): number[] | null {
  if (schedule.type === "once") return schedule.at >= from && schedule.at < to ? [schedule.at] : [];
  if (schedule.type === "interval") {
    const every = Math.max(5, schedule.everyMinutes) * MINUTE;
    const first = schedule.anchorAt + Math.ceil((from - schedule.anchorAt) / every) * every;
    const out: number[] = [];
    for (let at = first; at < to && out.length < 500; at += every) out.push(at);
    return out;
  }
  if (schedule.type === "daily") {
    const [hh, mm] = schedule.time.split(":").map(Number);
    const out: number[] = [];
    for (let day = from - DAY; day < to + DAY; day += DAY) {
      const w = wall(day, timeZone);
      const at = zonedInstant(w.y, w.m, w.d, hh ?? 9, mm ?? 0, timeZone);
      if (at >= from && at < to && schedule.weekdays.includes(wall(at, timeZone).weekday) && !out.includes(at)) out.push(at);
    }
    return out.sort((a, b) => a - b);
  }
  return null;
}

export function rehearseRoutine(input: RehearsalInput): Rehearsal {
  const due = dueTimes(input.schedule, input.timeZone, input.from, input.to);
  if (!due) return { runs: [], pending: 0, next: null, unsupported: "Rehearsal covers daily, interval and one-time schedules. This schedule keeps its weekly estimate." };
  const sleep = input.asleep;
  const firstWake = sleep ? input.wakes.filter((w) => w >= sleep.end).sort((a, b) => a - b)[0] ?? sleep.end : null;
  const runs: RehearsedRun[] = [];
  const latestMissed = sleep ? due.findLast(at => at >= sleep.start && at < sleep.end) : undefined;
  for (const at of due) {
    const missed = sleep && at >= sleep.start && at < sleep.end;
    if (!missed) { runs.push({ due: at, at, status: "runs", label: clockLabel(at, input.timeZone) }); continue; }
    if (input.policy === "run-once-after-wake" && firstWake !== null && at === latestMissed && isRoutineCatchUpEligible(at, firstWake)) {
      runs.push({ due: at, at: firstWake, status: "caught-up", label: clockLabel(at, input.timeZone) });
    } else {
      runs.push({ due: at, at: null, status: "skipped", label: clockLabel(at, input.timeZone) });
    }
  }
  const pending = runs.filter((r) => r.status === "caught-up").length;
  const after = Math.max(input.to, ...input.wakes);
  const nextDue = dueTimes(input.schedule, input.timeZone, after, after + 8 * DAY)?.[0];
  return { runs, pending, next: nextDue === undefined ? null : { at: nextDue, label: clockLabel(nextDue, input.timeZone) } };
}
