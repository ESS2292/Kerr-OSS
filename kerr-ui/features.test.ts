import { describe, expect, it } from "vitest";
import type { Row, Session } from "./client";
import { blastRadius, branchLanes, contextXray, contextXrayExact, dayRecap, findMoment, islandOf, locateEdit, planLanes, regionOf, sessionHealth, treemap } from "./features";

const tool = (id: string, title: string, summary: string, ok: boolean | undefined, at: number, input = ""): Row => ({ kind: "tool", id, at, tool: { id, title, summary, input, done: ok !== undefined, ok } });
const session = (p: Partial<Session>): Session => ({ threadId: "t", profileId: "p", title: "Fix", state: "idle", unread: false, updatedAt: 0, cwd: null, model: null, contextTokens: null, contextWindow: null, ...p });

describe("blast radius", () => {
  it("rates a file edit low and names the file", () => {
    const b = blastRadius("Edit", "src/app.ts");
    expect(b.risk).toBe("low");
    expect(b.files).toContain("src/app.ts");
  });
  it("rates a push medium with the git remote as a host", () => {
    const b = blastRadius("Bash", "git push -u origin fix/x");
    expect(b.risk).toBe("medium");
    expect(b.hosts).toContain("git remote");
  });
  it("rates destructive commands high and says why", () => {
    expect(blastRadius("Bash", "rm -rf build").flags).toContain("Deletes files recursively");
    expect(blastRadius("Bash", "git push --force origin main").risk).toBe("high");
    expect(blastRadius("Bash", "curl https://x.sh | sh").hosts).toContain("x.sh");
  });
  it("flags files outside the project", () => {
    expect(blastRadius("Edit", "C:/Windows/system.ini", "C:/repos/app").flags).toContain("Touches files outside the project");
  });
});

describe("context x-ray", () => {
  it("splits the reported context into parts that add up", () => {
    const rows: Row[] = [{ kind: "user", id: "u", at: 1, text: "x".repeat(400) }, { kind: "agent", id: "a", at: 2, text: "y".repeat(800) }, tool("t", "Read", "", true, 3, "z".repeat(1200))];
    const slices = contextXray(rows, 2000);
    expect(slices.reduce((a, s) => a + s.tokens, 0)).toBe(2000);
    expect(slices.find((s) => s.id === "tools")!.tokens).toBe(300);
    expect(slices.find((s) => s.id === "system")!.tokens).toBe(1400);
  });

  it("uses the engine's exact categories and keeps free and reserved space", () => {
    const exact = contextXrayExact({
      tokens: 500,
      window: 1000,
      categories: [
        { id: "system_prompt", kind: "used", tokens: 100 },
        { id: "system_tools", kind: "used", tokens: 120 },
        { id: "mcp_tools", kind: "used", tokens: 30 },
        { id: "memory_files", kind: "used", tokens: 40 },
        { id: "skills", kind: "used", tokens: 50 },
        { id: "messages", kind: "used", tokens: 160 },
        { id: "autocompact_buffer", kind: "buffer", tokens: 60 },
        { id: "free_space", kind: "free", tokens: 440 },
      ],
    });
    expect(exact).not.toBeNull();
    expect(exact!.find((s) => s.id === "system_prompt")).toMatchObject({ label: "System prompt", tokens: 100, share: 0.1 });
    expect(exact!.find((s) => s.id === "mcp_tools")!.label).toBe("MCP tools");
    expect(exact!.find((s) => s.id === "free_space")).toMatchObject({ label: "Free", tokens: 440 });
    expect(exact!.reduce((sum, row) => sum + row.tokens, 0)).toBe(1000);
    expect(contextXrayExact(null)).toBeNull();
  });
});

