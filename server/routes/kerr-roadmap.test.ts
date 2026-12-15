import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decideTryBothVerdict } from "../kerr/try-both.ts";
import { createKerrRoadmapRoutes } from "./kerr-roadmap.ts";
import type { RouteContext } from "./table.ts";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe("kerr roadmap routes (charters, outcomes, regressions)", () => {
  it("persists department charters and flags missing-owner, over-budget, and stale gaps", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-roadmap-"));
    roots.push(dir);
    let now = 1_800_000_000_000;
    const routes = createKerrRoadmapRoutes(dir, () => ["chief", "eng"], () => now);
    const call = async (method: string, path: string, body?: unknown, admin = true) => {
      let status = 0;
      let out: Record<string, unknown> = {};
      await routes({
        req: {}, res: {}, url: new URL(`http://x${path}`), path, method,
        auth: { kind: "loopback", scopes: admin ? ["admin"] : [] },
        json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; },
        readBody: async () => body,
      } as unknown as RouteContext);
      return { status, body: out };
    };

    expect((await call("GET", "/api/kerr/departments/charters", undefined, false)).status).toBe(403);

    const saved = await call("PUT", "/api/kerr/departments/charters", {
      department: "Operations",
      goal: "Process quote requests within 2h",
      ownerBotId: "missing-bot",
      budgetUsd: 25,
      spentUsd: 31.5,
      allowedActions: ["draft-reply", "flag-missing-dims"],
    });
    expect(saved.status).toBe(200);
    const gaps = saved.body.gaps as { kind: string }[];
    expect(gaps.map((g) => g.kind).sort()).toEqual(["missing-owner", "over-budget"]);

    // Advance 4 days -> stale-progress gap appears after reload/restart
    now += 96 * 60 * 60_000;
    const reloaded = await call("GET", "/api/kerr/departments/charters");
    expect(reloaded.status).toBe(200);
    expect((reloaded.body.gaps as { kind: string }[]).some((g) => g.kind === "stale-progress")).toBe(true);

    expect((await call("DELETE", "/api/kerr/departments/charters/Operations")).status).toBe(200);
  });

  it("records agent outcomes and reopens verified regressions + linked goals on relapse", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-roadmap-reg-"));
    roots.push(dir);
    const routes = createKerrRoadmapRoutes(dir, () => ["kerr", "claude"]);
    const call = async (method: string, path: string, body?: unknown) => {
      let status = 0;
      let out: Record<string, unknown> = {};
      await routes({
        req: {}, res: {}, url: new URL(`http://x${path}`), path, method,
        auth: { kind: "loopback", scopes: ["admin"] },
        json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; },
        readBody: async () => body,
      } as unknown as RouteContext);
      return { status, body: out };
    };

    await call("POST", "/api/kerr/agents/outcomes", { botId: "kerr", tier: "routine", ok: true, corrected: false });
    await call("POST", "/api/kerr/agents/outcomes", { botId: "kerr", tier: "routine", ok: false, corrected: true });
    const outcomes = (await call("GET", "/api/kerr/agents/outcomes")).body.outcomes as Record<string, Record<string, { successes: number; failures: number; corrections: number }>>;
    expect(outcomes.kerr?.routine).toMatchObject({ successes: 1, failures: 1, corrections: 1 });

    const created = await call("POST", "/api/kerr/regressions", {
      title: "Reply landed in Main instead of Orchid",
      detail: "Open source must match selected threadId",
      sourceThreadId: "orchid-1",
      goalId: "goal-handoff",
      undoCheckpointHash: "abc1234567",
    });
    expect(created.status).toBe(201);
    const regId = (created.body.regression as { id: string }).id;

    // First verify passes -> status becomes verified
    const pass = await call("PATCH", `/api/kerr/regressions/${regId}`, { passed: true });
    expect(pass.status).toBe(200);
    expect((pass.body.regression as { status: string }).status).toBe("verified");

    // Later check fails -> status becomes reopened and returns reopenedGoalId
    const relapse = await call("PATCH", `/api/kerr/regressions/${regId}`, { passed: false });
    expect(relapse.status).toBe(200);
    expect((relapse.body.regression as { status: string }).status).toBe("reopened");
    expect(relapse.body.reopenedGoalId).toBe("goal-handoff");
  });

  it("runs Try Both in 2 isolated workspaces and recommends neither when both fall short", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-roadmap-try-"));
    roots.push(dir);
    const routes = createKerrRoadmapRoutes(dir, () => ["kerr"]);
    const call = async (method: string, path: string, body?: unknown) => {
      let status = 0;
      let out: Record<string, unknown> = {};
      await routes({
        req: {}, res: {}, url: new URL(`http://x${path}`), path, method,
        auth: { kind: "loopback", scopes: ["admin"] },
        json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; },
        readBody: async () => body,
      } as unknown as RouteContext);
      return { status, body: out };
    };

    const created = await call("POST", "/api/kerr/try-both", {
      title: "Fix race",
      optionA: "Mutex lock",
      optionB: "Queue serialization",
    });
    expect(created.status).toBe(201);
    const run = created.body.run as { id: string; options: { workspaceDir: string }[] };
    expect(run.options[0]!.workspaceDir).not.toBe(run.options[1]!.workspaceDir);

    // Empty workspaces have no verifier -> both skipped -> recommends neither
    const evalRes = await call("POST", `/api/kerr/try-both/${run.id}/evaluate`);
    expect(evalRes.status).toBe(200);
    expect((evalRes.body.run as { verdict: string }).verdict).toBe("neither");

    // Objective comparator: picks option-b when only B passes
    const onePass = decideTryBothVerdict(
      { ok: false, status: "failed", command: "tsc --noEmit", durationMs: 300, errorCount: 2, errors: ["err"] },
      { ok: true, status: "passed", command: "tsc --noEmit", durationMs: 400, errorCount: 0, errors: [] },
    );
    expect(onePass.verdict).toBe("option-b");
  });

  it("packages private business tools while redacting customer PII and excluding data files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-roadmap-pack-"));
    roots.push(dir);
    const routes = createKerrRoadmapRoutes(dir, () => ["kerr"]);
    const call = async (method: string, path: string, body?: unknown) => {
      let status = 0;
      let out: Record<string, unknown> = {};
      await routes({
        req: {}, res: {}, url: new URL(`http://x${path}`), path, method,
        auth: { kind: "loopback", scopes: ["admin"] },
        json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; },
        readBody: async () => body,
      } as unknown as RouteContext);
      return { status, body: out };
    };

    const packed = await call("POST", "/api/kerr/tool-bundles", {
      name: "Quote Review App",
      description: "Contact alice@example.com or 555-234-5678",
      rules: ["Never invent pricing"],
      checks: ["Verify dimensions"],
      files: [
        { path: "app/index.ts", content: "const owner = 'bob@acme.com'; const key = 'sk-1234567890abcdef1234';" },
        { path: "customers/quotes.csv", content: "secret customer data" },
        { path: ".env.local", content: "API_KEY=xyz" },
      ],
    });
    expect(packed.status).toBe(201);
    const bundle = packed.body.bundle as {
      description: string;
      files: { path: string; content: string }[];
      excludedFiles: string[];
      redactedCount: number;
    };
    expect(bundle.description).not.toContain("alice@example.com");
    expect(bundle.description).not.toContain("555-234-5678");
    expect(bundle.excludedFiles).toEqual(["customers/quotes.csv", ".env.local"]);
    expect(bundle.files).toHaveLength(1);
    expect(bundle.files[0]!.content).toContain("[REDACTED_EMAIL]");
    expect(bundle.files[0]!.content).toContain("[REDACTED_SECRET]");
    expect(bundle.redactedCount).toBeGreaterThanOrEqual(4);
  });

  it("ingests recurring ops requests, catches duplicates, flags missing details, and sweeps deadlines", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-roadmap-ops-"));
    roots.push(dir);
    let now = 1_800_000_000_000;
    const routes = createKerrRoadmapRoutes(dir, () => ["kerr"], () => now);
    const call = async (method: string, path: string, body?: unknown) => {
      let status = 0;
      let out: Record<string, unknown> = {};
      await routes({
        req: {}, res: {}, url: new URL(`http://x${path}`), path, method,
        auth: { kind: "loopback", scopes: ["admin"] },
        json: (_r: unknown, s: number, b: Record<string, unknown>) => { status = s; out = b; },
        readBody: async () => body,
      } as unknown as RouteContext);
      return { status, body: out };
    };

    const r1 = await call("POST", "/api/kerr/ops-intake", {
      externalRef: "RFQ-101",
      customer: "Acme Co",
      subject: "Bracket quote",
      requiredFields: ["dimensions", "quantity"],
      extractedFields: { quantity: "500" },
      deadlineAt: now + 3600_000,
    });
    expect(r1.status).toBe(201);
    expect(r1.body.duplicate).toBe(false);
    expect((r1.body.request as { missingFields: string[]; status: string }).missingFields).toEqual(["dimensions"]);
    expect((r1.body.request as { status: string }).status).toBe("needs-approval");

    // Duplicate intake
    const r2 = await call("POST", "/api/kerr/ops-intake", {
      externalRef: "RFQ-101",
      customer: "Acme Co",
      subject: "Bracket quote",
    });
    expect(r2.status).toBe(201);
    expect(r2.body.duplicate).toBe(true);
    expect((r2.body.request as { status: string }).status).toBe("duplicate");

    // Advance past deadline -> sweep marks r1 overdue
    now += 2 * 3600_000;
    const swept = await call("POST", "/api/kerr/ops-intake/sweep");
    expect(swept.status).toBe(200);
    expect(swept.body.updated).toBe(1);
    expect((swept.body.escalations as { kind: string }[]).some((e) => e.kind === "overdue")).toBe(true);
  });
});
