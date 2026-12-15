import { describe, expect, it } from "vitest";
import type { Profile, Session } from "./client";
import { beat, traces } from "./pulse";

const session = (threadId: string, state: Session["state"], model?: string): Session =>
  ({ threadId, profileId: "p1", title: threadId, state, unread: false, updatedAt: 0, cwd: null, model: model ? { instanceId: "x", model } : null, contextTokens: null, contextWindow: null }) as unknown as Session;
const profiles = [{ id: "p1", model: "gpt-5.2" }] as unknown as Profile[];

describe("pulse line", () => {
  it("peaks at the QRS spike and rests flat between beats", () => {
    expect(beat(0.3)).toBeGreaterThan(0.9);
    expect(Math.abs(beat(0.8))).toBeLessThan(0.01);
    expect(Math.abs(beat(0.05))).toBeLessThan(0.01);
  });

  it("traces working sessions in their model colour and blocked ones in red", () => {
    const list = traces([session("a", "running", "claude-opus-5-5"), session("b", "needs-you"), session("c", "idle"), session("d", "running")], profiles);
    expect(list.map((t) => t.id)).toEqual(["a", "b", "d"]);
    expect(list[0]!.color).toBe("hsl(22 78% 64%)");
    expect(list[1]!.alert).toBe(true);
    expect(list[2]!.color).toBe("hsl(158 62% 64%)");
    expect(traces([session("a", "running")], profiles)[0]!.phase).toBe(list[0]!.phase);
  });
});
