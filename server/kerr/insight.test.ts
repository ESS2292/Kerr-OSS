import { describe, expect, it } from "vitest";
import { folderOf, modelOfCommit, parseChurn, parseLog, parseShortstat, parseWorktrees } from "./insight.ts";

const S = "\u001f";

describe("insight readings", () => {
  it("reads commits with parents and branch refs", () => {
    const text = `a1${S}b2 c3${S}Merge fix${S}1700000000${S}Emilio${S}HEAD -> main, origin/main, tag: v1\u001e\nb2${S}${S}First${S}1690000000${S}Emilio${S}\u001e`;
    const commits = parseLog(text);
    expect(commits).toHaveLength(2);
    expect(commits[0]).toMatchObject({ sha: "a1", parents: ["b2", "c3"], refs: ["main", "origin/main"], at: 1_700_000_000_000 });
    expect(commits[1]!.parents).toEqual([]);
  });

  it("maps branches to their worktrees", () => {
    const map = parseWorktrees("worktree C:/r\nHEAD abc\nbranch refs/heads/main\n\nworktree C:/r/.kerr-worktrees/x\nbranch refs/heads/fix/x\n");
    expect(map.get("fix/x")).toBe("C:/r/.kerr-worktrees/x");
    expect(map.get("main")).toBe("C:/r");
  });

  it("groups files two folders deep", () => {
    expect(folderOf("README.md")).toBe(".");
    expect(folderOf("src/a.ts")).toBe("src");
    expect(folderOf("src/components/x/y.tsx")).toBe("src/components");
  });

  it("credits commits to the model in a Co-Authored-By trailer", () => {
    expect(modelOfCommit("Emilio", "Fix\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>")).toBe("Claude Opus 5.5");
    expect(modelOfCommit("Emilio", "")).toBe("Emilio");
  });

  it("adds up churn per folder", () => {
    const text = `\u001eEmilio${S}body\u001d\n3\t1\tsrc/a.ts\n-\t-\timg.png\n2\t0\tREADME.md\n`;
    expect(parseChurn(text)).toEqual([
      { folder: "src", lines: 4, who: "Emilio" },
      { folder: ".", lines: 0, who: "Emilio" },
      { folder: ".", lines: 2, who: "Emilio" },
    ]);
  });

  it("sums the day's shortstat", () => {
    const text = "commit a\n\n 3 files changed, 10 insertions(+), 2 deletions(-)\ncommit b\n\n 1 file changed, 1 insertion(+)\n";
    expect(parseShortstat(text)).toEqual({ commits: 2, added: 11, removed: 2, files: 4 });
  });
});
