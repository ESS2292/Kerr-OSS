import { describe, expect, it } from "vitest";
import { MAX_LINES, stepView } from "./replay-steps";

describe("replay steps", () => {
  it("shows an edit as removed then added lines", () => {
    const v = stepView(JSON.stringify({ file_path: "src/a.ts", old_string: "a\nb", new_string: "c" }));
    expect(v).toEqual({ kind: "diff", path: "src/a.ts", more: 0, lines: [{ kind: "del", text: "a" }, { kind: "del", text: "b" }, { kind: "add", text: "c" }] });
  });

  it("reads OpenCode's camelCase edit and multi-edits", () => {
    expect(stepView(JSON.stringify({ filePath: "x", oldString: "1", newString: "2" }))).toMatchObject({ path: "x", lines: [{ kind: "del" }, { kind: "add" }] });
    expect(stepView(JSON.stringify({ file_path: "y", edits: [{ old_string: "a", new_string: "b" }, { old_string: "c", new_string: "d" }] }))).toMatchObject({ lines: [{ text: "a" }, { text: "b" }, { text: "c" }, { text: "d" }] });
  });

  it("shows a new file as added lines, capped", () => {
    const v = stepView(JSON.stringify({ file_path: "big.txt", content: Array.from({ length: 80 }, (_, i) => `l${i}`).join("\n") }));
    expect(v.kind === "diff" && v.lines.length).toBe(MAX_LINES);
    expect(v.kind === "diff" && v.more).toBe(20);
  });

  it("reads a patch, JSON-wrapped or plain", () => {
    const patch = "*** Begin Patch\n*** Update File: app.ts\n@@\n keep\n-old\n+new\n*** End Patch";
    expect(stepView(JSON.stringify({ input: patch }))).toEqual({ kind: "diff", path: "app.ts", more: 0, lines: [{ kind: "ctx", text: "keep" }, { kind: "del", text: "old" }, { kind: "add", text: "new" }] });
    expect(stepView(patch)).toMatchObject({ path: "app.ts" });
  });

  it("shows a command, and anything else as text", () => {
    expect(stepView(JSON.stringify({ command: "pnpm test" }))).toEqual({ kind: "command", text: "pnpm test" });
    expect(stepView("plain words")).toEqual({ kind: "text", text: "plain words" });
  });
});
