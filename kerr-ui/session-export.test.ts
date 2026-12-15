import { describe, expect, it } from "vitest";
import { exportMarkdown, exportName } from "./session-export";
import type { Row, Session } from "./client";

const session: Session = { threadId: "t1", profileId: "p", title: "Fix the login bug", state: "idle", unread: false, updatedAt: 0, cwd: "/repo", model: { instanceId: "claude", model: "sonnet" }, contextTokens: 1200, contextWindow: 200000 };
const rows: Row[] = [
  { kind: "user", id: "1", at: Date.UTC(2026, 10, 30, 10, 0), text: "Why does login fail?" },
  { kind: "tool", id: "2", at: Date.UTC(2026, 10, 30, 10, 1), tool: { id: "2", title: "Read", summary: "src/login.ts", input: "{}", done: true, ok: true } },
  { kind: "tool", id: "3", at: Date.UTC(2026, 10, 30, 10, 1), tool: { id: "3", title: "Bash", summary: "npm test", input: "{}", done: true, ok: false } },
  { kind: "agent", id: "4", at: Date.UTC(2026, 10, 30, 10, 2), text: "The token check is inverted.\n\nFixed it." },
  { kind: "turn", id: "5", at: Date.UTC(2026, 10, 30, 10, 2), ok: true },
];

describe("session export", () => {
  it("writes the conversation as Markdown with tools as one-liners", () => {
    const md = exportMarkdown(session, rows, "Coder");
    expect(md).toContain("# Fix the login bug");
    expect(md).toContain("Folder: `/repo`");
    expect(md).toContain("Model: claude / sonnet");
    expect(md).toContain("## You\n\nWhy does login fail?");
    expect(md).toContain("- Read: src/login.ts");
    expect(md).toContain("- Bash: npm test (failed)");
    expect(md).toContain("## Coder\n\nThe token check is inverted.\n\nFixed it.");
    expect(md).not.toContain("turn");
  });
  it("names the file after the title", () => {
    expect(exportName(session)).toBe("fix-the-login-bug.md");
    expect(exportName({ ...session, title: "  ?? " })).toBe("session.md");
  });
});
