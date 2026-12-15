import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addProject } from "./projects.ts";
import { markCodeThreads, readCodeThreads, seedCodeThreads } from "./code-threads.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const scratch = () => { const r = mkdtempSync(join(tmpdir(), "kerr-code-threads-")); roots.push(r); return r; };

describe("Code sessions (Emilio, 2026-12-01: agent chats stay in Agents unless promoted)", () => {
  it("starts empty and remembers the sessions made in Code or promoted to it", () => {
    const dir = scratch();
    expect(readCodeThreads(dir)).toEqual({ threads: [], seeded: false });
    markCodeThreads(dir, ["t1", "t2"]);
    markCodeThreads(dir, ["t2", "t3"]);
    expect(readCodeThreads(dir).threads).toEqual(["t1", "t2", "t3"]);
  });

  it("seeds once from earlier sessions that ran in a saved project or a Kerr worktree, never an agent's own folder", () => {
    const dir = scratch();
    const repo = join(dir, "repo"); mkdirSync(repo);
    addProject(dir, repo);
    const worktree = join(dir, "kerr", "worktrees", "repo", "fix-1"); mkdirSync(worktree, { recursive: true });
    const seeded = seedCodeThreads(dir, [
      { threadId: "code-here", cwd: repo }, { threadId: "code-copy", cwd: worktree },
      { threadId: "agent-chat", cwd: join(dir, "workspaces", "ada") }, { threadId: "no-folder", cwd: null },
    ]);
    expect(seeded).toEqual({ threads: ["code-here", "code-copy"], seeded: true });
    expect(seedCodeThreads(dir, [{ threadId: "later", cwd: repo }]).threads).toEqual(["code-here", "code-copy"]);
  });

  it("isolates cached code threads from mutation and picks up external edits", () => {
    const dir = scratch();
    markCodeThreads(dir, ["a"]);
    const first = readCodeThreads(dir);
    first.threads.push("mutated");
    expect(readCodeThreads(dir).threads).toEqual(["a"]);
    writeFileSync(join(dir, "kerr", "code-threads.json"), JSON.stringify({ threads: ["a", "external-thread"], seeded: true }));
    expect(readCodeThreads(dir)).toEqual({ threads: ["a", "external-thread"], seeded: true });
  });
});
