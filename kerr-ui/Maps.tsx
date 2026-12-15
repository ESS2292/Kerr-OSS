// Two maps of a project, for a Code session's panel. Branches: the recent history as a graph, each branch with its
// worktree and the sessions working there, ahead and behind main. Atlas: the repo as a city map, folders sized by code,
// lit by this week's changes and coloured by which model made them (server/kerr/insight.ts).
import { useEffect, useMemo, useState } from "react";
import type { Session } from "./client";
import { Empty, Skeleton } from "./EmptyState";
import { branchLanes, treemap } from "./features";
import { signatureColor } from "./model-signature";
import { duration } from "./ux-more";

type GraphCommit = { sha: string; parents: string[]; subject: string; at: number; author: string; refs: string[] };
type GraphBranch = { name: string; sha: string; current: boolean; worktree: string | null; ahead: number; behind: number };
type Graph = { commits: GraphCommit[]; branches: GraphBranch[]; base: string | null };

const key = (p: string | null) => (p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
/** The repo a worktree belongs to: Kerr keeps session copies under <repo>/.kerr-worktrees/<name>. */
export const repoOf = (cwd: string) => cwd.replace(/[\\/](\.kerr-worktrees|worktrees)[\\/].*$/i, "");

function useInsight<T>(path: string, cwd: string): { data: T | null; error: string | null } {
  const [state, setState] = useState<{ data: T | null; error: string | null }>({ data: null, error: null });
  useEffect(() => {
    let live = true;
    setState({ data: null, error: null });
    fetch(`/api/kerr/insight/${path}?cwd=${encodeURIComponent(cwd)}`).then(async (r) => {
      const body = (await r.json()) as T & { error?: string };
      if (live) setState(r.ok ? { data: body, error: null } : { data: null, error: body.error ?? `${r.status}` });
    }, (e: Error) => { if (live) setState({ data: null, error: e.message }); });
    return () => { live = false; };
  }, [path, cwd]);
  return state;
}

const ROW = 26;
const LANE = 14;

export function BranchMap({ cwd, sessions, onOpen }: { cwd: string; sessions: Session[]; onOpen: (threadId: string) => void }) {
  const repo = repoOf(cwd);
  const { data, error } = useInsight<Graph>("branches", repo);
  const layout = useMemo(() => (data ? branchLanes(data.commits.slice(0, 60)) : null), [data]);
  if (error) return <Empty title="No branch map">{error}</Empty>;
  if (!data || !layout) return <Skeleton label="Reading the branches" block lines={4} />;
  const index = new Map(layout.rows.map((r, i) => [r.sha, i]));
  const width = layout.lanes * LANE + 10;
  const tip = new Map(data.branches.map((b) => [b.sha, b]));
  const color = (lane: number) => `hsl(${(lane * 67 + 350) % 360} 72% 62%)`;
  return (
    <div className="branch-map">
      <ul className="branch-list">
        {data.branches.slice(0, 10).map((b) => {
          const here = sessions.filter((s) => b.worktree && key(s.cwd) === key(b.worktree));
          return (
            <li key={b.name} className={b.current ? "current" : ""}>
              <span className="mono">{b.name}</span>
              {data.base && b.name !== data.base && <small className="ab"><b className="ahead">{b.ahead}↑</b> <b className="behind">{b.behind}↓</b></small>}
              {b.worktree && <small className="wt" title={b.worktree}>worktree</small>}
              {here.map((s) => <button key={s.threadId} className={`pill ${s.state}`} onClick={() => onOpen(s.threadId)} title={s.title}>{s.title.slice(0, 18) || "session"}</button>)}
            </li>
          );
        })}
      </ul>
      <div className="graph" style={{ height: layout.rows.length * ROW }}>
        <svg width={width} height={layout.rows.length * ROW} aria-hidden>
          {layout.rows.map((r, i) => r.parents.map((p) => {
            const j = index.get(p.sha);
            const y1 = i * ROW + ROW / 2; const x1 = 6 + r.lane * LANE;
            const y2 = j === undefined ? layout.rows.length * ROW : j * ROW + ROW / 2; const x2 = 6 + p.lane * LANE;
            const mid = y1 + ROW * 0.6;
            return <path key={`${r.sha}-${p.sha}`} d={x1 === x2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${mid} ${x2} ${y1} ${x2} ${Math.min(y2, mid + ROW / 2)}V${y2}`} stroke={color(p.lane)} />;
          }))}
          {layout.rows.map((r, i) => <circle key={r.sha} cx={6 + r.lane * LANE} cy={i * ROW + ROW / 2} r={tip.has(r.sha) ? 4.5 : 3} fill={tip.has(r.sha) ? color(r.lane) : "var(--l0)"} stroke={color(r.lane)} />)}
        </svg>
        <ol>
          {layout.rows.map((r, i) => {
            const c = data.commits[i]!;
            return (
              <li key={r.sha} style={{ height: ROW, paddingLeft: width + 6 }}>
                {c.refs.filter((x) => !x.startsWith("origin/")).map((x) => <span key={x} className="ref">{x}</span>)}
                <span className="subject">{c.subject}</span>
                <small>{duration(Date.now() - c.at)} ago</small>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}

type Folder = { path: string; bytes: number; files: number; churn: number; byAuthor: Record<string, number> };

export function Atlas({ cwd }: { cwd: string }) {
  const { data, error } = useInsight<{ folders: Folder[] }>("atlas", repoOf(cwd));
  const [hover, setHover] = useState<Folder | null>(null);
  const W = 360; const H = 300;
  const folders = useMemo(() => (data?.folders ?? []).filter((f) => f.bytes > 0).slice(0, 36), [data]);
  const boxes = useMemo(() => treemap(folders.map((f) => Math.sqrt(f.bytes)), { x: 0, y: 0, w: W, h: H }), [folders]);
  if (error) return <Empty title="No atlas">{error}</Empty>;
  if (!data) return <Skeleton label="Mapping the repo" block lines={3} />;
  if (!folders.length) return <Empty title="An empty map">This repo has no tracked files yet.</Empty>;
  const peak = Math.max(1, ...folders.map((f) => f.churn));
  const authors = new Map<string, number>();
  for (const f of folders) for (const [a, n] of Object.entries(f.byAuthor)) authors.set(a, (authors.get(a) ?? 0) + n);
  const top = (f: Folder) => Object.entries(f.byAuthor).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return (
    <div className="atlas">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${folders.length} folders, sized by code, lit by this week's changes`}>
        {folders.map((f, i) => {
          const b = boxes[i]!;
          if (b.w < 1 || b.h < 1) return null;
          const heat = f.churn / peak;
          const who = top(f);
          return (
            <g key={f.path} onPointerEnter={() => setHover(f)} onPointerLeave={() => setHover(null)}>
              <rect x={b.x + 1} y={b.y + 1} width={Math.max(0, b.w - 2)} height={Math.max(0, b.h - 2)} rx={3}
                fill={who && heat > 0 ? signatureColor(who, 52) : "var(--l3)"} fillOpacity={heat > 0 ? 0.18 + heat * 0.7 : 1} stroke="var(--hair-strong)" />
              {b.w > 46 && b.h > 18 && <text x={b.x + 6} y={b.y + 14}>{f.path === "." ? "root" : f.path.split("/").pop()}</text>}
            </g>
          );
        })}
      </svg>
      <p className="atlas-read">{hover ? <><b className="mono">{hover.path}</b> · {hover.files} files · {hover.churn ? `${hover.churn} lines changed this week` : "quiet this week"}{top(hover) ? ` · mostly ${top(hover)}` : ""}</> : "Sized by code. Brighter where more changed in the last 7 days; coloured by who changed it."}</p>
      <ul className="atlas-legend">
        {[...authors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([a, n]) => <li key={a}><i style={{ background: signatureColor(a, 52) }} />{a}<b>{n}</b></li>)}
      </ul>
    </div>
  );
}
