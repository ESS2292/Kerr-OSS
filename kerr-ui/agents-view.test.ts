import { describe, expect, it } from "vitest";
import type { Profile, Session } from "./client";
import { activityBins, agentNumbers, averageTurn, countThreads, displayName, dockOf, floorOf, matchesAgent, monogram, roleLine, skillGroups } from "./agents-view";

const p = (id: string, name: string, extra: Partial<Profile> = {}): Profile => ({
  id, name, engine: "e", model: "m", approvalMode: "ask", chief: false, section: "", title: "", description: "", look: { color: "blue" }, mainThread: `${id}-main`, preview: "", ...extra,
});
const s = (profileId: string, state: Session["state"], updatedAt = 1): Session => ({ threadId: `${profileId}-${state}-${updatedAt}`, profileId, title: "", state, unread: false, updatedAt, cwd: null, model: null, contextTokens: null, contextWindow: null });

describe("names and crests", () => {
  it("reads all-caps names as words, keeping brands and acronyms", () => {
    expect(displayName("CLAUDE")).toBe("Claude");
    expect(displayName("OPENAI")).toBe("OpenAI");
    expect(displayName("NVIDIA")).toBe("NVIDIA");
    expect(displayName("Abliterated")).toBe("Abliterated");
    expect(displayName("Chief of Staff")).toBe("Chief of Staff");
  });
  it("makes a monogram", () => {
    expect(monogram("Chief of Staff")).toBe("CO");
    expect(monogram("Kerr")).toBe("KE");
    expect(monogram("GitHub")).toBe("GH");
    expect(monogram("")).toBe("?");
  });
  it("never repeats the name under it", () => {
    expect(roleLine(p("a", "CLAUDE", { title: "Claude Models" }), null, "Claude")).toBe("Claude · General");
    expect(roleLine(p("a", "Zen", { title: "Writes release notes" }))).toBe("Writes release notes");
    expect(roleLine(p("a", "Zen"), "Reviews pull requests")).toBe("Reviews pull requests");
  });
});

describe("the floor", () => {
  it("puts the chief on top and heads first in their departments", () => {
    const team = [p("c", "Kerr"), p("h", "Head", { section: "Eng" }), p("m", "Member", { section: "Eng" }), p("g", "Loose")];
    const floor = floorOf(team, { Eng: "h" }, "c", (x) => x || "General");
    expect(floor.chief?.id).toBe("c");
    expect(floor.departments.map((d) => d.name)).toEqual(["Eng", "General"]);
    expect(floor.departments[0]!.head?.id).toBe("h");
    expect(floor.departments[0]!.members.map((m) => m.id)).toEqual(["m"]);
  });
});

describe("numbers", () => {
  it("counts sessions per agent without rescanning for every profile", () => {
    const team = [p("a", "A"), p("b", "B"), p("c", "C")];
    const counts = countThreads(team, [s("a", "idle", 1), s("a", "running", 2), s("b", "idle", 3)]);
    expect(counts.get("a")).toBe(2);
    expect(counts.get("b")).toBe(1);
    expect(counts.get("c") ?? 0).toBe(0);
  });
  it("matches the same agents in the roster and the team floor", () => {
    const ada = p("a", "Ada", { title: "Reviewer", section: "Engineering" });
    expect(matchesAgent(ada, "ada")).toBe(true);
    expect(matchesAgent(ada, "review")).toBe(true);
    expect(matchesAgent(ada, "eng")).toBe(true);
    expect(matchesAgent(ada, "max")).toBe(false);
    expect(matchesAgent(ada, "")).toBe(true);
  });
  it("counts sessions and success", () => {
    const n = agentNumbers("a", [s("a", "idle", 1), s("a", "idle", 2), s("a", "failed", 3), s("a", "running", 4), s("b", "failed", 5)]);
    expect(n).toMatchObject({ sessions: 4, working: 1, finished: 2, failed: 1, lastActive: 4 });
    expect(n.successRate).toBeCloseTo(2 / 3);
    expect(agentNumbers("z", []).successRate).toBeNull();
  });
  it("averages turn time", () => {
    expect(averageTurn([{ seconds: 10 }, { seconds: 20 }, { seconds: 0 }])).toBe(15);
    expect(averageTurn([])).toBeNull();
  });
  it("bins the last day", () => {
    const now = 1_000_000_000;
    const bins = activityBins([{ t: now - 60_000, run: { a: 2 }, need: [] }, { t: now - 25 * 3_600_000, run: { a: 5 }, need: [] }], "a", now, 24);
    expect(bins[23]).toBe(2);
    expect(bins.reduce((x, y) => x + y, 0)).toBe(2);
  });
  it("docks the most recently used agents", () => {
    const dock = dockOf([p("a", "A"), p("b", "B"), p("c", "C")], [s("b", "idle", 9), s("c", "idle", 3)], 2);
    expect(dock.map((x) => x.id)).toEqual(["b", "c"]);
  });
  it("groups skills by their first word", () => {
    const g = skillGroups([{ name: "backend-design" }, { name: "backend-audit" }, { name: "pdf" }, { name: "figma:use" }, { name: "figma:spec" }]);
    expect(g[0]!.names.length).toBe(2);
    expect(g.find((x) => x.group === "Other")!.names).toEqual(["pdf"]);
  });
});
