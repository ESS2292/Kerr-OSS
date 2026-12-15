import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Row, Session } from "./client";
import type { MissionRecord } from "./missions";
import { WorkerXray } from "./WorkerXray";
import { buildWorkerTree, flattenWorkers, workerCounts } from "./worker-xray";

const session = (threadId: string, over: Partial<Session> = {}): Session => ({
  threadId,
  profileId: "p1",
  title: threadId,
  state: "idle",
  unread: false,
  updatedAt: 0,
  cwd: null,
  model: null,
  contextTokens: null,
  contextWindow: null,
  ...over,
});

const turn = (id: string, at: number, cost: number): Row => ({ kind: "turn", id, at, ok: true, cost });
const tool = (id: string, at: number, title: string, input: string, done = true, ok?: boolean): Row => ({
  kind: "tool",
  id,
  at,
  tool: { id, title, summary: "", input, done, ...(ok !== undefined ? { ok } : {}) },
});

const mission: MissionRecord = {
  id: "m1",
  title: "Ship migration",
  createdAt: 1,
  tracks: [
    { profileId: "p1", threadId: "s1", title: "Research", to: "agent" },
    { profileId: "p1", threadId: "s2", title: "Build", to: "code" },
  ],
};

describe("buildWorkerTree", () => {
  it("groups mission tracks under a mission and leaves other sessions top-level", () => {
    const sessions = [
      session("s1", { title: "Research session", state: "running" }),
      session("s2", { title: "Build session", state: "needs-you" }),
      session("s3", { title: "Loose session" }),
    ];
    const tree = buildWorkerTree({ sessions, rows: {}, missions: [mission], usage: {} });

    expect(tree.map((node) => node.kind)).toEqual(["mission", "session"]);
    expect(tree[0]).toMatchObject({ id: "m1", title: "Ship migration", state: "needs-you" });
    expect(tree[0]!.children.map((node) => [node.kind, node.threadId, node.title, node.state])).toEqual([
      ["worker", "s1", "Research", "running"],
      ["worker", "s2", "Build", "needs-you"],
    ]);
    expect(tree[1]).toMatchObject({ id: "s3", kind: "session", threadId: "s3", state: "idle" });
  });

  it("reads cost from turn rows, files from successful edit/write rows, and lastTool from the latest tool row", () => {
    const sessions = [session("s1", { model: { instanceId: "claude", model: "sonnet" } })];
    const rows: Record<string, Row[]> = {
      s1: [
        turn("t1", 1, 0.25),
        tool("a", 2, "Edit", JSON.stringify({ file_path: "/repo/a.ts" }), true, true),
        turn("t2", 3, 0.5),
        tool("b", 4, "Write", JSON.stringify({ filePath: "b.ts" }), true, true),
        tool("c", 5, "Edit", JSON.stringify({ file_path: "/repo/failed.ts" }), true, false),
        tool("d", 6, "Read", JSON.stringify({ path: "/repo/read.ts" }), true, true),
        tool("e", 7, "Bash", JSON.stringify({ command: "ls" }), true, true),
      ],
    };
    const [node] = buildWorkerTree({ sessions, rows, missions: [], usage: {} });

    expect(node!.cost).toBe(0.75);
    expect(node!.files).toEqual(["/repo/a.ts", "b.ts"]);
    expect(node!.lastTool).toBe("Bash");
    expect(node!.model).toBe("sonnet");
  });

  it("handles empty input", () => {
    const tree = buildWorkerTree({ sessions: [], rows: {}, missions: [], usage: {} });
    expect(tree).toEqual([]);
    expect(flattenWorkers(tree)).toEqual([]);
    expect(workerCounts(tree)).toEqual({ total: 0, running: 0, needsYou: 0, failed: 0, idle: 0 });
  });

  it("flattens and counts states", () => {
    const sessions = [
      session("s1", { state: "running" }),
      session("s2", { state: "failed" }),
      session("s3", { state: "needs-you" }),
    ];
    const tree = buildWorkerTree({ sessions, rows: {}, missions: [], usage: {} });
    expect(flattenWorkers(tree).map((node) => node.id)).toEqual(["s1", "s2", "s3"]);
    expect(workerCounts(tree)).toEqual({ total: 3, running: 1, needsYou: 1, failed: 1, idle: 0 });
  });

  it("renders an accessible tree and only offers Open/Stop for thread nodes", () => {
    const branch = buildWorkerTree({
      sessions: [session("s1")],
      rows: {},
      missions: [{ ...mission, tracks: [mission.tracks[0]!] }],
      usage: {},
    });
    const branchHtml = renderToStaticMarkup(createElement(WorkerXray, { nodes: branch, onOpen: () => undefined, onStop: () => undefined }));
    expect(branchHtml).toContain('role="tree"');
    expect(branchHtml).toContain('aria-expanded="true"');
    expect(branchHtml).toContain("Research");

    const nodes = buildWorkerTree({ sessions: [session("s1")], rows: {}, missions: [], usage: {} });
    const html = renderToStaticMarkup(createElement(WorkerXray, { nodes, onOpen: () => undefined, onStop: () => undefined }));
    expect(html).toContain("Open");
    expect(html).toContain("Stop");
    expect(html).toContain("Steer at next checkpoint");
    expect(html).toContain("Send guidance");

    const missionOnly = buildWorkerTree({ sessions: [], rows: {}, missions: [{ ...mission, tracks: [] }], usage: {} });
    const missionHtml = renderToStaticMarkup(createElement(WorkerXray, { nodes: missionOnly, onOpen: () => undefined, onStop: () => undefined }));
    expect(missionHtml).not.toContain(">Open<");
    expect(missionHtml).not.toContain(">Stop<");
  });
});
