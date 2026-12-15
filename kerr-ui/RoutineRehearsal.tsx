// Rehearse a routine before saving it: a sample day where the PC sleeps through a run and wakes twice, under the
// missed-run policy you pick. Pure preview on a local clock: it saves nothing and runs nothing.
import { useMemo, useState } from "react";
import type { RoutineSchedule } from "./routines-client";
import { clockLabel, rehearseRoutine, zonedInstant, type MissedPolicy } from "./routine-rehearsal";

const ZONES = [Intl.DateTimeFormat().resolvedOptions().timeZone, "America/New_York", "America/Los_Angeles", "Europe/London", "UTC"];

export function RoutineRehearsal({ schedule, saveToMemory, agent }: { schedule: RoutineSchedule; saveToMemory: boolean; agent: string }) {
  const [zone, setZone] = useState(ZONES[0]!);
  const [policy, setPolicy] = useState<MissedPolicy>("run-once-after-wake");
  const [sleep, setSleep] = useState(true);
  const result = useMemo(() => {
    const now = new Date();
    const day = (hh: number, mm: number) => zonedInstant(now.getFullYear(), now.getMonth() + 1, now.getDate(), hh, mm, zone);
    const time = schedule.type === "daily" ? schedule.time.split(":").map(Number) : [9, 0];
    const due = day(time[0] ?? 9, time[1] ?? 0);
    const asleep = sleep ? { start: due - 30 * 60_000, end: due + 45 * 60_000 } : null;
    return { asleep, out: rehearseRoutine({ schedule, timeZone: zone, from: day(0, 0), to: day(23, 59), asleep, wakes: asleep ? [asleep.end, asleep.end + 60_000] : [], policy }) };
  }, [schedule, zone, policy, sleep]);
  const { out, asleep } = result;
  return (
    <details className="routine-rehearsal">
      <summary>Rehearse a missed run</summary>
      <p className="quiet">Saved routines follow the scheduler’s local clock and catch up the latest missed occurrence within 12 hours.</p>
      <div className="rehearsal-controls">
        <label>Simulated time zone<select value={zone} onChange={(e) => setZone(e.target.value)}>{[...new Set(ZONES)].map((z) => <option key={z} value={z}>{z}</option>)}</select></label>
        <label>Simulated catch-up<select value={policy} onChange={(e) => setPolicy(e.target.value as MissedPolicy)}><option value="run-once-after-wake">Use scheduler policy</option><option value="skip-missed">Skip missed runs</option></select></label>
        <label><input type="checkbox" checked={sleep} onChange={(e) => setSleep(e.target.checked)} /> PC asleep through the first run, wakes twice</label>
      </div>
      {out.unsupported ? <p className="quiet">{out.unsupported}</p> : (
        <>
          {asleep && <p className="quiet">Asleep {clockLabel(asleep.start, zone)} to {clockLabel(asleep.end, zone)}; wake events at {clockLabel(asleep.end, zone)} and one minute later.</p>}
          <ol className="rehearsal-runs">
            {out.runs.slice(0, 8).map((r) => (
              <li key={r.due} className={r.status}>
                <strong>{r.label}</strong> · {r.status === "runs" ? "runs on time" : r.status === "caught-up" ? `runs once after wake, at ${clockLabel(r.at!, zone)}` : "skipped"}
                {r.status !== "skipped" && <span className="quiet"> · result to {agent}'s routine thread{saveToMemory ? " · 1 ai-memory write" : ""}</span>}
              </li>
            ))}
          </ol>
          <p className="quiet">{out.pending ? `${out.pending} pending run after wake. ` : ""}{out.next ? `Next regular run: ${out.next.label}.` : ""} This preview changes no schedule and runs nothing.</p>
        </>
      )}
    </details>
  );
}
