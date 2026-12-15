import { describe, expect, it } from "vitest";
import { commentMessage, diffStats, numberLines, splitRows, type FileChange, type Hunk } from "./diff-view";

const hunk: Hunk = { id: "h1", header: "@@ -10,4 +10,5 @@ fn", lines: [" a", "-b", "-c", "+B", "+C", "+D", " e", "\\ No newline at end of file"] };
const files: FileChange[] = [
  { path: "src/x.ts", status: "modified", binary: false, hunks: [hunk] },
  { path: "new.md", status: "added", binary: false, hunks: [{ id: "h2", header: "@@ -0,0 +1,2 @@", lines: ["+one", "+two"] }] },
];

describe("diff view", () => {
  it("counts added and removed lines for the +N -M indicator", () => {
    expect(diffStats(files)).toEqual({ added: 5, removed: 2, files: 2 });
    expect(diffStats([])).toEqual({ added: 0, removed: 0, files: 0 });
  });

  it("numbers lines from the hunk header and drops the no-newline marker", () => {
    expect(numberLines(hunk).map((l) => [l.kind, l.oldNo, l.newNo])).toEqual([
      ["ctx", 10, 10], ["del", 11, null], ["del", 12, null], ["add", null, 11], ["add", null, 12], ["add", null, 13], ["ctx", 13, 14],
    ]);
  });

  it("pairs removals with additions side by side", () => {
    expect(splitRows(hunk).map((r) => [r.left?.text ?? null, r.right?.text ?? null])).toEqual([
      ["a", "a"], ["b", "B"], ["c", "C"], [null, "D"], ["e", "e"],
    ]);
  });

  it("memoizes numberLines and splitRows per hunk reference via WeakMap", () => {
    const fresh: Hunk = { id: "h-memo", header: "@@ -1,2 +1,2 @@", lines: ["-a", "+b", " c"] };
    expect(numberLines(fresh)).toBe(numberLines(fresh));
    expect(splitRows(fresh)).toBe(splitRows(fresh));
  });

  it("writes line comments as one message grouped by file", () => {
    expect(commentMessage([
      { path: "src/x.ts", line: 11, side: "new", quote: "B", text: "rename this" },
      { path: "new.md", line: 1, side: "new", quote: "one", text: "typo" },
      { path: "src/x.ts", line: 12, side: "old", quote: "c", text: "keep this line" },
    ])).toBe([
      "Review comments on your changes. Address each one, then say what you changed.",
      "", "src/x.ts", "- line 11 `B`: rename this", "- removed line 12 `c`: keep this line",
      "", "new.md", "- line 1 `one`: typo",
    ].join("\n"));
  });
});
