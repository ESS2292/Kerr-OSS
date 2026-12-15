import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { snapshot } from "../checkpoints.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { changesSince, listCheckpoints, parseUnifiedDiff, rejectHunk, restoreCheckpoint, turnLabel } from "./change-review.ts";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await removeTempDir(dir);
});

let seq = 0;
function project() {
  const cwd = mkdtempSync(join(tmpdir(), "kerr-review-"));
  dirs.push(cwd);
  seq += 1;
  return { bot: `kerr-review-bot-${seq}`, cwd, thread: `thread${seq}-0000-0000` };
}

const lines = (n: number, tag = "") => Array.from({ length: n }, (_, i) => `line ${i + 1}${tag}`).join("\n") + "\n";

describe("Kerr change review", () => {
  it("lists a turn's edits as per-file hunks against the checkpoint taken before it", async () => {
    const { bot, cwd, thread } = project();
    writeFileSync(join(cwd, "app.ts"), lines(40));
    const before = await snapshot(bot, cwd, turnLabel(thread));
    expect(before).toMatch(/^[0-9a-f]{40}$/);
    const edited = lines(40).replace("line 3\n", "line 3 changed\n").replace("line 35\n", "line 35 changed\n");
    writeFileSync(join(cwd, "app.ts"), edited);
    writeFileSync(join(cwd, "new.ts"), "export const fresh = true;\n");

    const checkpoints = await listCheckpoints(bot, cwd, thread);
    expect(checkpoints?.[0]?.hash).toBe(before);
    const files = await changesSince(bot, cwd, before!);
    const app = files!.find((file) => file.path === "app.ts")!;
    expect(app.status).toBe("modified");
    expect(app.hunks).toHaveLength(2);
    expect(files!.find((file) => file.path === "new.ts")?.status).toBe("added");
  });

  it("rejects one hunk and leaves the other edit in place", async () => {
    const { bot, cwd, thread } = project();
    writeFileSync(join(cwd, "app.ts"), lines(40));
    const before = (await snapshot(bot, cwd, turnLabel(thread)))!;
    writeFileSync(join(cwd, "app.ts"), lines(40).replace("line 3\n", "line 3 changed\n").replace("line 35\n", "line 35 changed\n"));
    const [first] = (await changesSince(bot, cwd, before))!.find((file) => file.path === "app.ts")!.hunks;

    expect(await rejectHunk(bot, cwd, before, first!.id)).toEqual({ ok: true });
    const now = readFileSync(join(cwd, "app.ts"), "utf8");
    expect(now).toContain("line 3\n");
    expect(now).toContain("line 35 changed\n");
    expect((await changesSince(bot, cwd, before))!.find((file) => file.path === "app.ts")!.hunks).toHaveLength(1);
  });

  it("rejecting the hunk of a new file removes the file", async () => {
    const { bot, cwd, thread } = project();
    writeFileSync(join(cwd, "keep.ts"), "x\n");
    const before = (await snapshot(bot, cwd, turnLabel(thread)))!;
    writeFileSync(join(cwd, "fresh.ts"), "export const fresh = 1;\n");
    const [hunk] = (await changesSince(bot, cwd, before))!.find((file) => file.path === "fresh.ts")!.hunks;
    expect(await rejectHunk(bot, cwd, before, hunk!.id)).toEqual({ ok: true });
    expect(existsSync(join(cwd, "fresh.ts"))).toBe(false);
    expect(await changesSince(bot, cwd, before)).toEqual([]);
  });

  it("refuses a reject that no longer applies, and writes nothing", async () => {
    const { bot, cwd, thread } = project();
    writeFileSync(join(cwd, "app.ts"), lines(10));
    const before = (await snapshot(bot, cwd, turnLabel(thread)))!;
    writeFileSync(join(cwd, "app.ts"), lines(10).replace("line 5\n", "line 5 agent\n"));
    const [hunk] = (await changesSince(bot, cwd, before))!.find((file) => file.path === "app.ts")!.hunks;
    // Someone edits the same lines again after the review list was read.
    writeFileSync(join(cwd, "app.ts"), lines(10).replace("line 5\n", "line 5 person\n"));
    expect(await rejectHunk(bot, cwd, before, hunk!.id)).toEqual({ ok: false, reason: "not-found" });
  });

  it("restores a checkpoint, removes files added since, and keeps a recovery checkpoint", async () => {
    const { bot, cwd, thread } = project();
    writeFileSync(join(cwd, "app.ts"), lines(5));
    const before = (await snapshot(bot, cwd, turnLabel(thread)))!;
    writeFileSync(join(cwd, "app.ts"), lines(5, " edited"));
    writeFileSync(join(cwd, "added.ts"), "x\n");

    const result = await restoreCheckpoint(bot, cwd, before);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.removed).toEqual(["added.ts"]);
    expect(result.recovery).toMatch(/^[0-9a-f]{40}$/);
    expect(readFileSync(join(cwd, "app.ts"), "utf8")).toBe(lines(5));
    expect(existsSync(join(cwd, "added.ts"))).toBe(false);
  });

  it("reaches no folder that was never checkpointed", async () => {
    const { bot, cwd } = project();
    writeFileSync(join(cwd, "secret.txt"), "x\n");
    expect(await listCheckpoints(bot, cwd, "anything")).toBeNull();
    expect(await rejectHunk(bot, cwd, "a".repeat(40), "abc")).toEqual({ ok: false, reason: "unavailable" });
  });

  it("parses added, deleted and binary files", () => {
    const files = parseUnifiedDiff([
      "diff --git a/new.ts b/new.ts", "new file mode 100644", "index 0000000..1111111", "--- /dev/null", "+++ b/new.ts", "@@ -0,0 +1 @@", "+hi",
      "diff --git a/old.ts b/old.ts", "deleted file mode 100644", "--- a/old.ts", "+++ /dev/null", "@@ -1 +0,0 @@", "-bye",
      "diff --git a/logo.png b/logo.png", "Binary files a/logo.png and b/logo.png differ",
    ].join("\n"));
    expect(files.map((file) => [file.path, file.status, file.binary, file.hunks.length])).toEqual([
      ["new.ts", "added", false, 1], ["old.ts", "deleted", false, 1], ["logo.png", "modified", true, 0],
    ]);
  });
});
