import { describe, expect, it } from "vitest";
import type { Session } from "./client";
import { newJob } from "./crew-engine";
import { portfolioProjects } from "./project-portfolio";

const project = { path: "D:/work/app", name: "App", branch: "main", dirty: false, git: true, worktrees: [{ path: "D:/work/app-fix", branch: "fix" }] };
const session: Session = { threadId: "t1", profileId: "p1", title: "Fix checkout", state: "needs-you", unread: false, updatedAt: 2000,
  cwd: "D:\\work\\app-fix", model: null, contextTokens: null, contextWindow: null };

describe("project portfolio", () => {
  it("links a waiting session in a separate worktree with its real owner, date, and destination", () => {
    expect(portfolioProjects([project], [session], [], {}, [], {}, () => "Mina")[0]).toMatchObject({
      stage: "Waiting", owner: "Mina", waitingSince: 2000, sessionId: "t1",
    });
  });

  it("does not mark an idle session done without recorded evidence", () => {
    expect(portfolioProjects([project], [{ ...session, state: "idle" }], [], {}, [], {}, () => "Mina")[0]?.stage).toBe("Unknown");
    expect(portfolioProjects([project], [{ ...session, state: "idle" }], [], { [session.cwd!]: { number: 7, url: "https://example.test/pull/7", state: "merged", checks: "passing", draft: false } }, [], {}, () => "Mina")[0]?.stage).toBe("Done");
  });

  it("keeps a crew blocker with its recorded lead and avoids borrowing another session's waiting date", () => {
    const job = { ...newJob({ id: "crew", repo: project.path, title: "Review work", request: "Ship the fix", reviewLevel: "split-and-final",
      lead: "lead", crew: [] }), state: "needs-you" as const, blocker: "Needs review" };
    expect(portfolioProjects([project], [session], [job], {}, [], {}, id => id === "lead" ? "Lead" : "Mina")[0]).toMatchObject({
      stage: "Waiting", owner: "Lead", jobId: "crew", evidence: "Needs review", goal: "Ship the fix",
    });
    expect(portfolioProjects([project], [session], [job], {}, [], {}, () => "Lead")[0]).not.toHaveProperty("waitingSince");
  });
});
