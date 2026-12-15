import { describe, expect, it } from "vitest";
import type { MemoryStatus } from "./ai-memory-client";
import type { Profile, Session } from "./client";
import type { OrgState } from "./org-view";
import {
  buildBrainRadar,
  deriveSynapses,
  missionRecipients,
  proposeMissionSplit,
  providerCompanyOf,
  smartRouteAsk,
  type PlanRateEntry,
} from "./brain-smart";

const makeProfile = (overrides: Partial<Profile> & { id: string; name: string }): Profile => ({
  engine: "claude",
  model: "claude-sonnet-4-5",
  approvalMode: "auto",
  chief: false,
  section: "",
  title: "",
  description: "",
  look: { color: "blue" },
  mainThread: `t-${overrides.id}`,
  preview: "",
  ...overrides,
});

const PROFILES: Profile[] = [
  makeProfile({ id: "claude", name: "Claude", engine: "claude", model: "claude-sonnet-4-5", chief: true }),
  makeProfile({ id: "gemini", name: "Google", engine: "gemini", model: "gemini-2.5-pro", section: "Research", title: "Research Analyst" }),
  makeProfile({ id: "copilot", name: "GitHub", engine: "github-copilot", model: "claude-sonnet-4-5", section: "Security", title: "Security & Auth Engineer" }),
  makeProfile({ id: "kiro", name: "Kiro", engine: "kiro", model: "claude-sonnet-4-5", section: "QA", title: "Test Engineer" }),
];

describe("mission rehearsal recipients", () => {
  it("uses the actual Code fallback when the saved agent has disappeared", () => {
    const route = { to: "code" as const, cwd: null, profileId: "removed", why: "Code work" };
    expect(missionRecipients(route, PROFILES, "gemini")).toEqual([PROFILES[1]]);
    expect(missionRecipients(route, PROFILES, null)).toEqual([PROFILES[0]]);
    expect(missionRecipients(route, [], null)).toEqual([]);
  });
  it("keeps every active pin and leaves Chats participants to the room", () => {
    const room = { to: "chats" as const, why: "Compare" };
    expect(missionRecipients(room, PROFILES, "claude")).toEqual([]);
    expect(missionRecipients(room, PROFILES, "claude", PROFILES.slice(2))).toEqual(PROFILES.slice(2));
  });
});

const PLAN_RATES: PlanRateEntry[] = [
  { id: "claude", name: "Claude", source: "live", gauges: [{ label: "5-hour", usedPercent: 40, resetsAt: null }, { label: "Weekly", usedPercent: 100, resetsAt: null }] },
  { id: "gemini", name: "Gemini", source: "live", gauges: [{ label: "Gemini", usedPercent: 25, resetsAt: null }] },
  { id: "chatgpt", name: "ChatGPT", source: "ledger", gauges: [] },
  { id: "grok", name: "Grok", source: "ledger", gauges: [] },
];

const ORG: OrgState = {
  chief: "claude",
  heads: {},
  reportsTo: {},
  roles: {
    copilot: { does: "Audits authentication, tokens, and security vulnerabilities", accepts: "security auth oauth", handsOffTo: [] },
    kiro: { does: "Writes integration tests and verifies regressions", accepts: "testing vitest qa", handsOffTo: [] },
  },
  approvals: {},
};

