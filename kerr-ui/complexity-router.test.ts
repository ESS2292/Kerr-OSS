import { describe, expect, it } from "vitest";
import { classifyPromptComplexity, isSafePreStartFailure, routeByComplexity, selectEffectiveAutoRoute, sendWithFailover } from "./complexity-router";
import type { Profile } from "./client";

const makeProfile = (id: string, name: string, model: string, engine: string): Profile => ({
  id, name, model, engine, approvalMode: "ask",
} as Profile);

describe("complexity-router", () => {
  const profiles = [
    makeProfile("zen", "ZEN", "opencode/deepseek-v4.1-flash-free", "opencodeGo"),
    makeProfile("kerr", "Kerr", "ollama::qwen2.5-coder:7b", "opencodeGo"),
    makeProfile("claude", "CLAUDE", "claude-opus-5-5", "claudeAgent"),
    makeProfile("openai", "OPENAI", "gpt-6.2-astra", "codex"),
  ];

  it("classifies routine, coding, and deep architecture prompts", () => {
    expect(classifyPromptComplexity("What is 2 + 2?")).toBe("routine");
    expect(classifyPromptComplexity("Fix the vitest bug in server/index.ts")).toBe("coding");
    expect(classifyPromptComplexity("Design a security audit and architecture refactor for distributed handoffs")).toBe("deep");
  });

  it("routes routine prompts to fast free/local bots and deep prompts to frontier bots with failover", () => {
    const routine = routeByComplexity({ text: "Summarize this sentence", profiles });
    expect(routine?.tier).toBe("routine");
    expect(routine?.chosen.id).toBe("zen");
    expect(routine?.failover.map((p) => p.id)).toEqual(["kerr", "claude"]);

    const deep = routeByComplexity({ text: "Architecture refactor for the burst subsystem", profiles });
    expect(deep?.tier).toBe("deep");
    expect(deep?.chosen.id).toBe("claude");
    expect(deep?.failover[0]?.id).toBe("openai");
  });

  it("fails over automatically when the top bot has a high failure rate", () => {
    const res = routeByComplexity({
      text: "Hello there",
      profiles,
      speeds: { zen: { n: 4, firstMs: 2000, doneMs: 3000, failed: 3 } },
    });
    expect(res?.chosen.id).toBe("kerr");
  });

  it("reconciles uncertain 502/503/504/timeout failures before failing over and switches agents only on confirmed non-start", async () => {
    // Bare 502, 503, 504, and timeout are UNCERTAIN — never fail over blindly!
    expect(isSafePreStartFailure(Object.assign(new Error("502 Bad Gateway"), { status: 502 }))).toBe(false);
    expect(isSafePreStartFailure(Object.assign(new Error("503 Service Unavailable"), { status: 503 }))).toBe(false);
    expect(isSafePreStartFailure(Object.assign(new Error("504 Gateway Timeout"), { status: 504 }))).toBe(false);
    expect(isSafePreStartFailure(new Error("Request timed out (20s)"))).toBe(false);
    // Explicit non-start proof allows safe failover.
    expect(isSafePreStartFailure(Object.assign(new Error("Bot unavailable"), { status: 503, notStarted: true }))).toBe(true);
    expect(isSafePreStartFailure(Object.assign(new Error("No such bot"), { status: 404 }))).toBe(true);

    // Bare 502 without reconcile MUST NOT call backup worker B.
    const tried502: string[] = [];
    await expect(sendWithFailover({
      primary: profiles[0]!,
      failover: [profiles[1]!],
      attempt: async (profile) => {
        tried502.push(profile.id);
        throw Object.assign(new Error("502 Bad Gateway"), { status: 502 });
      },
    })).rejects.toMatchObject({ uncertain: true, unresolved: true });
    expect(tried502).toEqual(["zen"]);

    // Ambiguous 502 WITH reconcile confirming host accepted -> reconciles original receipt, ZERO backup call!
    const triedReconciled: string[] = [];
    const reconciled = await sendWithFailover({
      primary: profiles[0]!,
      failover: [profiles[1]!],
      operationId: "op-reconcile-1",
      attempt: async (profile) => {
        triedReconciled.push(profile.id);
        throw Object.assign(new Error("502 Bad Gateway"), { status: 502 });
      },
      reconcile: async () => ({ accepted: true, receiptId: "msg-accepted-1" }),
    });
    expect(triedReconciled).toEqual(["zen"]);
    expect(reconciled.reconciled).toBe(true);
    expect(reconciled.deliveredTo.id).toBe("zen");
    expect(reconciled.receiptId).toBe("msg-accepted-1");

    // Confirmed non-start (via error flag or reconcile) safely fails over to backup.
    const triedConfirmed: string[] = [];
    const ok = await sendWithFailover({
      primary: profiles[0]!,
      failover: [profiles[1]!, profiles[2]!],
      attempt: async (profile) => {
        triedConfirmed.push(profile.id);
        if (profile.id === "zen") throw Object.assign(new Error("503 Service Unavailable"), { status: 503, confirmedNotStarted: true });
      },
    });
    expect(triedConfirmed).toEqual(["zen", "kerr"]);
    expect(ok.deliveredTo.id).toBe("kerr");
    expect(ok.failedOverFrom?.id).toBe("zen");

    const uncertainTried: string[] = [];
    await expect(sendWithFailover({
      primary: profiles[0]!,
      failover: [profiles[1]!],
      attempt: async (profile) => {
        uncertainTried.push(profile.id);
        throw new Error("Request timed out (20s)");
      },
    })).rejects.toThrow("timed out");
    expect(uncertainTried).toEqual(["zen"]);
  });

  it("ranks agents using historical tier outcomes and remaining plan quota", () => {
    const withOutcomes = routeByComplexity({
      text: "Fix the vitest bug in server/index.ts",
      profiles,
      outcomes: {
        claude: { coding: { successes: 1, failures: 4, corrections: 3 } },
        openai: { coding: { successes: 6, failures: 0, corrections: 0 } },
      },
    });
    expect(withOutcomes?.chosen.id).toBe("openai");

    const withQuota = routeByComplexity({
      text: "Architecture refactor for the burst subsystem",
      profiles,
      planRates: [
        { id: "claude", name: "Claude", source: "live", gauges: [{ label: "5h", usedPercent: 95, resetsAt: null }] },
      ],
    });
    expect(withQuota?.chosen.id).toBe("openai");
    expect(withOutcomes?.sampleSize).toBe(6);
    expect(withOutcomes?.suggestedLabel).toContain("n=6");
  });

  it("never switches silently to metered API workers under subscriptions-only billing", () => {
    const res = routeByComplexity({
      text: "Architecture refactor for the burst subsystem",
      profiles,
      billing: "subscriptions-only",
      accessByBot: { claude: "api", openai: "subscription", zen: "free", kerr: "local" },
    });
    expect(res?.chosen.id).toBe("openai");
    expect(res?.excluded).toEqual([
      expect.objectContaining({ id: "claude", reason: expect.stringMatching(/metered/i) }),
    ]);
  });

  it("keeps unmeasured candidates as suggestions only even when auto-route is enabled", () => {
    const unmeasured = routeByComplexity({
      text: "Fix the vitest bug in server/index.ts",
      profiles,
      outcomes: {},
      speeds: { claude: { n: 3, firstMs: 850, doneMs: 1400, failed: 0 } },
    });
    expect(unmeasured).not.toBeNull();
    expect(unmeasured!.outcomeAdvantage).toBe(false);
    expect(unmeasured!.mode).toBe("suggested");
    expect(unmeasured!.uncertainty).toBe("high");
    expect(unmeasured!.latencyMs).toBe(850);
    expect(selectEffectiveAutoRoute(true, unmeasured)).toBeNull();

    const measured = routeByComplexity({
      text: "Fix the vitest bug in server/index.ts",
      profiles,
      outcomes: { openai: { coding: { successes: 5, failures: 0, corrections: 0 } } },
    });
    expect(measured!.outcomeAdvantage).toBe(true);
    expect(selectEffectiveAutoRoute(true, measured)?.chosen.id).toBe("openai");
  });
});
