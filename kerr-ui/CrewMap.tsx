// A crew job as a subway map: one coloured line per part (in its writer's model colour) through the stations split,
// write, review and approved; the lines meet at Merge and run on as one trunk to final review and done. Each part's
// train shows where it is; a failed part's train stops red.
import type { Job } from "./crew-engine";
import { partStop, STATIONS, trunkStop } from "./crew-map";
import { signatureColor } from "./model-signature";

const X0 = 70;
const STEP = 96;
const ROW = 34;

export function CrewMap({ job }: { job: Job }) {
  if (!job.parts.length) return null;
  const rows = job.parts.length;
  const top = 46;
  const height = top + rows * ROW + 18;
  const mergeY = top + ((rows - 1) * ROW) / 2;
  const x = (stop: number) => X0 + stop * STEP;
  const trunk = trunkStop(job);
  const width = x(STATIONS.length - 1) + 60;
  const coder = (id: string) => job.crew.find((c) => c.id === id);
  return (
    <figure className="crew-map" aria-label="Crew progress">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={job.parts.map((p) => `${p.title}: ${STATIONS[Math.max(0, partStop(p, job).stop)]}`).join("; ")}>
        {STATIONS.map((name, i) => <text key={name} className="station-name" x={x(i)} y={20} textAnchor="middle">{name}</text>)}
        <path className={`trunk${trunk !== null ? " on" : ""}`} d={`M ${x(4)} ${mergeY} H ${x(6)}`} />
        {job.parts.map((part, row) => {
          const y = top + row * ROW;
          const color = signatureColor(part.writerModel?.model ?? coder(part.writer)?.model, 62);
          const { stop, failed } = partStop(part, job);
          const trainX = stop <= 3 ? x(Math.max(0, stop)) : x(stop);
          const trainY = stop <= 3 ? y : mergeY;
          return (
            <g key={part.id} className={`line${failed ? " failed" : ""}`} style={{ color }}>
              <path className="rail" d={`M ${x(0)} ${y} H ${x(3)} C ${x(3) + 50} ${y}, ${x(4) - 50} ${mergeY}, ${x(4)} ${mergeY}`} />
              <path className="rail done" d={`M ${x(0)} ${y} H ${Math.min(trainX, x(3))}`} />
              {[0, 1, 2, 3].map((i) => <circle key={i} className={`stop${i <= stop && !failed ? " passed" : ""}`} cx={x(i)} cy={y} r="4" />)}
              <text className="part-name" x={x(0) - 12} y={y + 4} textAnchor="end">{part.title.length > 18 ? `${part.title.slice(0, 17)}…` : part.title}</text>
              <circle className={`train${failed ? " failed" : stop < 6 && job.state !== "cancelled" ? " moving" : ""}`} cx={trainX} cy={trainY} r="6.5">
                <title>{`${part.title} · ${failed ? "failed" : STATIONS[stop]}${part.rounds ? ` · ${part.rounds} review ${part.rounds === 1 ? "round" : "rounds"}` : ""}`}</title>
              </circle>
            </g>
          );
        })}
        {[4, 5, 6].map((i) => <circle key={i} className={`stop trunk-stop${trunk !== null && i <= trunk ? " passed" : ""}`} cx={x(i)} cy={mergeY} r="5" />)}
      </svg>
    </figure>
  );
}
