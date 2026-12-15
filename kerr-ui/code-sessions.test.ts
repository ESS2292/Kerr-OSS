import { describe, expect, it } from "vitest";
import { isCodeSession, seedList, type CodeThreadState } from "./code-sessions";

const st = (threads: string[], root: string | null = "C:\\Users\\e\\.kerr\\kerr\\worktrees"): CodeThreadState => ({ threads: new Set(threads), root, seeded: true });
const s = (threadId: string, cwd: string | null) => ({ threadId, cwd });

describe("which sessions the Code tab lists", () => {
  it("lists sessions started in Code or promoted to it, and any session in a Kerr worktree", () => {
    expect(isCodeSession(s("t1", "C:\\repo"), st(["t1"]))).toBe(true);
    expect(isCodeSession(s("t2", "c:/users/e/.kerr/kerr/worktrees/repo/fix-1"), st([]))).toBe(true);
  });
  it("leaves agent chats in Agents, even when they run in a folder", () => {
    expect(isCodeSession(s("chat", "C:\\Users\\e\\.kerr\\workspaces\\ada"), st(["t1"]))).toBe(false);
    expect(isCodeSession(s("chat", null), st([]))).toBe(false);
    expect(isCodeSession(s("chat", "C:\\Users\\e\\.kerr\\kerr\\worktrees-old\\x"), st([]))).toBe(false);
  });
  it("sends every session with a folder for the one-time seed", () => {
    expect(seedList([s("a", "C:\\repo"), s("b", null)])).toEqual([{ threadId: "a", cwd: "C:\\repo" }]);
  });
});
