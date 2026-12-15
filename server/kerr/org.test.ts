import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyOrgPatch, chainBetween, emptyOrg, managerOf, readOrg, writeOrg, type OrgBot, type OrgState } from "./org.ts";

const bots: OrgBot[] = [
  { id: "coder", section: "Engineering" },
  { id: "qa", section: "Engineering" },
  { id: "eng", section: "Engineering" },
  { id: "cos", section: "", chiefOfStaff: true },
  { id: "mkt", section: "Marketing" },
  { id: "darna", section: "Marketing" },
];
const org: OrgState = { ...emptyOrg(), heads: { Engineering: "eng", Marketing: "mkt" } };

describe("chain of command", () => {
  it("chain across departments", () => {
    expect(chainBetween("coder", "darna", org, bots)).toEqual(["coder", "eng", "cos", "mkt", "darna"]);
  });
  it("chain inside a department", () => {
    expect(chainBetween("coder", "qa", org, bots)).toEqual(["coder", "eng", "qa"]);
  });
  it("chain skips missing heads", () => {
    const noMarketingHead = { ...org, heads: { Engineering: "eng" } };
    expect(chainBetween("coder", "darna", noMarketingHead, bots)).toEqual(["coder", "eng", "cos", "darna"]);
  });
  it("chain from a head to its own member is direct", () => {
    expect(chainBetween("eng", "coder", org, bots)).toEqual(["eng", "coder"]);
  });
  it("manager falls back from explicit line to head to Chief of Staff", () => {
    expect(managerOf("coder", org, bots)).toBe("eng");
    expect(managerOf("eng", org, bots)).toBe("cos");
    expect(managerOf("cos", org, bots)).toBeNull();
    expect(managerOf("qa", { ...org, reportsTo: { qa: "coder" } }, bots)).toBe("coder");
  });
  it("forgets deleted agents", () => {
    const stale = { ...org, heads: { Engineering: "gone", Marketing: "mkt" }, reportsTo: { coder: "gone" } };
    expect(managerOf("coder", stale, bots)).toBe("cos");
    expect(chainBetween("coder", "darna", stale, bots)).toEqual(["coder", "cos", "mkt", "darna"]);
  });
});

describe("applyOrgPatch", () => {
  it("refuses loops", () => {
    const first = applyOrgPatch(org, { reportsTo: { qa: "coder" } }, bots);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(applyOrgPatch(first.state, { reportsTo: { coder: "qa" } }, bots)).toEqual({ ok: false, error: "That would make a reporting loop" });
  });
  it("refuses unknown agents", () => {
    expect(applyOrgPatch(org, { heads: { Engineering: "nobody" } }, bots)).toEqual({ ok: false, error: "Unknown agent: nobody" });
  });
  it("approval level and cap", () => {
    const set = applyOrgPatch(org, { approvals: { eng: { level: "everything", weeklyCapUsd: 50 } } }, bots);
    expect(set.ok && set.state.approvals.eng).toEqual({ level: "everything", weeklyCapUsd: 50 });
    expect(applyOrgPatch(org, { approvals: { eng: { level: "all" as never, weeklyCapUsd: null } } }, bots)).toEqual({ ok: false, error: "Unknown approval level" });
    expect(applyOrgPatch(org, { approvals: { eng: { level: "most", weeklyCapUsd: -1 } } }, bots)).toEqual({ ok: false, error: "Cap must be zero or more" });
  });
  it("null deletes", () => {
    const out = applyOrgPatch(org, { heads: { Marketing: null } }, bots);
    expect(out.ok && out.state.heads).toEqual({ Engineering: "eng" });
  });
  it("role cards keep only known hand-off targets", () => {
    const out = applyOrgPatch(org, { roles: { coder: { does: "Writes code", accepts: "Specs", handsOffTo: ["qa", "ghost"] } } }, bots);
    expect(out.ok && out.state.roles.coder).toEqual({ does: "Writes code", accepts: "Specs", handsOffTo: ["qa"] });
  });
});

describe("storage", () => {
  it("round-trips and starts empty", () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-org-"));
    try {
      expect(readOrg(dir)).toEqual(emptyOrg());
      writeOrg(dir, org);
      const first = readOrg(dir);
      expect(first).toEqual(org);
      first.heads.Engineering = "mutated";
      expect(readOrg(dir).heads.Engineering).toBe("eng");
      writeFileSync(join(dir, "kerr", "org.json"), JSON.stringify({ ...org, chief: "cos" }));
      expect(readOrg(dir).chief).toBe("cos");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
