import { describe, expect, it } from "vitest";
import { approver, classify, managersOf } from "./approvals";
import { emptyOrg, type OrgAgent } from "./org-view";

describe("classify", () => {
  it.each([
    ["Read", "src/app.ts", "routine"],
    ["Edit", "src/app.ts", "routine"],
    ["Bash", "pnpm test", "routine"],
    ["Bash", "git status && git diff", "routine"],
    ["Bash", "git add -A && git commit -m x", "routine"],
    ["Bash", "pnpm add zod", "most"],
    ["Bash", "git checkout -b feature", "most"],
    ["Bash", "git push origin kerr/x", "most"],
    ["Bash", "curl https://example.com -o x", "most"],
    ["Bash", "git push origin main", "everything"],
    ["Bash", "pnpm test && rm -rf dist", "everything"],
    ["Bash", "npm publish", "everything"],
    ["Bash", "git reset --hard HEAD~3", "everything"],
    ["Bash", "some-unknown-tool --flag", "everything"],
    ["mcp__stripe__create_charge", "amount 20", "never"],
    ["Bash", "open https://store.example.com/checkout", "never"],
    ["mcp__gmail__send", "to: boss", "everything"],
  ])("%s %s → %s", (tool, summary, want) => {
    expect(classify(tool, summary)).toBe(want);
  });
});

const agents: OrgAgent[] = [
  { id: "coder", name: "Coder", section: "Engineering", threads: 0 },
  { id: "eng", name: "Eng Lead", section: "Engineering", threads: 0 },
  { id: "cos", name: "Chief", chiefOfStaff: true, threads: 0 },
  { id: "darna", name: "Darna", section: "Marketing", threads: 0 },
];

describe("who approves", () => {
  const org = { ...emptyOrg(), heads: { Engineering: "eng" } };
  it("walks up from the agent: head, then Chief of Staff", () => {
    expect(managersOf("coder", org, agents)).toEqual(["eng", "cos"]);
    expect(managersOf("darna", org, agents)).toEqual(["cos"]);
    expect(managersOf("cos", org, agents)).toEqual([]);
  });
  it("the nearest manager whose level covers it decides; spending never", () => {
    const withLevels = { ...org, approvals: { eng: { level: "routine" as const, weeklyCapUsd: null }, cos: { level: "most" as const, weeklyCapUsd: null } } };
    expect(approver("coder", "routine", withLevels, agents)).toEqual({ by: "eng", level: "routine" });
    expect(approver("coder", "most", withLevels, agents)).toEqual({ by: "cos", level: "most" });
    expect(approver("coder", "everything", withLevels, agents)).toBeNull();
    expect(approver("coder", "never", { ...withLevels, approvals: { cos: { level: "everything", weeklyCapUsd: null } } }, agents)).toBeNull();
  });
  it("off everywhere means everything comes to the person", () => {
    expect(approver("coder", "routine", org, agents)).toBeNull();
  });
});
