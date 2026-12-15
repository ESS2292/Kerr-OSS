// An instrument-cluster dial: a 240 degree sweep with tick marks, the reading as a lit arc and a needle, the value in
// the middle. Used for usage (context, cache, tool success, speed). value is 0..1, or null when there is no reading.

const SWEEP = 240;
const START = -210; // degrees, measured like SVG (0 = right, clockwise)

const point = (deg: number, r: number) => {
  const a = (deg * Math.PI) / 180;
  return [50 + Math.cos(a) * r, 50 + Math.sin(a) * r] as const;
};

/** An SVG arc from `from` to `to` degrees at radius r. */
export function arcPath(from: number, to: number, r: number): string {
  const [x1, y1] = point(from, r);
  const [x2, y2] = point(to, r);
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

export function Gauge({ label, value, reading, sub, size = "small", warnAbove }: { label: string; value: number | null; reading: string; sub?: string; size?: "large" | "small"; warnAbove?: number }) {
  const v = value === null ? 0 : Math.max(0, Math.min(1, value));
  const end = START + SWEEP * v;
  const warn = warnAbove !== undefined && value !== null && value > warnAbove;
  const [nx, ny] = point(end, 30);
  return (
    <figure className={`gauge ${size}${warn ? " warn" : ""}${value === null ? " empty" : ""}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value === null ? undefined : Math.round(v * 100)} aria-valuetext={reading}>
      <svg viewBox="0 0 100 100" aria-hidden>
        {Array.from({ length: 25 }, (_, i) => {
          const deg = START + (SWEEP * i) / 24;
          const [x1, y1] = point(deg, 46);
          const [x2, y2] = point(deg, i % 6 === 0 ? 40 : 43);
          return <line key={i} className={`gauge-tick${START + SWEEP * v >= deg && value !== null ? " lit" : ""}`} x1={x1} y1={y1} x2={x2} y2={y2} />;
        })}
        <path className="gauge-track" d={arcPath(START, START + SWEEP, 36)} />
        {value !== null && v > 0.002 && <path className="gauge-fill" d={arcPath(START, end, 36)} />}
        {value !== null && <line className="gauge-needle" x1={50} y1={50} x2={nx} y2={ny} />}
        <circle className="gauge-hub" cx={50} cy={50} r={3} />
      </svg>
      <figcaption>
        <strong>{reading}</strong>
        <span>{label}</span>
        {sub && <small>{sub}</small>}
      </figcaption>
    </figure>
  );
}
