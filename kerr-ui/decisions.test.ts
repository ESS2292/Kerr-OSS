import { describe, expect, it } from "vitest";
import { decisionQueue } from "./decisions";
import type { Session } from "./client";

const s = (threadId: string, state: Session["state"], updatedAt: number, profileId = "p1"): Session =>
  ({ threadId, profileId, title: threadId, state, unread: false, updatedAt, cwd: null, model: null, contextTokens: null, contextWindow: null });

describe("Brain decision strip", () => {
  it("puts waiting approvals first, oldest first, then failures, and names each owner", () => {
    const q = decisionQueue([s("idle", "idle", 1), s("fail", "failed", 2), s("late", "needs-you", 9, "p2"), s("early", "needs-you", 3)], [{ id: "p1", name: "Coder" }, { id: "p2", name: "Chief" }]);
    expect(q.map((d) => [d.threadId, d.owner, d.kind])).toEqual([["early", "Coder", "needs-you"], ["late", "Chief", "needs-you"], ["fail", "Coder", "failed"]]);
    expect(decisionQueue([s("idle", "idle", 1), s("run", "running", 2)], [])).toEqual([]);
  });
});
