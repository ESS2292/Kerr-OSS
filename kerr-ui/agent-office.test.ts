import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Profile, Session } from "./client";
import { AgentOffice } from "./AgentOffice";
import { agentStatus, officeRooms } from "./agent-office";

const profile = (id: string, section: string, over: Partial<Profile> = {}): Profile => ({
  id,
  name: id,
  engine: "engine",
  model: "",
  approvalMode: "ask",
  chief: false,
  section,
  title: "",
  description: "",
  look: { color: "green" },
  mainThread: "",
  preview: "",
  ...over,
});

const session = (threadId: string, profileId: string, state: Session["state"], updatedAt: number, title: string): Session => ({
  threadId,
  profileId,
  title,
  state,
  unread: false,
  updatedAt,
  cwd: null,
  model: null,
  contextTokens: null,
  contextWindow: null,
});

describe("officeRooms", () => {
  it("groups profiles by section, with General last, and uses the latest session per desk", () => {
    const profiles = [
      profile("marketer", "Marketing", { name: "Marketer" }),
      profile("engineer", "Engineering", { name: "Engineer" }),
      profile("designer", "Engineering", { name: "Designer" }),
      profile("misc", "", { name: "Misc" }),
    ];
    const sessions = [
      session("t1", "engineer", "running", 1, "Old task"),
      session("t2", "engineer", "needs-you", 2, "Review the migration"),
      session("t3", "marketer", "failed", 3, "Draft the page"),
      session("t4", "misc", "idle", 4, "Tidy notes"),
    ];
    const rooms = officeRooms(profiles, sessions);

    expect(rooms.map((room) => room.section)).toEqual(["Engineering", "Marketing", "General"]);
    expect(rooms[0]!.desks.map((desk) => desk.profile.id)).toEqual(["engineer", "designer"]);
    expect(rooms[0]!.desks[0]).toMatchObject({ status: "needs-you", title: "Review the migration" });
    expect(rooms[0]!.desks[1]).toMatchObject({ status: "idle", title: "Designer" });
    expect(rooms[1]!.desks[0]).toMatchObject({ status: "failed", title: "Draft the page" });
    expect(rooms[2]!.desks[0]).toMatchObject({ status: "idle", title: "Tidy notes" });
  });

  it("handles empty input", () => {
    expect(officeRooms([], [])).toEqual([]);
  });
});

describe("agentStatus", () => {
  it("maps session states to office statuses", () => {
    expect(agentStatus({ state: "running" })).toBe("running");
    expect(agentStatus({ state: "needs-you" })).toBe("needs-you");
    expect(agentStatus({ state: "failed" })).toBe("failed");
    expect(agentStatus({ state: "idle" })).toBe("idle");
    expect(agentStatus(null)).toBe("idle");
    expect(agentStatus(undefined)).toBe("idle");
  });
});

describe("AgentOffice", () => {
  it("renders rooms and desk buttons with status and title", () => {
    const profiles = [profile("engineer", "Engineering", { name: "Engineer" })];
    const sessions = [session("t1", "engineer", "running", 1, "Fix the build")];
    const html = renderToStaticMarkup(createElement(AgentOffice, { profiles, sessions, onOpen: () => undefined }));
    expect(html).toContain("Engineering");
    expect(html).toContain("Engineer");
    expect(html).toContain("running");
    expect(html).toContain("Fix the build");
    expect(html).toContain("<button");
  });
});