describe("speed-aware routing", () => {
  const lastCode = { cwd: null, profileId: null };
  const speeds = { claude: { n: 5, firstMs: 60_000, doneMs: 90_000, failed: 0 }, gemini: { n: 4, firstMs: 2_000, doneMs: 5_000, failed: 0 }, kiro: { n: 1, firstMs: 500, doneMs: 900, failed: 0 }, copilot: { n: 4, firstMs: 900, doneMs: 1_500, failed: 3 } };

  it("hands a plain ask from a slow Chief to the fastest agent with a track record", () => {
    const { route } = smartRouteAsk({ text: "what's on today", profiles: PROFILES, chief: "claude", lastCode, speeds });
    expect(route).toMatchObject({ to: "agent", profileId: "gemini" });
    expect(route.why).toContain("@Claude");
  });

  it("keeps the Chief when it is quick enough, unmeasured, or named", () => {
    const quick = { ...speeds, claude: { n: 5, firstMs: 3_000, doneMs: 8_000, failed: 0 } };
    expect(smartRouteAsk({ text: "what's on today", profiles: PROFILES, chief: "claude", lastCode, speeds: quick }).route).toMatchObject({ profileId: "claude" });
    expect(smartRouteAsk({ text: "what's on today", profiles: PROFILES, chief: "claude", lastCode, speeds: null }).route).toMatchObject({ profileId: "claude" });
    expect(smartRouteAsk({ text: "@Claude what's on today", profiles: PROFILES, chief: "claude", lastCode, speeds }).route).toMatchObject({ profileId: "claude" });
  });

  it("hands asks off a Chief whose turns mostly fail, even quick ones", () => {
    const failing = { ...speeds, claude: { n: 4, firstMs: 2_000, doneMs: 3_000, failed: 4 }, gemini: { n: 4, firstMs: 500, doneMs: 900, failed: 0 } };
    const { route } = smartRouteAsk({ text: "what's on today", profiles: PROFILES, chief: "claude", lastCode, speeds: failing });
    expect(route).toMatchObject({ profileId: "gemini" });
    expect(route.why).toContain("failing");
  });

  it("picks a faster agent for code work with no agent of its own", () => {
    const { route } = smartRouteAsk({ text: "refactor the parser", profiles: PROFILES, chief: "claude", lastCode, speeds });
    expect(route).toMatchObject({ to: "code", profileId: "gemini" });
  });
});

