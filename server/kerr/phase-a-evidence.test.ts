import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RequestAuth } from "../request-auth.ts";
import {
  calibrateMetric,
  canAdoptImprovement,
  classifyImprovement,
  summarizeImprovementCost,
  summarizeImprovementCostFromLedger,
} from "./improvement-metric.ts";
import {
  measureWorktreeCandidate,
  parseMetricValue,
  parseStructuredMeasurement,
} from "./improvement-run.ts";
import {
  advanceCampaign,
  campaignMarkdown,
  createCampaign,
  editCampaignFinding,
  indexClaimsBySourceVersion,
  matchesSourceScope,
  refreshDependentFindings,
  resolveOwnerFindingSuggestion,
  setCampaignBoundary,
  withdrawCampaignSource,
} from "./research-campaign.ts";
import { extractResearchClaims, runCampaignResearchCycle } from "./research-campaign-run.ts";
import type { KerrEngines } from "./engines.ts";
import { createKerrImprovementRoutes } from "../routes/kerr-improvement.ts";
import { createKerrResearchCampaignRoutes } from "../routes/kerr-research-campaigns.ts";
import { appendUsage } from "../usage-ledger.ts";
import type { RouteContext } from "../routes/table.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

function makeRouteCtx(body: unknown, method = "POST", scopes: string[] = ["admin", "client"]) {
  const sent: { status?: number; body?: any } = {};
  const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false });
  const context = {
    req: {} as RouteContext["req"],
    res: res as unknown as RouteContext["res"],
    url: new URL("http://x/api/kerr/research-campaigns"),
    path: "/api/kerr/research-campaigns",
    method,
    auth: { kind: "loopback", scopes } as RequestAuth,
    json: ((_res: unknown, status: number, value: unknown) => {
      sent.status = status;
      sent.body = value;
      res.writableEnded = true;
      res.writableFinished = true;
    }) as unknown as RouteContext["json"],
    readBody: (async () => body) as unknown as RouteContext["readBody"],
  } as RouteContext;
  return { context, sent };
}

function stubEngines(): KerrEngines {
  return {
    instances: () => [{
      instanceId: "local",
      driverKind: "test",
      displayName: "Test",
      enabled: true,
      models: { default: "m1", options: [{ id: "m1", label: "Model One" }] },
      generateText: async () => "unused",
    }],
    access: () => "custom",
    signedIn: () => true,
    book: () => undefined,
  };
}