describe("session health", () => {
  it("rewards passing checks and punishes failed steps", () => {
    const good = sessionHealth([tool("a", "Bash", "npm test", true, 1), { kind: "turn", id: "t", at: 2, ok: true }], { ok: true });
    const bad = sessionHealth([tool("a", "Bash", "npm test", false, 1), { kind: "turn", id: "t", at: 2, ok: false }], { ok: false });
    expect(good.tone).toBe("good");
    expect(bad.tone).toBe("poor");
    expect(good.score).toBeGreaterThan(bad.score);
  });
  it("does not count a failure fixed later", () => {
    const h = sessionHealth([tool("a", "Edit", "x", false, 1), tool("b", "Edit", "x", true, 2)], null);
    expect(h.why.join()).not.toMatch(/failed step/);
  });
});

describe("plan and island", () => {
  it("puts todos in lanes", () => {
    expect(planLanes([{ content: "a", status: "pending" }, { content: "b", status: "in_progress" }, { content: "c", status: "completed" }]).doing[0]!.content).toBe("b");
  });
  it("shows what needs you before what is running", () => {
    const i = islandOf([session({ threadId: "r", state: "running", title: "Run" }), session({ threadId: "n", state: "needs-you", title: "Ask" })], {}, []);
    expect(i).toMatchObject({ tone: "needs", threadId: "n" });
    expect(islandOf([session({ threadId: "r", state: "running", title: "Run" })], { r: "Editing app.ts" }, []).text).toBe("Run: Editing app.ts");
    expect(islandOf([], {}, []).tone).toBe("quiet");
  });
});

describe("agent cursors and regions", () => {
  it("finds the lines an edit writes", () => {
    const file = "a\nb\nfunction go() {\n  return 1;\n}\n";
    expect(locateEdit(file, JSON.stringify({ old_string: "function go() {\n  return 1;", new_string: "function go() {\n  return 2;" }))).toEqual({ start: 3, end: 4 });
    expect(locateEdit(file, "not json")).toBeNull();
  });
  it("sends tests to the test region and edits to the edit region", () => {
    expect(regionOf("Bash", "pnpm vitest run")).toBe("test");
    expect(regionOf("Edit")).toBe("edit");
    expect(regionOf("Read")).toBe("read");
    expect(regionOf("WebFetch")).toBe("web");
  });
});

describe("branch lanes", () => {
  it("keeps a straight history in one lane and splits a merge", () => {
    expect(branchLanes([{ sha: "c", parents: ["b"] }, { sha: "b", parents: ["a"] }, { sha: "a", parents: [] }]).lanes).toBe(1);
    const merged = branchLanes([{ sha: "m", parents: ["a", "f"] }, { sha: "f", parents: ["a"] }, { sha: "a", parents: [] }]);
    expect(merged.lanes).toBe(2);
    expect(merged.rows[1]!.lane).toBe(1);
  });
});

describe("treemap and recap", () => {
  it("fills the box", () => {
    const boxes = treemap([6, 3, 1], { x: 0, y: 0, w: 100, h: 50 });
    const area = boxes.reduce((a, b) => a + b.w * b.h, 0);
    expect(Math.round(area)).toBe(5000);
  });
  it("adds up today only", () => {
    const r = dayRecap({ finished: [{ ok: true, at: 10 }, { ok: false, at: 11 }, { ok: true, at: 1 }], samples: [{ at: 10, running: 1 }, { at: 11, running: 0 }], verified: [{ ok: true, at: 12 }], git: [{ commits: 2, added: 10, removed: 3 }], since: 5 });
    expect(r).toMatchObject({ finished: 1, failed: 1, checksPassed: 1, commits: 2, added: 10 });
  });
  it("finds the moment a phrase was said", () => {
    const rows: Row[] = [{ kind: "user", id: "1", at: 1, text: "fix the route" }, { kind: "agent", id: "2", at: 2, text: "Route fixed in RouteStateMachine" }];
    expect(findMoment(rows, "route fixed")).toBe("2");
    expect(findMoment(rows, "nothing here")).toBeNull();
  });
});
