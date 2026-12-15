import { describe, expect, it } from "vitest";
import { judgeDecision, jobRevision, parseDecision, reviewPacketMarkdown } from "./review-packet";
import type { Job } from "./crew-engine";

const job = (commit: string): Job => ({
  id: "j1", repo: "/r", title: "Fix settings focus", request: "Fix it", reviewLevel: "split-and-final", lead: "a", crew: [{ id: "a", name: "A", model: "m", engine: "e" }],
  state: "final-review", parts: [{ id: "p1", title: "Focus", detail: "", writer: "a", reviewer: "a", state: "approved", rounds: 0, commit }], log: [], createdAt: 0, maxRounds: 3,
});

describe("external review packet", () => {
  it("locks the packet to a revision and reads the reviewer's one-line decision", () => {
    const j = job("abc123");
    const md = reviewPacketMarkdown(j, new Date(0));
    const rev = jobRevision(j);
    expect(md).toContain(`revision ${rev}`);
    expect(md).not.toMatch(/\/r\b.*workspace path/);
    const d = parseDecision(`DECISION: approve · REVISION: ${rev} · NOTE: looks good`)!;
    expect(d).toEqual({ verdict: "approve", revision: rev, note: "looks good" });
    expect(judgeDecision(j, d).applies).toBe(true);
  });
  it("never lets a decision on an old revision approve a new one", () => {
    const old = job("abc123");
    const d = parseDecision(`DECISION: approve · REVISION: ${jobRevision(old)}`)!;
    const now = job("def456");
    expect(judgeDecision(now, d)).toMatchObject({ applies: false });
    expect(parseDecision("sure, ship it")).toBeNull();
  });
});