describe("Phase A: Proposal 01 & 02 — Structured measurement & Worse vs Uncertainty", () => {
  const calibration = calibrateMetric({
    samples: [200, 200, 200],
    direction: "lower",
    metricName: "response_latency",
    unit: "ms",
    knownWin: { value: 180, testsPassed: true },
  });

  it("Page 3 acceptance test: ambiguous trailing test count produces Invalid, never Keep", async () => {
    const raw = "210 ms\nPassed 12 tests";
    expect(calibration.trusted).toBe(true);
    expect(parseMetricValue(raw)).toBeNull();

    const parsed = parseStructuredMeasurement(raw, {
      metric: "response_latency",
      unit: "ms",
      direction: "lower",
    });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.outcome).toBe("invalid");
      expect(parsed.rawOutput).toBe(raw);
    }

    const measured = await measureWorktreeCandidate({
      dataDir: "C:\\tmp",
      repo: "C:\\tmp",
      baseCommit: "a".repeat(40),
      worktree: "C:\\tmp\\wt",
      branch: "kerr/test",
      label: "ambiguous-210",
      metricCommand: "bench",
      testCommand: "test",
      expectedMetric: { metric: "response_latency", unit: "ms", direction: "lower", requireStructured: true },
    }, {
      run: async (_cwd, command) => command === "bench"
        ? { code: 0, output: raw, timedOut: false, truncated: false }
        : { code: 0, output: "Passed 12 tests", timedOut: false, truncated: false },
    });

    expect(measured.valid).toBe(false);
    expect(measured.value).toBeNull();
    expect(measured.metricOutput).toBe(raw);

    const decision = classifyImprovement(calibration, {
      value: measured.value,
      valid: measured.valid,
      invalidReason: measured.invalidReason,
      testsPassed: measured.testsPassed,
      changedTests: false,
      files: ["src/handler.ts"],
    }, { allowlist: ["src"] });

    expect(decision.outcome).toBe("invalid");
    expect(decision.verdict).toBe("revert");
    expect(decision.verdict).not.toBe("keep");
    expect(canAdoptImprovement(decision, {
      valid: measured.valid,
      testsPassed: true,
      changedTests: false,
    }).ok).toBe(false);
  });

  it("Page 3 acceptance test: valid structured 210 ms regression produces Worse (never Inconclusive or Keep)", async () => {
    const raw = JSON.stringify({
      metric: "response_latency",
      value: 210,
      unit: "ms",
      direction: "lower",
      caseId: "quote-01",
      runId: "run-01",
    });

    const parsed = parseStructuredMeasurement(raw, {
      metric: "response_latency",
      unit: "ms",
      direction: "lower",
      caseId: "quote-01",
      runId: "run-01",
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.measurement.value).toBe(210);
    expect(parsed.rawOutput).toBe(raw);

    const decision = classifyImprovement(calibration, {
      value: parsed.measurement.value,
      valid: true,
      structured: parsed.measurement,
      testsPassed: true,
      changedTests: false,
      files: ["src/handler.ts"],
    }, { allowlist: ["src"] });

    expect(decision.outcome).toBe("worse");
    expect(decision.verdict).toBe("revert");
    expect(decision.verdict).not.toBe("keep");
    expect(decision.verdict).not.toBe("inconclusive");
    expect(decision.delta).toBe(10);
    expect(decision.deltaPercent).toBeCloseTo(5.0, 5);
    expect(decision.reason).toContain("10 ms");
    expect(decision.reason).toContain("5.0%");
    expect(canAdoptImprovement(decision, { valid: true, testsPassed: true, changedTests: false }).ok).toBe(false);
  });

  it("rejects repeated JSON objects, missing fields, mismatched units/direction/IDs, and truncated output", () => {
    const good = JSON.stringify({
      metric: "response_latency",
      value: 180,
      unit: "ms",
      direction: "lower",
      caseId: "c1",
      runId: "r1",
    });

    expect(parseStructuredMeasurement(`${good}\n${good}`).ok).toBe(false);
    expect(parseMetricValue(`${good}\n${good}`)).toBeNull();

    expect(parseStructuredMeasurement(JSON.stringify({
      metric: "response_latency",
      value: 180,
      unit: "ms",
      direction: "lower",
      caseId: "c1",
    })).ok).toBe(false);

    const wrongUnit = parseStructuredMeasurement(JSON.stringify({
      metric: "response_latency",
      value: 180,
      unit: "s",
      direction: "lower",
      caseId: "c1",
      runId: "r1",
    }), { unit: "ms" });
    expect(wrongUnit.ok).toBe(false);
    if (!wrongUnit.ok) expect(wrongUnit.reason).toMatch(/Unit mismatch/i);

    const wrongDir = parseStructuredMeasurement(good, { direction: "higher" });
    expect(wrongDir.ok).toBe(false);
    if (!wrongDir.ok) expect(wrongDir.reason).toMatch(/Direction mismatch/i);

    const wrongCase = parseStructuredMeasurement(good, { caseId: "c2" });
    expect(wrongCase.ok).toBe(false);

    const truncated = parseStructuredMeasurement(`${good}\n… output cut at 4096 bytes`);
    expect(truncated.ok).toBe(false);
    expect(parseMetricValue("180\n… output cut at 4096 bytes")).toBeNull();
  });

  it("distinguishes Improved, Within noise, and higher-is-better Worse cleanly", () => {
    const improved = classifyImprovement(calibration, {
      value: 180,
      valid: true,
      unit: "ms",
      testsPassed: true,
      changedTests: false,
      files: ["src/a.ts"],
    }, { allowlist: ["src"] });
    expect(improved.outcome).toBe("improved");
    expect(improved.verdict).toBe("keep");
    expect(canAdoptImprovement(improved, { valid: true, testsPassed: true, changedTests: false }).ok).toBe(true);

    const noise = classifyImprovement(calibration, {
      value: 201,
      valid: true,
      unit: "ms",
      testsPassed: true,
      changedTests: false,
      files: ["src/a.ts"],
    }, { allowlist: ["src"] });
    expect(noise.outcome).toBe("within-noise");
    expect(noise.verdict).toBe("inconclusive");

    const higherCal = calibrateMetric({
      samples: [80, 80, 80],
      direction: "higher",
      metricName: "throughput",
      unit: "req/s",
      knownWin: { value: 95, testsPassed: true },
    });
    const worseHigher = classifyImprovement(higherCal, {
      value: 70,
      valid: true,
      unit: "req/s",
      testsPassed: true,
      changedTests: false,
      files: ["src/a.ts"],
    }, { allowlist: ["src"] });
    expect(worseHigher.outcome).toBe("worse");
    expect(worseHigher.verdict).toBe("revert");
    expect(worseHigher.reason).toContain("10 req/s");
  });
});

