import type { Row, Session, SessionState, Usage } from "./client";
import type { MissionRecord } from "./missions";

export interface WorkerNode {
  id: string;
  title: string;
  kind: "mission" | "session" | "crew" | "worker";
  state: SessionState;
  children: WorkerNode[];
  threadId?: string;
  model?: string;
  cost?: number;
  files?: string[];
  lastTool?: string;
}

export interface WorkerTreeInput {
  sessions: readonly Session[];
  rows: Readonly<Record<string, readonly Row[]>>;
  missions: readonly MissionRecord[];
  usage: Readonly<Record<string, Usage>>;
}

export interface WorkerCounts {
  total: number;
  running: number;
  needsYou: number;
  failed: number;
  idle: number;
}

const EDIT_TOOL = /^(edit|write|multiedit|notebookedit|apply|patch|str_replace|create)/i;
const FILE_KEYS = ["file_path", "filePath", "path", "notebook_path"] as const;

function toolFile(input: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  for (const key of FILE_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function rollup(children: readonly WorkerNode[]): SessionState {
  if (children.some((child) => child.state === "needs-you")) return "needs-you";
  if (children.some((child) => child.state === "failed")) return "failed";
  if (children.some((child) => child.state === "running")) return "running";
  return "idle";
}

function sessionNode(session: Session, kind: WorkerNode["kind"], title: string, sessionRows: readonly Row[]): WorkerNode {
  let cost = 0;
  let lastTool: string | undefined;
  let lastToolAt = -Infinity;
  const files: string[] = [];
  for (const row of sessionRows) {
    if (row.kind === "turn") {
      cost += row.cost ?? 0;
      continue;
    }
    if (row.kind !== "tool") continue;
    if (row.at >= lastToolAt) {
      lastToolAt = row.at;
      lastTool = row.tool.title;
    }
    if (!row.tool.done || row.tool.ok === false || !EDIT_TOOL.test(row.tool.title.trim())) continue;
    const file = toolFile(row.tool.input);
    if (file && !files.includes(file)) files.push(file);
  }
  return {
    id: session.threadId,
    title,
    kind,
    state: session.state,
    children: [],
    threadId: session.threadId,
    ...(session.model?.model ? { model: session.model.model } : {}),
    cost,
    files,
    ...(lastTool !== undefined ? { lastTool } : {}),
  };
}

export function buildWorkerTree({ sessions, rows, missions }: WorkerTreeInput): WorkerNode[] {
  const byThread = new Map(sessions.map((session) => [session.threadId, session]));
  const grouped = new Set<string>();
  const missionNodes = missions.map((mission): WorkerNode => {
    const children = mission.tracks.map((track): WorkerNode => {
      grouped.add(track.threadId);
      const session = byThread.get(track.threadId);
      if (!session) {
        return {
          id: track.threadId,
          title: track.title,
          kind: "worker",
          state: "idle",
          children: [],
          threadId: track.threadId,
          cost: 0,
          files: [],
        };
      }
      return sessionNode(session, "worker", track.title || session.title, rows[track.threadId] ?? []);
    });
    const files: string[] = [];
    for (const child of children) {
      for (const file of child.files ?? []) if (!files.includes(file)) files.push(file);
    }
    return {
      id: mission.id,
      title: mission.title,
      kind: "mission",
      state: rollup(children),
      children,
      cost: children.reduce((sum, child) => sum + (child.cost ?? 0), 0),
      files,
    };
  });
  const loose = sessions
    .filter((session) => !grouped.has(session.threadId))
    .map((session) => sessionNode(session, "session", session.title, rows[session.threadId] ?? []));
  return [...missionNodes, ...loose];
}

export function flattenWorkers(nodes: readonly WorkerNode[]): WorkerNode[] {
  const flat: WorkerNode[] = [];
  for (const node of nodes) {
    flat.push(node);
    if (node.children.length) flat.push(...flattenWorkers(node.children));
  }
  return flat;
}

export function workerCounts(nodes: readonly WorkerNode[]): WorkerCounts {
  const all = flattenWorkers(nodes);
  return {
    total: all.length,
    running: all.filter((node) => node.state === "running").length,
    needsYou: all.filter((node) => node.state === "needs-you").length,
    failed: all.filter((node) => node.state === "failed").length,
    idle: all.filter((node) => node.state === "idle").length,
  };
}
