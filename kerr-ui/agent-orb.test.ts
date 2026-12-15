import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { BotAvatar, setMascotStandIn } from "@/components/Avatar";
import { AgentOrb, moodFromFace, orbColor, orbStandIn } from "./AgentOrb";

afterEach(() => setMascotStandIn(null));

describe("Kerr Orb", () => {
  it("shows the agent's state, colour, size and name", () => {
    const html = renderToStaticMarkup(createElement(AgentOrb, { look: { name: "Ada", color: "blue" }, size: 40, mood: "running" }));
    expect(html).toContain("kerr-orb running");
    expect(html).toContain("--orb:#377FE6");
    expect(html).toContain("width:40px");
    expect(html).toContain('aria-label="Ada"');
    expect(renderToStaticMarkup(createElement(AgentOrb, { look: { color: "red" } }))).toContain("kerr-orb idle");
    expect(renderToStaticMarkup(createElement(AgentOrb, { look: { color: "green" }, mood: "needs-you" }))).toContain("kerr-orb needs-you");
  });

  it("maps colours, with chrome as silver", () => {
    expect(orbColor("teal")).toBe("#01A492");
    expect(orbColor("chrome")).toBe("#B3BAC4");
    expect(orbColor("nonsense")).toBe("#377FE6");
  });

  it("reads a mascot face as a mood", () => {
    expect(moodFromFace("working")).toBe("writing");
    expect(moodFromFace("thinking")).toBe("thinking");
    expect(moodFromFace("curious")).toBe("needs-you");
    expect(moodFromFace("happy")).toBe("idle");
    expect(moodFromFace(undefined)).toBe("idle");
  });

  it("stands in for MausBot's mascot, but not for an uploaded picture", () => {
    setMascotStandIn(orbStandIn);
    expect(renderToStaticMarkup(createElement(BotAvatar, { bot: { name: "Ada", color: "blue" }, size: 30, state: "working" }))).toContain("kerr-orb writing");
    const pic = renderToStaticMarkup(createElement(BotAvatar, { bot: { name: "Ada", color: "blue", avatarUrl: "/api/attachments/abc-1.png", avatarCrop: "circle" }, size: 30 }));
    expect(pic).not.toContain("kerr-orb");
    expect(pic).toContain("<img");
  });
});

describe("orb colours", () => {
  it("match MausBot's agent colours", async () => {
    const { ORB_COLORS } = await import("./AgentOrb");
    const { MAUS_COLORS } = await import("@/lib/mascot");
    expect(ORB_COLORS).toEqual(MAUS_COLORS);
  });
});
