// What a coding crew job or a routine will cost before it starts: model calls, tokens, rough time and who pays.
// Chats has its own estimate (run-estimate.ts); these reuse its payer rules and wording so every screen reads the same.
// The numbers are rough on purpose: a crew's lead decides the parts, and a routine's run length depends on the task.
import { payerOf, timeText, tokenText, type Payer } from "./run-estimate";
import type { RoutineSchedule } from "./routines-client";

type Seat = { engine: string; model: string; direct?: boolean; payer?: Payer };
type PayerName = { kind: Payer; name: string };

const pretty = (engine: string) => (engine ? engine[0]!.toUpperCase() + engine.slice(1) : "model");

function payersOf(seats: readonly Seat[]): PayerName[] {
  const seen = new Map<string, PayerName>();
  for (const s of seats) {
    const engine = pretty(s.engine.trim());
    const p: PayerName = s.payer === undefined ? payerOf({ engine, model: s.model, direct: Boolean(s.direct) })
      : s.payer === "local" ? { kind: "local", name: "free on this PC" }
      : s.payer === "metered" ? { kind: "metered", name: `${engine} pay-per-token` }
      : s.payer === "plan" ? { kind: "plan", name: `your ${engine} plan` }
      : { kind: "unknown", name: `${engine} billing unconfirmed` };
    seen.set(p.name, p);
  }
  const order: Payer[] = ["metered", "unknown", "plan", "local"];
  return [...seen.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}

/** Seats that may not run under subscription-and-local-only billing: confirmed pay-per-token. */
export function blockedUnderPlanOnly(payers: readonly PayerName[]): PayerName[] {
  return payers.filter((p) => p.kind === "metered");
}

/** Seats whose billing Kerr could not confirm: they run, and the preview says so. */
export const unconfirmedPayers = (payers: readonly PayerName[]): PayerName[] => payers.filter((p) => p.kind === "unknown");

// Crew: the lead splits (one call), each part is written then reviewed, about 1.5 rounds on average, then the merge is
// checked once. Parts run side by side, so time grows with rounds, not with the number of parts.
const CREW = { split: 8_000, write: 25_000, review: 12_000, merge: 10_000, rounds: 1.5, splitMin: 2, roundMin: 6, mergeMin: 3 };

export type CrewEstimate = { parts: number; calls: number; tokens: number; seconds: number; payers: PayerName[] };

/** `coders` are the crew's members; the lead (and its model, if picked) is one of the seats that pays. */
export function estimateCrew(coders: readonly Seat[], lead?: Seat): CrewEstimate {
  const parts = Math.max(2, Math.min(5, coders.length));
  const calls = 2 + Math.round(parts * 2 * CREW.rounds);
  const tokens = CREW.split + Math.round(parts * CREW.rounds * (CREW.write + CREW.review)) + CREW.merge;
  const seconds = (CREW.splitMin + CREW.rounds * CREW.roundMin + CREW.mergeMin) * 60;
  return { parts, calls, tokens, seconds, payers: payersOf(lead ? [lead, ...coders] : coders) };
}

/** "Rough: ~3 parts · ~11 model calls · ~185k tokens · about 14 min · your Claude plan" */
export function crewLine(e: CrewEstimate): string {
  return [`Rough: ~${e.parts} parts`, `~${e.calls} model calls`, tokenText(e.tokens), timeText(e.seconds), e.payers.map((p) => p.name).join(", ")].join(" · ");
}

// Routines: how often the schedule fires in a week, times a typical agent run (a prompt plus a few tool calls).
const ROUTINE_RUN_TOKENS = 15_000;

type CronField = (value: number) => boolean;

function cronField(spec: string, min: number, max: number): CronField | null {
  const allowed = new Set<number>();
  for (const part of spec.split(",")) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part.trim());
    if (!m) return null;
    const from = m[1] === "*" ? min : Number(m[2]);
    const to = m[1] === "*" ? max : m[3] !== undefined ? Number(m[3]) : m[4] ? max : from;
    const step = m[4] ? Number(m[4]) : 1;
    if (from < min || to > max || from > to || step < 1) return null;
    for (let v = from; v <= to; v += step) allowed.add(v);
  }
  return (v) => allowed.has(v);
}

/** Runs a 5-field cron expression makes in an average week, counted over four weeks; null if it can't be read. */
export function cronRunsPerWeek(expression: string): number | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [mi, ho, dom, mo, dw] = fields as [string, string, string, string, string];
  const minute = cronField(mi, 0, 59), hour = cronField(ho, 0, 23), day = cronField(dom, 1, 31), month = cronField(mo, 1, 12);
  const weekday = cronField(dw.replace(/\b7\b/g, "0"), 0, 6);
  if (!minute || !hour || !day || !month || !weekday) return null;
  const domAny = dom === "*", dowAny = dw === "*";
  let count = 0;
  const start = Date.UTC(2026, 0, 5); // a Monday; four plain weeks
  for (let d = 0; d < 28; d++) {
    const date = new Date(start + d * 86_400_000);
    const dayOk = domAny && dowAny ? true : domAny ? weekday(date.getUTCDay()) : dowAny ? day(date.getUTCDate()) : day(date.getUTCDate()) || weekday(date.getUTCDay());
    if (!dayOk || !month(date.getUTCMonth() + 1)) continue;
    let perDay = 0;
    for (let h = 0; h < 24; h++) if (hour(h)) for (let m = 0; m < 60; m++) if (minute(m)) perDay++;
    count += perDay;
  }
  return count / 4;
}

export function runsPerWeek(schedule: RoutineSchedule): number | null {
  if (schedule.type === "daily") return schedule.weekdays.length;
  if (schedule.type === "interval") return Math.floor(10_080 / Math.max(1, schedule.everyMinutes));
  if (schedule.type === "cron") return cronRunsPerWeek(schedule.expression);
  return null;
}

export type RoutineEstimate = { runs: number; tokens: number; payers: PayerName[]; heavy: boolean };

export function estimateRoutine(schedule: RoutineSchedule, agent: Seat): RoutineEstimate | null {
  const runs = runsPerWeek(schedule);
  if (runs === null) return null;
  return { runs, tokens: Math.round(runs * ROUTINE_RUN_TOKENS), payers: payersOf([agent]), heavy: runs > 70 };
}

/** "About 5 runs a week · ~75k tokens a week · your Claude plan" */
export function routineLine(e: RoutineEstimate): string {
  const runs = e.runs < 1 ? "Less than 1 run a week" : `About ${Math.round(e.runs).toLocaleString()} ${Math.round(e.runs) === 1 ? "run" : "runs"} a week`;
  const tokens = e.tokens >= 1_000_000 ? `~${(e.tokens / 1_000_000).toFixed(1)}M tokens a week` : `${tokenText(e.tokens)} a week`;
  return [runs, tokens, e.payers.map((p) => p.name).join(", ")].join(" · ");
}