describe("brain-smart", () => {
  it("maps engines to the 4 tracked companies without flagging Copilot/Kiro/OpenCode", () => {
    expect(providerCompanyOf("claude-code")).toBe("claude");
    expect(providerCompanyOf("gemini-cli")).toBe("gemini");
    expect(providerCompanyOf("openai-codex")).toBe("chatgpt");
    expect(providerCompanyOf("grok")).toBe("grok");
    expect(providerCompanyOf("github-copilot")).toBeNull();
    expect(providerCompanyOf("kiro")).toBeNull();
  });

  it("matches org role cards and flags saturated providers with an available alternative", () => {
    const res = smartRouteAsk({
      text: "Audit authentication oauth tokens for security vulnerabilities",
      profiles: PROFILES,
      chief: "claude",
      lastCode: { cwd: "C:/repo/kerr", profileId: "claude" },
      org: ORG,
      planRates: PLAN_RATES,
    });
    expect(res.roleMatch?.profileId).toBe("copilot");
    expect(res.route.to).toBe("agent");
    if (res.route.to === "agent") expect(res.route.profileId).toBe("copilot");
    expect(res.quotaWarning).toBeNull();

    const codeRes = smartRouteAsk({
      text: "Fix authentication oauth endpoint bugs and security vulnerabilities",
      profiles: PROFILES,
      chief: "claude",
      lastCode: { cwd: "C:/repo/kerr", profileId: "claude" },
      org: ORG,
      planRates: PLAN_RATES,
    });
    expect(codeRes.roleMatch?.profileId).toBe("copilot");
    expect(codeRes.route.to).toBe("code");
    if (codeRes.route.to === "code") expect(codeRes.route.profileId).toBe("copilot");

    // Generic request falls back to Chief of Staff (Claude, at 100% weekly) -> flags quotaWarning with available alternative.
    const capped = smartRouteAsk({
      text: "Help me organize my afternoon priorities",
      profiles: PROFILES,
      chief: "claude",
      lastCode: { cwd: null, profileId: null },
      org: ORG,
      planRates: PLAN_RATES,
    });
    expect(capped.route.to).toBe("agent");
    expect(capped.quotaWarning?.company).toBe("claude");
    expect(capped.quotaWarning?.usedPercent).toBe(100);
    expect(capped.quotaWarning?.suggestedProfile).not.toBeNull();
    expect(capped.quotaWarning?.suggestedProfile?.id).not.toBe("claude");
  });

  it("honors pinned targets ahead of auto-routing", () => {
    const res = smartRouteAsk({
      text: "Fix a bug in server/auth.ts",
      profiles: PROFILES,
      chief: "claude",
      lastCode: { cwd: "C:/repo/kerr", profileId: "claude" },
      pinnedIds: ["gemini", "kiro"],
      planRates: PLAN_RATES,
    });
    expect(res.pinnedTargets.map((p) => p.id)).toEqual(["gemini", "kiro"]);
    expect(res.route.to).toBe("agent");
    if (res.route.to === "agent") expect(res.route.profileId).toBe("gemini");
    expect(res.route.why).toContain("2 agents");
  });

  it("decomposes a code goal into parallel tracks preferring agents with quota headroom", () => {
    const tracks = proposeMissionSplit({
      goal: "Audit auth flow and write integration tests for security",
      profiles: PROFILES,
      chief: "claude",
      org: ORG,
      planRates: PLAN_RATES,
    });
    expect(tracks.length).toBe(4);
    expect(tracks.map((t) => t.role)).toEqual(["Research & Scope", "Build & Implement", "Tests & Review", "Audit & Polish"]);
    // First 3 tracks should avoid saturated Claude since 3 unsaturated agents exist
    expect(tracks.slice(0, 3).every((t) => t.profileId !== "claude")).toBe(true);
  });

  it("builds Brain Radar items and returns empty when everything is green", () => {
    const green = buildBrainRadar({
      planRates: [{ id: "gemini", name: "Gemini", source: "live", gauges: [{ label: "Gemini", usedPercent: 20, resetsAt: null }] }],
      sessions: [],
      profiles: PROFILES,
      memoryStatus: null,
    });
    expect(green).toEqual([]);

    const mem: MemoryStatus = {
      installed: true,
      running: true,
      dataDir: "/mem",
      baseUrl: "http://127.0.0.1:47821",
      mcpMounted: true,
      mcpEnabledInConfig: true,
      settings: { mcpEnabled: true, autoBriefing: true, autoHandoff: true },
      counts: { pagesLatest: 12, pagesAll: 20, sessions: 5, observations: 40 },
      scope: null,
      recentPages: [],
      handoffs: [{ id: "h-1", fromAgent: "Antigravity", summary: "Finish Brain v2", createdAt: "", state: "open", openQuestions: [], nextSteps: [] }],
    };
    const failedSession: Session = {
      threadId: "th-fail",
      profileId: "copilot",
      title: "Fix auth tests",
      state: "failed",
      unread: true,
      updatedAt: Date.now(),
      cwd: null,
      model: null,
      contextTokens: null,
      contextWindow: null,
    };
    const alerts = buildBrainRadar({ planRates: PLAN_RATES, sessions: [failedSession], profiles: PROFILES, memoryStatus: mem });
    expect(alerts.map((a) => a.badge)).toEqual(["Quota", "ai-memory", "Failed"]);
  });

  it("derives deduplicated live synapses from team-map edges and recent chain entries", () => {
    const now = 1_000_000;
    const synapses = deriveSynapses({
      teamEdges: [{ sourceBotId: "claude", targetBotId: "copilot", threadId: "t1" }],
      chain: [
        { id: "c1", at: now - 30_000, from: "copilot", to: "kiro", hops: [], thread: "t1", kind: "ask", note: "Run tests" },
        { id: "old", at: now - 60 * 60_000, from: "gemini", to: "claude", hops: [], thread: "t2", kind: "handoff", note: "Stale" },
      ],
      now,
    });
    expect(synapses).toHaveLength(2);
    expect(synapses.map((s) => `${s.from}->${s.to}`)).toEqual(["claude->copilot", "copilot->kiro"]);
  });
});
