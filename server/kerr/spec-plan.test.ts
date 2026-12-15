import { describe, expect, it } from "vitest";
import { compileSpecPlan, parseSpecPlan, specPartsToCrewParts, specPlanMarkdown, type SpecPlan } from "./spec-plan.ts";

const APPROVED = "2026-12-08T00:00:00.000Z";

const valid = `# Notification preferences

## Requirements

Users can choose email and push notifications.
The default stays unchanged.

## Design

Store a preferences object on the existing profile.

## Tasks

- id: schema
  title: Add preference schema
  verify: pnpm test -- schema
- id: api
  title: Add API validation
  depends: schema
- id: ui
  title: Build settings controls
  depends: schema, api
  verify: pnpm test -- settings
`;

describe("spec plan", () => {
  it("parses requirements, design, and ordered tasks", () => {
    const plan = parseSpecPlan(valid);
    expect(plan.title).toBe("Notification preferences");
    expect(plan.requirements).toContain("Users can choose email and push notifications.");
    expect(plan.tasks).toEqual([
      { id: "schema", title: "Add preference schema", verify: "pnpm test -- schema" },
      { id: "api", title: "Add API validation", dependsOn: ["schema"] },
      { id: "ui", title: "Build settings controls", dependsOn: ["schema", "api"], verify: "pnpm test -- settings" },
    ]);
  });

  it("refuses malformed dependencies, duplicate ids, and missing sections", () => {
    expect(() => parseSpecPlan("# x\n## Requirements\nr\n## Design\nd\n")).toThrow(/tasks/i);
    expect(() => parseSpecPlan(valid.replace("id: api", "id: schema"))).toThrow(/duplicate/i);
    expect(() => parseSpecPlan(valid.replace("depends: schema, api", "depends: missing"))).toThrow(/unknown/i);
    expect(() => parseSpecPlan(valid.replace("depends: schema, api", "depends: ui"))).toThrow(/cycle/i);
  });

  it("compiles to the crew input with stable ids and verification", () => {
    const input = compileSpecPlan(parseSpecPlan(valid), {
      writer: "writer",
      reviewer: "reviewer",
      repo: "C:/repo",
      approvedAt: APPROVED,
    });
    expect(input.title).toBe("Notification preferences");
    expect(input.parts).toEqual([
      { id: "schema", title: "Add preference schema", detail: "Verification: pnpm test -- schema", verifyCommand: "pnpm test -- schema", writer: "writer", reviewer: "reviewer", dependsOn: [] },
      { id: "api", title: "Add API validation", detail: "", writer: "writer", reviewer: "reviewer", dependsOn: ["schema"] },
      { id: "ui", title: "Build settings controls", detail: "Verification: pnpm test -- settings", verifyCommand: "pnpm test -- settings", writer: "writer", reviewer: "reviewer", dependsOn: ["schema", "api"] },
    ]);
    expect(input.spec).toMatchObject({ title: "Notification preferences", approvedAt: APPROVED });
  });

  it("keeps each task verification command on its executable part", () => {
    const parts = specPartsToCrewParts(compileSpecPlan(parseSpecPlan(valid), {
      writer: "writer",
      reviewer: "reviewer",
      repo: "C:/repo",
      approvedAt: APPROVED,
    }).parts);
    expect(parts.map((part) => part.verifyCommand)).toEqual(["pnpm test -- schema", undefined, "pnpm test -- settings"]);
  });

  it("round-trips the review markdown", () => {
    const plan: SpecPlan = parseSpecPlan(valid);
    const markdown = specPlanMarkdown(plan);
    expect(markdown).toContain("## Requirements");
    expect(markdown).toContain("- id: schema");
    expect(parseSpecPlan(markdown).tasks).toEqual(plan.tasks);
  });
});