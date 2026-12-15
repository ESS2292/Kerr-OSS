import { useId, useState } from "react";
import type { Signal, SignalScan } from "./signals-client";
import { layoutSignals, type Freshness } from "./signal-radar";
import "./signal-radar-controls.css";

export interface SignalRadarProps {
  signals: Signal[];
  scanning: boolean;
  scan?: SignalScan | null;
  onScan: () => void;
  onSave: (signal: Signal) => void;
}
type Filter = "all" | Freshness;
const filters: readonly { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "fresh", label: "Fresh" },
  { id: "recent", label: "Recent" },
  { id: "older", label: "Older" },
  { id: "unknown", label: "Unknown" },
];

const freshnessLabel: Record<Freshness, string> = {
  fresh: "Fresh",
  recent: "Recent",
  older: "Older",
  unknown: "Publication time unknown",
};

function ageLabel(hours: number): string {
  if (!Number.isFinite(hours)) return "Publication time unknown";
  if (hours < 1) return Math.max(1, Math.round(hours * 60)) + "m old";
  if (hours < 48) return Math.round(hours) + "h old";
  return Math.round(hours / 24) + "d old";
}

const keyOf = (signal: Signal) => signal.source + ":" + signal.id;
const timeLabel = (value: string | number) => new Date(value).toLocaleString();

export function SignalRadar({ signals, scanning, scan, onScan, onSave }: SignalRadarProps) {
  const [filter, setFilter] = useState<Filter>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const detailId = useId();
  const points = layoutSignals(signals, Date.now());
  const visible = filter === "all" ? points : points.filter(point => point.freshness === filter);
  const selected = visible.find(point => keyOf(point) === selectedKey);
  const source = scan?.sources?.find(entry => entry.name === selected?.source);
  const unavailable = scan?.sources?.filter(entry => !entry.available) ?? [];
  const lastGood = scan?.lastSuccessfulAt;
  const unavailableText = unavailable.length
    ? unavailable.map(entry => entry.name).join(" and ") + " unavailable." +
      (scan?.showingPrevious ? " Showing results from the last complete scan." : signals.length ? " Results are partial." : "")
    : null;

  return (
    <section aria-label="Signal radar" className="signal-radar-panel">
      <header className="signal-radar-header">
        <h3>Signal radar</h3>
        <button type="button" className="small" onClick={onScan} disabled={scanning}>{scanning ? "Scanning…" : "Scan"}</button>
      </header>
      {unavailableText && <p role="status" className="quiet">{unavailableText}</p>}
      {lastGood !== undefined && <p className="quiet">Last complete scan {timeLabel(lastGood)}</p>}
      {points.length > 0 && <div className="artifacts-filters" role="group" aria-label="Signal freshness">
        {filters.map(({ id, label }) => {
          const count = id === "all" ? points.length : points.reduce((total, point) => total + Number(point.freshness === id), 0);
          return <button key={id} type="button" className={id === filter ? "on" : ""} aria-pressed={id === filter}
            onClick={() => setFilter(id)}>{label} · {count}</button>;
        })}
      </div>}
      <div className="signal-radar-content">
        <svg viewBox="0 0 100 100" role="img" aria-label="Radar of signal freshness" className="signal-radar-chart">
          <circle cx="50" cy="50" r="44" fill="none" stroke="var(--line)" />
          <circle cx="50" cy="50" r="32" fill="none" stroke="var(--line)" />
          <circle cx="50" cy="50" r="20" fill="none" stroke="var(--line)" />
          <circle cx="50" cy="50" r="3" fill="var(--accent)" />
          {visible.map(point => (
            <g key={keyOf(point)} className="signal-radar-point" onClick={() => setSelectedKey(keyOf(point))}>
              <circle cx={point.x} cy={point.y} r={point.r}
                fill={point.freshness === "fresh" || selected === point ? "var(--accent)" : "var(--dim)"}
                stroke={selected === point ? "var(--ink)" : undefined}
                fillOpacity={point.freshness === "older" ? 0.55 : 0.9}>
                <title>{point.title} · {ageLabel(point.ageHours)}</title>
              </circle>
            </g>
          ))}
        </svg>
        <div className="signal-radar-results">
          {visible.length === 0 ? <p className="quiet">
            {points.length ? "No signals match this filter." : unavailableText ? "Scan again to retry unavailable sources."
              : scan ? "No signals found for this topic." : "No signals yet. Scan when you want fresh sources."}
          </p> : <ul aria-label="Signal sources" className="signal-radar-sources">
            {visible.map(point => (
              <li key={keyOf(point)}>
                <div>
                  <button type="button" className="link signal-radar-source" aria-expanded={selected === point}
                    aria-controls={selected === point ? detailId : undefined}
                    onClick={() => setSelectedKey(selected === point ? null : keyOf(point))}>{point.title}</button>
                  <p className="quiet">{point.source} · {freshnessLabel[point.freshness]}
                    {Number.isFinite(point.ageHours) && <> · {ageLabel(point.ageHours)}</>}</p>
                </div>
                <a href={point.url} target="_blank" rel="noopener noreferrer" className="link small" aria-label={"Open source for " + point.title}>Open</a>
                <button type="button" className="small" onClick={() => {
                  const item = signals.find(entry => keyOf(entry) === keyOf(point));
                  if (item) onSave(item);
                }}>Save</button>
              </li>
            ))}
          </ul>}
          {selected && <section id={detailId} className="signal-radar-detail" aria-label="Signal details">
            <h4>{selected.title}</h4>
            <dl>
              <div><dt>Published</dt><dd>{selected.freshness === "unknown" ? freshnessLabel.unknown : timeLabel(selected.publishedAt)}</dd></div>
              <div><dt>Source</dt><dd>{selected.source} · {source ? source.available ? "Available" : "Unavailable" : "Availability unknown"}</dd></div>
              {scan && <div><dt>Last scan</dt><dd>{timeLabel(scan.scannedAt)}</dd></div>}
              {scan?.showingPrevious && lastGood !== undefined && <div><dt>Results from</dt><dd>{timeLabel(lastGood)}</dd></div>}
            </dl>
            <a href={selected.url} target="_blank" rel="noopener noreferrer" className="link small">Open source</a>
          </section>}
        </div>
      </div>
      <p role="status" aria-live="polite" className="quiet">
        {scanning ? "Scanning sources…" : visible.length + (visible.length === 1 ? " signal" : " signals")}
      </p>
    </section>
  );
}