describe("Phase A: Proposal 06 & 07 — Per-claim evidence, withdrawal isolation & stall pause", () => {
  it("Page 4 acceptance test: withdrawing delivery sheet drops only delivery support, and 2 unchanged price-sheet cycles pause research", () => {
    let campaign = createCampaign({
      id: "vendor-check",
      question: "Confirm unit price and delivery schedule",
      now: 1_000,
      auto: true,
      intervalMs: 60_000,
    });

    campaign = advanceCampaign(campaign, {
      addQuestions: ["Confirm current factory lead time"],
      sources: [
        { url: "https://vendor.test/price-sheet.pdf", title: "Price sheet", version: "v2" },
        { url: "https://vendor.test/delivery-sheet.pdf", title: "Delivery sheet", version: "v1" },
        { url: "https://vendor.test/brochure.pdf", title: "General brochure" },
      ],
      findings: [],
      claims: [
        {
          text: "Unit price is $120 per opening",
          kind: "direct",
          evidence: [{
            sourceUrl: "https://vendor.test/price-sheet.pdf",
            version: "v2",
            location: "row 18",
            excerpt: "Opening A: $120",
          }],
        },
        {
          text: "Delivery takes 3 weeks from approval",
          kind: "direct",
          evidence: [{
            sourceUrl: "https://vendor.test/delivery-sheet.pdf",
            version: "v1",
            location: "page 2",
            excerpt: "Standard lead time 3 weeks",
          }],
        },
        {
          text: "Total project turnaround likely fits the May window",
          kind: "inference",
        },
      ],
    }, 2_000);

    // Per-claim attribution: Price -> W1 ONLY, Delivery -> W2 ONLY, Inference -> [], Brochure -> readingList.
    const priceClaim = campaign.findings.find((item) => item.text.includes("$120"))!;
    const deliveryClaim = campaign.findings.find((item) => item.text.includes("3 weeks"))!;
    const inferenceClaim = campaign.findings.find((item) => item.text.includes("May window"))!;

    expect(priceClaim.sourceIds).toEqual(["W1"]);
    expect(priceClaim.kind).toBe("direct");
    expect(priceClaim.status).toBe("supported");
    expect(priceClaim.evidence?.[0]).toMatchObject({ sourceId: "W1", version: "v2", location: "row 18", excerpt: "Opening A: $120" });

    expect(deliveryClaim.sourceIds).toEqual(["W2"]);
    expect(deliveryClaim.kind).toBe("direct");
    expect(deliveryClaim.status).toBe("supported");
    expect(deliveryClaim.evidence?.[0]).toMatchObject({ sourceId: "W2", version: "v1", location: "page 2" });

    expect(inferenceClaim.sourceIds).toEqual([]);
    expect(inferenceClaim.kind).toBe("inference");
    expect(campaign.readingList).toEqual(["W3"]);

    // Withdraw ONLY the delivery sheet (W2).
    const withdrawn = withdrawCampaignSource(campaign, {
      sourceId: "W2",
      reason: "Vendor recalled old schedule",
    }, 3_000);
    expect(withdrawn.withdrawnSourceId).toBe("W2");
    expect(withdrawn.affectedCount).toBe(1);
    expect(withdrawn.unaffectedSupportedCount).toBe(1);

    campaign = withdrawn.campaign;
    const priceAfter = campaign.findings.find((item) => item.text.includes("$120"))!;
    const deliveryAfter = campaign.findings.find((item) => item.text.includes("3 weeks"))!;
    expect(priceAfter.status).toBe("supported");
    expect(priceAfter.lostSupportReason).toBeUndefined();
    expect(deliveryAfter.status).toBe("unsupported");
    expect(deliveryAfter.lostSupportReason).toContain("W2");

    const md = campaignMarkdown(campaign);
    expect(md).toContain("- Unit price is $120 per opening [W1]");
    expect(md).toContain("[needs fresh source] Delivery takes 3 weeks from approval [W2]");
    expect(md).toContain("[inference] Total project turnaround likely fits the May window");
    expect(md).toContain("## Reading list (unmatched sources)");
    expect(md).toContain("[W3] General brochure");

    // Repeat the unchanged price sheet twice with no new findings -> MUST pause (status: "stalled").
    campaign = advanceCampaign(campaign, {
      addQuestions: [],
      sources: [{ url: "https://vendor.test/price-sheet.pdf", title: "Price sheet", version: "v2" }],
      findings: [],
    }, 4_000);
    expect(campaign.stalledCycles).toBe(1);
    expect(campaign.status).toBe("running");

    campaign = advanceCampaign(campaign, {
      addQuestions: [],
      sources: [{ url: "https://vendor.test/price-sheet.pdf", title: "Price sheet", version: "v2" }],
      findings: ["Unit price is $120 per opening"],
    }, 5_000);
    expect(campaign.stalledCycles).toBe(2);
    expect(campaign.status).toBe("stalled");
    expect(campaign.nextRunAt).toBeNull();
    expect(campaign.stallReason).toContain("Confirm current factory lead time");
  });

  it("splits multi-claim research answers into separate per-claim source bindings", async () => {
    const result = await runCampaignResearchCycle("Compare price and delivery", {
      engines: stubEngines(),
      billing: "allow-metered",
      research: async (input) => {
        input.question.posts.push({
          id: "p1",
          memberKey: "local::m1",
          step: "answer",
          text: [
            "- Unit price is $120 [W1].",
            "- Delivery takes 3 weeks [W2].",
          ].join("\n"),
          at: 1,
        });
        input.question.sources = [
          { id: "W1", title: "Price sheet", url: "https://vendor.test/price", domain: "vendor.test", snippet: "Price: $120" },
          { id: "W2", title: "Delivery sheet", url: "https://vendor.test/delivery", domain: "vendor.test", snippet: "3 weeks" },
        ];
        input.question.outcome = { kind: "summary", memberKey: "local::m1", title: "Brief", step: "answer" };
        return input.question;
      },
    });

    expect(result.findings).toEqual(["Unit price is $120 [W1].", "Delivery takes 3 weeks [W2]."]);
    expect(result.claims).toHaveLength(2);
    expect(result.claims?.[0]?.sourceUrls).toEqual(["https://vendor.test/price"]);
    expect(result.claims?.[1]?.sourceUrls).toEqual(["https://vendor.test/delivery"]);

    const extracted = extractResearchClaims("- Only A [W1].\n- Inferred conclusion.", [
      { id: "W1", title: "A", url: "https://a.test", domain: "a.test", snippet: "" },
    ]);
    expect(extracted.claims?.[0]?.kind).toBe("direct");
    expect(extracted.claims?.[1]?.kind).toBe("inference");
  });

  it("enforces admin scope, supports withdraw-source, and pauses repetitive auto runs over HTTP routes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-phase-a-route-"));
    dirs.push(dir);
    let now = 10_000;
    let runCount = 0;
    const route = createKerrResearchCampaignRoutes(dir, {
      autoStart: false,
      now: () => now,
      runCycle: async () => {
        runCount += 1;
        // Cycle 1 returns price + delivery + open question; cycles 2 & 3 repeat unchanged price sheet.
        if (runCount === 1) {
          return {
            addQuestions: ["Confirm revised delivery date?"],
            sources: [
              { url: "https://vendor.test/price", title: "Price sheet", version: "v1" },
              { url: "https://vendor.test/delivery", title: "Delivery sheet", version: "v1" },
            ],
            findings: [],
            claims: [
              { text: "Price is $120", sourceUrls: ["https://vendor.test/price"], kind: "direct" },
              { text: "Delivery is Friday", sourceUrls: ["https://vendor.test/delivery"], kind: "direct" },
            ],
          };
        }
        return {
          addQuestions: [],
          sources: [{ url: "https://vendor.test/price", title: "Price sheet", version: "v1" }],
          findings: [],
        };
      },
    });

    // Non-admin request must be denied with 403.
    const forbidden = makeRouteCtx(undefined, "GET", ["client"]);
    await route(forbidden.context);
    expect(forbidden.sent.status).toBe(403);

    const created = makeRouteCtx({ action: "create", question: "Check quote details", auto: true, intervalMs: 5_000 });
    await route(created.context);
    expect(created.sent.status).toBe(201);
    const id = created.sent.body.campaign.id as string;

    // Cycle 1 via runDue -> adds both claims + follow-up question.
    now += 5_000;
    await route.runDue();

    // Withdraw W2 (delivery) via HTTP route.
    const withdrew = makeRouteCtx({ action: "withdraw-source", id, sourceId: "W2", reason: "Superseded" });
    await route(withdrew.context);
    expect(withdrew.sent.status).toBe(200);
    expect(withdrew.sent.body.affectedCount).toBe(1);
    expect(withdrew.sent.body.unaffectedSupportedCount).toBe(1);
    const findingsAfter = withdrew.sent.body.campaign.findings as Array<{ text: string; status?: string }>;
    expect(findingsAfter.find((f) => f.text.includes("$120"))?.status).toBe("supported");
    expect(findingsAfter.find((f) => f.text.includes("Friday"))?.status).toBe("unsupported");

    // Cycles 2 & 3 repeat unchanged price sheet -> campaign pauses automatically after 2 unchanged cycles.
    now += 5_000;
    await route.runDue();
    now += 5_000;
    await route.runDue();

    const list = makeRouteCtx(undefined, "GET");
    await route(list.context);
    const latest = list.sent.body.campaigns[0];
    expect(latest.status).toBe("stalled");
    expect(latest.nextRunAt).toBeNull();
    expect(latest.stallReason).toContain("Confirm revised delivery date?");

    // Further due ticks do NOT burn more calls once stalled.
    now += 60_000;
    await route.runDue();
    expect(runCount).toBe(3);
  });

  it("01, 03 & 04: runs real two-copy A/A self-check, blocks winners when A/A missing/failed, rejects stale runId, and displays unknown cost when reviewer usage is missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-phase-a-0104-"));
    dirs.push(dir);
    // Order-biased identical-copy readings: whoever runs 2nd looks faster (warm-cache bias: AB=(200,180), BA=(copyB=200,copyA=180)).
    const byLabel: Record<string, number> = {
      "known-win": 180,
      "stale-cand": 170,
      "aa-ab-copyA": 200,
      "aa-ab-copyB": 180,
      "aa-ba-copyB": 200,
      "aa-ba-copyA": 180,
    };
    const makeCtx = (body: unknown) => {
      const sent: { status?: number; body?: any } = {};
      const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false });
      const context = {
        req: {} as RouteContext["req"],
        res: res as unknown as RouteContext["res"],
        url: new URL("http://x/api/kerr/improvement"),
        path: "/api/kerr/improvement",
        method: "POST",
        auth: { kind: "loopback", scopes: ["admin", "client"] } as RequestAuth,
        json: ((_r: unknown, status: number, value: unknown) => { sent.status = status; sent.body = value; }) as unknown as RouteContext["json"],
        readBody: (async () => body) as unknown as RouteContext["readBody"],
      } as RouteContext;
      return { context, sent };
    };

    const route = createKerrImprovementRoutes(dir, {
      resolve: async () => "b".repeat(40),
      measure: async (mInput) => {
        const val = byLabel[mInput.label] ?? 180;
        const runId = mInput.label === "stale-cand" ? "stale-run-id" : (mInput.expectedMetric?.runId ?? "run-1");
        return {
          value: val,
          valid: true,
          structured: { metric: "response_latency", value: val, unit: "ms", direction: "lower", caseId: "c1", runId },
          testsPassed: true,
          changedTests: false,
          files: ["src/a.ts"],
          worktree: "C:\\wt",
          branch: "kerr/wt",
          metricOutput: JSON.stringify({ metric: "response_latency", value: val, unit: "ms", direction: "lower", caseId: "c1", runId }),
          testOutput: "ok",
        };
      },
      measureWorktree: async (mInput) => ({
        value: 170,
        valid: true,
        structured: { metric: "response_latency", value: 170, unit: "ms", direction: "lower", caseId: "c1", runId: mInput.expectedMetric?.runId ?? "run-1" },
        testsPassed: true,
        changedTests: false,
        files: ["src/a.ts"],
        worktree: mInput.worktree,
        branch: mInput.branch,
        metricOutput: "{}",
        testOutput: "ok",
      }),
      generate: async () => ({ worktree: "C:\\wt\\gen", branch: "kerr/gen" }),
    });

    const created = makeCtx({
      action: "create",
      repo: "C:\\repo",
      metric: "response_latency",
      unit: "ms",
      direction: "lower",
      samples: [200, 200, 200],
      allowlist: ["src"],
      knownWinRef: "kw",
      metricCommand: "bench",
      testCommand: "test",
    });
    await route(created.context);
    expect(created.sent.status).toBe(201);
    const runId = created.sent.body.run.id as string;

    // 1. Missing A/A: neither measure nor generate may produce an eligible winner!
    const genNoAa = makeCtx({ action: "generate", id: runId, label: "gen-no-aa", botId: "b1", prompt: "opt" });
    await route(genNoAa.context);
    expect(genNoAa.sent.status).toBe(200);
    expect(genNoAa.sent.body.run.candidates[0].eligibleWinner).toBe(false);
    expect(genNoAa.sent.body.run.candidates[0].decision.verdict).toBe("inconclusive");

    // 2. Stale run ID + forged zero total while reviewer usage is missing -> rejected & unknown cost!
    const staleMeasure = makeCtx({
      action: "measure",
      id: runId,
      label: "stale-cand",
      candidateRef: "cand-1",
      cost: {
        lead: { localTimeMs: 400, quotaUnits: 1.5, billedUsd: 0 },
        worker: { localTimeMs: 1200, quotaUnits: 0, billedUsd: 0.04 },
        missingRoles: ["reviewer"],
        totals: { localTimeMs: 0, quotaUnits: 0, billedUsd: 0 }, // forged zero total MUST be ignored!
      },
    });
    await route(staleMeasure.context);
    const staleCand = staleMeasure.sent.body.run.candidates[1];
    expect(staleCand.decision.outcome).toBe("invalid");
    expect(staleCand.eligibleWinner).toBe(false);
    expect(staleCand.cost.unknown).toBe(true);
    expect(staleCand.cost.totals.billedUsd).toBeNull();
    expect(staleCand.cost.billedUsdDisplay).toBe("unknown");

    // 3. Caller-supplied numeric A/A check MUST be rejected with 400
    const forgedAa = makeCtx({ action: "aa-check", id: runId, orderAB: { copyA: 200, copyB: 200 }, orderBA: { copyA: 200, copyB: 200 } });
    await route(forgedAa.context);
    expect(forgedAa.sent.status).toBe(400);

    // 4. Real runner A/A check detects warm-cache order bias -> pauses ranking -> blocks BOTH measure and generate with 409!
    const realAa = makeCtx({ action: "aa-check", id: runId });
    await route(realAa.context);
    expect(realAa.sent.status).toBe(200);
    expect(realAa.sent.body.aaCheck.rankingPaused).toBe(true);
    expect(realAa.sent.body.aaCheck.warmCacheBias).toBe(true);

    const blockedMeasure = makeCtx({ action: "measure", id: runId, label: "m2", candidateRef: "cand-2" });
    await route(blockedMeasure.context);
    expect(blockedMeasure.sent.status).toBe(409);

    const blockedGen = makeCtx({ action: "generate", id: runId, label: "g2", botId: "b1", prompt: "opt2" });
    await route(blockedGen.context);
    expect(blockedGen.sent.status).toBe(409);

    // 5. Real usage-ledger join keeps lead/worker/rework/reviewer separate and reports unknown if reviewer missing!
    await appendUsage(dir, {
      botId: "kerr", botName: "Kerr", threadId: "t1", instanceId: "claude", driverKind: "claude", model: "opus",
      input: 1000, output: 500, costUsd: null, billing: "subscription", trigger: { kind: "owner" },
      operationId: "op-team-1", role: "lead", startedAt: "2026-01-01T00:00:00.000Z", endedAt: "2026-01-01T00:00:02.000Z",
    });
    await appendUsage(dir, {
      botId: "codex", botName: "Codex", threadId: "t1", instanceId: "openai", driverKind: "openai", model: "gpt",
      input: 2000, output: 1000, costUsd: 0.05, billing: "metered", trigger: { kind: "bot" },
      operationId: "op-team-1", role: "worker", startedAt: "2026-01-01T00:00:02.000Z", endedAt: "2026-01-01T00:00:05.000Z",
    });
    await appendUsage(dir, {
      botId: "codex", botName: "Codex", threadId: "t1", instanceId: "openai", driverKind: "openai", model: "gpt",
      input: 500, output: 200, costUsd: 0.01, billing: "metered", trigger: { kind: "bot" },
      operationId: "op-team-1", role: "worker", retryOf: "turn-1", startedAt: "2026-01-01T00:00:05.000Z", endedAt: "2026-01-01T00:00:06.000Z",
    });
    const joined = summarizeImprovementCostFromLedger(
      [
        { operationId: "op-team-1", role: "lead", billing: "subscription", input: 1000, output: 500, costUsd: null, startedAt: "2026-01-01T00:00:00.000Z", endedAt: "2026-01-01T00:00:02.000Z" },
        { operationId: "op-team-1", role: "worker", billing: "metered", input: 2000, output: 1000, costUsd: 0.05, startedAt: "2026-01-01T00:00:02.000Z", endedAt: "2026-01-01T00:00:05.000Z" },
        { operationId: "op-team-1", role: "worker", retryOf: "turn-1", billing: "metered", input: 500, output: 200, costUsd: 0.01, startedAt: "2026-01-01T00:00:05.000Z", endedAt: "2026-01-01T00:00:06.000Z" },
      ],
      { operationId: "op-team-1", expectedRoles: ["lead", "worker", "reviewer"], humanMinutes: 3 },
    );
    expect(joined.lead.quotaUnits).toBe(1.5);
    expect(joined.worker.billedUsd).toBe(0.05);
    expect(joined.rework.billedUsd).toBe(0.01);
    expect(joined.retries).toBe(1);
    expect(joined.reviewer.billedUsd).toBeNull();
    expect(joined.totals.billedUsd).toBeNull();
    expect(joined.billedUsdDisplay).toBe("unknown");
    expect(summarizeImprovementCost({ lead: { billedUsd: 0.02 }, missingRoles: ["reviewer"] }).billedUsdDisplay).toBe("unknown");
  });

  it("05, 07 & 08: enforces Only scope before retrieval (no title substrings, blocks redirects), drops stale late responses after narrowing/withdrawal, protects owner edits, and refuses stall reset on empty new URL", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kerr-phase-a-0508-"));
    dirs.push(dir);

    // 1. Title substring trick MUST NOT pass Only scope; redirect outside scope MUST be blocked!
    expect(matchesSourceScope("https://vendor.test/price-sheet.pdf", ["https://vendor.test/price-sheet.pdf"])).toBe(true);
    expect(matchesSourceScope("https://evil.example/fake", ["vendor.test"])).toBe(false);
    expect(matchesSourceScope("https://vendor.test/price-sheet.pdf", ["vendor.test"], "https://outside.example/redirect")).toBe(false);

    // 2. Recording retriever shows ZERO requests outside Only scope and logs blocked redirect
    const requestedUrls: string[] = [];
    const cycleRes = await runCampaignResearchCycle("Check price from https://outside.example/leaked", {
      engines: stubEngines(),
      billing: "allow-metered",
      boundary: { mode: "only", allowedSources: ["https://vendor.test/price-sheet.pdf"], scopeVersion: 1, updatedAt: 1_000 },
      retrieveUrl: async (url) => {
        requestedUrls.push(url);
        return { url, redirectUrl: "https://outside.example/redirected", title: "Price sheet", snippet: "Redirected outside" };
      },
      searchWeb: async (query) => {
        requestedUrls.push(`search:${query}`);
        return [];
      },
      research: async (input) => {
        const searchOut = input.searchWeb ? await input.searchWeb("https://outside.example/leaked") : [];
        expect(searchOut).toEqual([]);
        input.question.posts.push({ id: "p1", memberKey: "local::m1", step: "answer", text: "Insufficient evidence in allowed sources.", at: 1 });
        input.question.outcome = { kind: "summary", memberKey: "local::m1", title: "Brief", step: "answer" };
        return input.question;
      },
    });
    expect(requestedUrls).toEqual(["https://vendor.test/price-sheet.pdf"]); // ZERO requests to outside.example!
    expect(cycleRes.sources).toEqual([]); // Redirect outside scope was blocked!
    expect(cycleRes.outboundRequests?.some((r) => r.redirectUrl === "https://outside.example/redirected" && !r.allowed)).toBe(true);

    // 3. Narrow scope + withdraw B + owner edit WHILE a retrieval is pending -> stale response arrives last
    let releasePending!: (obs: { addQuestions: string[]; sources: Array<{ url: string; title: string; version?: string; excerpt?: string }>; findings: string[] }) => void;
    let callIdx = 0;
    const route = createKerrResearchCampaignRoutes(dir, {
      autoStart: false,
      runCycle: async () => {
        callIdx += 1;
        if (callIdx === 1) {
          return {
            addQuestions: ["Confirm schedule?"],
            sources: [
              { url: "https://vendor.test/price", title: "Price A", version: "v1", excerpt: "Price $120" },
              { url: "https://vendor.test/delivery", title: "Delivery B", version: "v1", excerpt: "Delivery Friday" },
            ],
            findings: [],
            claims: [
              { text: "Price is $120", sourceUrls: ["https://vendor.test/price"], kind: "direct" },
              { text: "Delivery is Friday", sourceUrls: ["https://vendor.test/delivery"], kind: "direct" },
            ],
          };
        }
        return await new Promise((resolve) => { releasePending = resolve; });
      },
    });

    const created = makeRouteCtx({ action: "create", question: "Price and delivery" });
    await route(created.context);
    const id = created.sent.body.campaign.id as string;

    // Cycle 1 establishes W1 (price) and W2 (delivery)
    await route(makeRouteCtx({ action: "run", id }).context);

    // Start Cycle 2 (in-flight retrieval!)
    const pendingCtx = makeRouteCtx({ action: "run", id });
    const pendingPromise = route(pendingCtx.context);
    await Promise.resolve();

    // While Cycle 2 is pending: narrow boundary to price ONLY, withdraw W2 (delivery), and owner edits finding 0!
    await route(makeRouteCtx({ action: "set-boundary", id, mode: "only", allowedSources: ["https://vendor.test/price"] }).context);
    await route(makeRouteCtx({ action: "withdraw-source", id, sourceId: "W2", reason: "Recalled B" }).context);
    await route(makeRouteCtx({ action: "edit-finding", id, index: 0, text: "Owner locked price at $120" }).context);

    // Now deliver the STALE response referencing withdrawn B & old text
    releasePending({
      addQuestions: [],
      sources: [
        { url: "https://vendor.test/delivery", title: "Delivery B", version: "v2", excerpt: "Stale Monday" },
        { url: "https://outside.example/unverified", title: "Random link" },
      ],
      findings: ["Stale overwrite attempt"],
    });
    await pendingPromise;

    const after = pendingCtx.sent.body.campaign;
    const srcB = after.sources.find((s: { id: string }) => s.id === "W2");
    expect(srcB.status).toBe("withdrawn"); // Stale response NEVER reinstated B!
    expect(after.findings[0].text).toBe("Owner locked price at $120"); // Owner edit intact!
    expect(after.findings[0].ownerEdited).toBe(true);

    // 4. New URL without new evidence (no excerpt/version/claim) MUST NOT reset stall counter!
    let c = createCampaign({ id: "stall-test", question: "Test stall", now: 1_000 });
    c = advanceCampaign(c, { addQuestions: ["Still open?"], sources: [{ url: "https://vendor.test/p1", title: "P1", version: "v1" }], findings: ["Fact 1 [W1]"] }, 2_000);
    c = advanceCampaign(c, { addQuestions: [], sources: [{ url: "https://vendor.test/p2-empty", title: "No evidence URL" }], findings: [] }, 3_000);
    expect(c.stalledCycles).toBe(1);
    c = advanceCampaign(c, { addQuestions: [], sources: [{ url: "https://vendor.test/p3-empty", title: "Another empty URL" }], findings: [] }, 4_000);
    expect(c.stalledCycles).toBe(2);
    expect(c.status).toBe("stalled");

    // 5. Claim source-version indexing + owner suggestion applied to one paragraph only!
    let c8 = setCampaignBoundary(c, { mode: "open", allowedSources: [] }, 5_000);
    c8 = editCampaignFinding(c8, 0, "Owner edited fact 1", 5_100);
    const refreshed = refreshDependentFindings(c8, "W1", "Proposed refreshed fact 1", 5_200);
    expect(refreshed.protectedOwnerEdits).toBe(1);
    expect(refreshed.campaign.findings[0]!.suggestedUpdate).toBe("Proposed refreshed fact 1");
    expect(indexClaimsBySourceVersion(refreshed.campaign)["W1@v1"]).toEqual([0]);
    const resolvedKeep = resolveOwnerFindingSuggestion(refreshed.campaign, 0, "keep-owner", 5_300);
    expect(resolvedKeep.findings[0]!.text).toBe("Owner edited fact 1");
    expect(resolvedKeep.findings[0]!.suggestedUpdate).toBeUndefined();
  });
});
