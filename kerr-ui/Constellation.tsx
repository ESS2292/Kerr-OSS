// The Map tab: the session's changed files as a constellation, so you see the shape of a change before reading it.
// Folders are named clusters joined by faint lines; files are stars sized and lit by how much changed. Click a star to
// open the file.
import { useMemo, useState } from "react";
import type { ChangesState } from "./Changes";
import { constellation, type Star } from "./constellation-layout";
import { requestOpenFile } from "./FilesPane";
import { Empty, Skeleton } from "./EmptyState";

const GLOW: Record<Star["status"], string> = { modified: "var(--ice)", added: "#8ff0b0", deleted: "#ff8a8f" };

export function Constellation({ changes }: { changes: ChangesState }) {
  const files = changes.view?.files;
  const sky = useMemo(() => constellation(files ?? []), [files]);
  const [hover, setHover] = useState<Star | null>(null);
  if (changes.error) return <p className="quiet" role="status">{changes.error}</p>;
  if (!files) return <Skeleton label="Reading the changes" block lines={3} />;
  if (!files.length) return <Empty title="A clear sky">Each file the agent touches lights up here as a star.</Empty>;
  const total = sky.reduce((n, g) => n + g.stars.length, 0);
  return (
    <div className="constellation">
      <svg viewBox="0 0 100 100" role="img" aria-label={`${total} changed files in ${sky.length} folders`}>
        <defs>
          {Object.entries(GLOW).map(([status, color]) => (
            <radialGradient key={status} id={`star-glow-${status}`}><stop offset="0" stopColor="#fff" stopOpacity="0.9" /><stop offset="0.25" stopColor={color} stopOpacity="0.6" /><stop offset="1" stopColor={color} stopOpacity="0" /></radialGradient>
          ))}
        </defs>
        {sky.map((g) => (
          <g key={g.name} className="cluster">
            {g.stars.slice(1).map((s, i) => <line key={s.path} className="con-line" x1={g.stars[i]!.x} y1={g.stars[i]!.y} x2={s.x} y2={s.y} />)}
            <text className="con-name" x={g.x} y={Math.min(97, Math.max(...g.stars.map((s) => s.y)) + 5.5)} textAnchor="middle">{g.name === "." ? "project root" : g.name}</text>
          </g>
        ))}
        {sky.flatMap((g) => g.stars).map((s, i) => (
          <g key={s.path} className={`star ${s.status}${hover?.path === s.path ? " on" : ""}`} style={{ animationDelay: `${(i % 9) * 0.4}s` }}
            onPointerEnter={() => setHover(s)} onPointerLeave={() => setHover(null)}
            onClick={() => { if (s.status !== "deleted") requestOpenFile(s.path); }}>
            <circle className="star-halo" cx={s.x} cy={s.y} r={s.r * 3.2} fill={`url(#star-glow-${s.status})`} opacity={s.glow} />
            <circle className="star-core" cx={s.x} cy={s.y} r={s.r * 0.45} />
            <circle className="star-hit" cx={s.x} cy={s.y} r={Math.max(2.4, s.r * 1.4)}><title>{`${s.path} · +${s.added} -${s.removed}`}</title></circle>
          </g>
        ))}
      </svg>
      <div className="con-legend">
        {hover
          ? <span><strong>{hover.name}</strong> <span className="mono">{hover.path}</span> <b className="add">+{hover.added}</b> <b className="del">-{hover.removed}</b></span>
          : <span>{total} {total === 1 ? "file" : "files"} in {sky.length} {sky.length === 1 ? "folder" : "folders"} · brighter means more changed</span>}
        <span className="con-key"><i className="modified" />changed <i className="added" />new <i className="deleted" />deleted</span>
      </div>
    </div>
  );
}
