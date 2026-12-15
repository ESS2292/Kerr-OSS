// Render smoke tests for the round-two pieces that only appear with live activity (a crew job, a risky approval, a day
// of samples, a hop between agents): each draws what it should from plain data.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Profile, Session } from "./client";
import type { Job } from "./crew-engine";
import { CrewMap } from "./CrewMap";
import { DayScrubber } from "./DayScrubber";
import { HandoffFlow } from "./HandoffFlow";
import { HoldButton } from "./HoldButton";
import { BrainOrb } from "./BrainOrb";

const job = {
  id: "j", repo: "kerr", title: "Ship it", request: "", reviewLevel: "split-and-final", lead: "a", crew: [{ id: "a", name: "Ada", model: "claude-opus-5-5", engine: "x" }],
  state: "working", parts: [
    { id: "p1", title: "Server", detail: "", writer: "a", reviewer: "a", state: "reviewing", rounds: 1 },
    { id: "p2", title: "UI", detail: "", writer: "a", reviewer: "a", state: "failed", rounds: 2 },
  ], log: [], createdAt: 0, maxRounds: 3,
} as unknown as Job;

describe("round two renders", () => {
  it("draws a crew job as lines with trains", () => {
    const html = renderToStaticMarkup(createElement(CrewMap, { job }));
    expect(html).toContain("Final review");
    expect((html.match(/class="train/g) ?? []).length).toBe(2);
    expect(html).toContain("train failed");
    expect(html).toContain("hsl(22 78% 62%)");
  });

  it("draws a hold button with its fill", () => {
    const html = renderToStaticMarkup(createElement(HoldButton, { onConfirm: () => undefined, className: "risky" }, "Hold to allow"));
    expect(html).toContain("hold-fill");
    expect(html).toContain("Hold to allow (press and hold)");
  });

  it("draws the day strip, live and replaying", () => {
    const live = renderToStaticMarkup(createElement(DayScrubber, { samples: [{ t: Date.now() - 1000, run: { a: 1 }, need: [] }], at: null, onAt: () => undefined }));
    expect((live.match(/<i /g) ?? []).length).toBe(96);
    expect(live).toContain("drag back to replay");
    expect(renderToStaticMarkup(createElement(DayScrubber, { samples: [], at: Date.now() - 3_600_000, onAt: () => undefined }))).toContain("Replaying");
  });

  it("puts agents on the handoff ring and the Brain orb's nodes in their moods", () => {
    const profiles = [{ id: "a", name: "Ada", look: { color: "blue" }, model: "gpt-5" }, { id: "b", name: "Bo", look: { color: "red" }, model: "claude" }] as unknown as Profile[];
    const sessions = [{ threadId: "t", profileId: "a", state: "running" }, { threadId: "u", profileId: "b", state: "needs-you" }] as unknown as Session[];
    const flow = renderToStaticMarkup(createElement(HandoffFlow, { profiles, sessions, onPick: () => undefined }));
    expect(flow).toContain("hop-node live");
    expect(flow).toContain("hop-node alert");
    const orb = renderToStaticMarkup(createElement(BrainOrb, { nodes: [{ profile: profiles[0]!, running: 1, needsYou: false }, { profile: profiles[1]!, running: 0, needsYou: true }], sessions, streaming: "t", onBrain: () => undefined, onPick: () => undefined }));
    expect(orb).toContain("orb-node live writing");
    expect(orb).toContain("orb-node alert");
  });
});
