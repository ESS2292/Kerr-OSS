import { describe, expect, it } from "vitest";
import { buildOrgTree, emptyOrg, isManager, type OrgAgent } from "./org-view";

const agents: OrgAgent[] = [
  { id: "coder", name: "Coder", section: "Engineering", threads: 2 },
  { id: "qa", name: "QA", section: "Engineering", threads: 0 },
  { id: "eng", name: "Eng Lead", section: "Engineering", threads: 1 },
  { id: "cos", name: "Chief", chiefOfStaff: true, threads: 3 },
  { id: "mkt", name: "Marketing Lead", section: "Marketing", threads: 0 },
  { id: "darna", name: "Darna", section: "Marketing", threads: 4 },
  { id: "misc", name: "Misc", threads: 0 },
];
const org = { ...emptyOrg(), heads: { Engineering: "eng", Marketing: "mkt" }, approvals: { eng: { level: "most" as const, weeklyCapUsd: 20 } } };

const shape = (n: ReturnType<typeof buildOrgTree>): unknown => (n.children.length ? { [n.id]: n.children.map(shape) } : n.id);

describe("buildOrgTree", () => {
  it("puts the Chief on top, departments under, heads over members, General last", () => {
    expect(shape(buildOrgTree(agents, org))).toEqual({
      cos: [
        { "dept:Engineering": [{ eng: ["coder", "qa"] }] },
        { "dept:Marketing": [{ mkt: ["darna"] }] },
        { "dept:General": ["misc"] },
      ],
    });
  });
  it("carries approval levels for managers", () => {
    const tree = buildOrgTree(agents, org);
    expect(tree.children[0]!.children[0]).toMatchObject({ kind: "head", level: "most" });
  });
  it("roots at You without a Chief of Staff", () => {
    const tree = buildOrgTree(agents.filter((a) => a.id !== "cos"), org);
    expect(tree).toMatchObject({ id: "you", kind: "chief" });
  });
  it("knows managers", () => {
    expect(isManager("eng", agents, org)).toBe(true);
    expect(isManager("cos", agents, org)).toBe(true);
    expect(isManager("coder", agents, org)).toBe(false);
  });
});
