import { describe, expect, it } from "vitest";
import type { Profile, Row, Session } from "./client";
import { costPerTurn, fixFor, money, plainStatus, plainStep, routeAsk, STARTERS, titleFrom } from "./ux";

const profiles = [{ id: "k", name: "Kerr" }, { id: "r", name: "Researcher" }] as unknown as Profile[];
const last = { cwd: "C:\\repos\\kerr-main", profileId: "k" };

describe("just ask routing", () => {
  it("sends a named agent's request to that agent", () => {
    expect(routeAsk("@Researcher find three sources on Mica", profiles, "k", last)).toMatchObject({ to: "agent", profileId: "r" });
    expect(routeAsk("ask Researcher what changed in Electron 43", profiles, "k", last)).toMatchObject({ to: "agent", profileId: "r" });
  });
  it("sends comparisons to the room and code work to Code in the last project", () => {
    expect(routeAsk("Compare Postgres and SQLite for this", profiles, "k", last).to).toBe("chats");
    expect(routeAsk("fix the failing test in App.tsx", profiles, "k", last)).toMatchObject({ to: "code", cwd: "C:\\repos\\kerr-main", why: "Code work, in kerr-main" });
  });
  it("sends everything else to the Chief of Staff", () => {
    expect(routeAsk("plan my week", profiles, "k", last)).toMatchObject({ to: "agent", profileId: "k" });
    expect(routeAsk("plan my week", [], null, last).to).toBe("chats");
  });
  it("makes a short title", () => {
    expect(titleFrom("Fix the login test. It fails on CI since Monday.")).toBe("Fix the login test");
    expect(titleFrom("@Researcher find three good sources about mica materials on windows eleven please")).toBe("find three good sources about mica materials on…");
  });
});

describe("plain English", () => {
  it("names a step in plain words", () => {
    expect(plainStep({ title: "Edit", summary: "src/App.tsx" })).toBe("Editing App.tsx");
    expect(plainStep({ title: "Bash", summary: "pnpm test" })).toBe("Running pnpm test");
    expect(plainStep({ title: "Grep", summary: "useKerr" })).toBe("Searching for useKerr");
    expect(plainStep({ title: "Frobnicate", summary: "x" })).toBe("Frobnicate x");
  });
  it("says how a session is doing in one line", () => {
    const s = (state: Session["state"]) => ({ state, title: "Fix it" }) as Session;
    const rows = [{ kind: "tool", id: "1", at: 1, tool: { id: "1", title: "Edit", summary: "a/b.ts", input: "", done: true, ok: true } }] as Row[];
    const todos = [{ content: "a", status: "completed" }, { content: "b", status: "in_progress" }] as never;
    expect(plainStatus(s("running"), rows, todos, false)).toBe("Editing b.ts · 1 of 2 steps done");
    expect(plainStatus(s("running"), rows, null, true)).toBe("Writing a reply");
    expect(plainStatus(s("needs-you"), rows, todos, false)).toBe("Waiting on you · 1 of 2 steps done");
    expect(plainStatus(s("idle"), rows, todos, false)).toBe("Paused · 1 of 2 steps done");
    expect(plainStatus(s("idle"), rows, null, false)).toBe("Idle");
  });
});

describe("errors, starters and cost", () => {
  it("offers the fix that fits", () => {
    expect(fixFor("Claude is signed out. Sign in again.")?.kind).toBe("settings");
    expect(fixFor("429 Too Many Requests")?.label).toBe("Switch model");
    expect(fixFor("spawn codex ENOENT")?.kind).toBe("engines");
    expect(fixFor("fetch failed")?.kind).toBe("retry");
    expect(fixFor("The model refused")).toBeNull();
  });
  it("has starter jobs with prompts", () => {
    expect(STARTERS.length).toBeGreaterThanOrEqual(5);
    expect(new Set(STARTERS.map((s) => s.id)).size).toBe(STARTERS.length);
  });
  it("prices a turn", () => {
    expect(costPerTurn({ cost: 0.3, turns: [1, 2, 3], unpriced: 0 })).toBeCloseTo(0.1);
    expect(costPerTurn({ cost: 0, turns: [1], unpriced: 1 })).toBeNull();
    expect(money(0.004)).toBe("under 1¢");
    expect(money(0.1)).toBe("10¢");
    expect(money(2.5)).toBe("$2.50");
  });
});
