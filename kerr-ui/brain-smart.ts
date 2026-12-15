// Pure Brain v2 intelligence: quota-aware + role-aware routing, 1-prompt Mission Split planner,
// live agent-to-agent synapse derivation, and zero-token-burn Proactive Brain Radar.
import type { MemoryStatus } from "./ai-memory-client";
import type { ChainEntry } from "./chain";
import type { Profile, Session } from "./client";
import type { Job } from "./crew-engine";
import type { OrgState } from "./org-view";
import { folderName, routeAsk, titleFrom, type Route } from "./ux";
import { displayName } from "@/lib/display-name";

export type PlanCompanyId = "claude" | "gemini" | "chatgpt" | "grok";

export function missionRecipients(route: Route, profiles: readonly Profile[], chief: string | null, pins: readonly Profile[] = []): readonly Profile[] {
  if (pins.length) return pins;
  if (route.to === "chats") return [];
  const chosen = profiles.find(p => p.id === route.profileId);
  const recipient = route.to === "code" ? chosen ?? profiles.find(p => p.id === chief) ?? profiles[0] : chosen;
  return recipient ? [recipient] : [];
}

export interface PlanRateGauge {
  label: string;
  usedPercent: number;
  resetsAt: string | null;
}

export interface PlanRateEntry {
  id: PlanCompanyId;
  name: string;
  source: "live" | "ledger";
  gauges: PlanRateGauge[];
  summary?: { turns: number; tokens: number; period: string };
  link?: { label: string; href: string };
}

export interface SynapseEdge {
  id: string;
  from: string;
  to: string;
  kind: "handoff" | "ask" | "crew" | "answer";
  label?: string;
  at: number;
}

export interface MissionTrack {
  id: string;
  role: string;
  title: string;
  prompt: string;
  profileId: string;
  to: "code" | "agent";
}

export type RadarAction =
  | { kind: "open-thread"; threadId: string }
  | { kind: "accept-handoff"; handoffId: string; summary: string; fromAgent: string }
  | { kind: "pin-profile"; profileId: string; label: string }
  | { kind: "open-settings"; page: "ai" | "engines" };

export interface RadarItem {
  id: string;
  tone: "amber" | "info" | "alert";
  badge: string;
  detail: string;
  actionLabel: string;
  action: RadarAction;
}

export interface AgentSpeed { n: number; firstMs: number; doneMs: number; failed: number }

/** An agent whose recent replies take this long, or mostly fail, hands plain asks to one at least three times faster
 * that mostly succeeds. */
export const SLOW_AGENT_MS = 20_000;

const seconds = (ms: number) => `~${Math.max(1, Math.round(ms / 1000))}s`;

/** The fastest proven agent when `profileId` has been slow or failing lately, else null. */
export function fasterThan(profileId: string, profiles: readonly Profile[], speeds: Readonly<Record<string, AgentSpeed>> | null | undefined): { profile: Profile; own: AgentSpeed; speed: AgentSpeed } | null {
  const own = speeds?.[profileId];
  const failing = (speed: AgentSpeed) => speed.failed * 2 > speed.n;
  if (!speeds || !own || own.n < 2 || (own.doneMs < SLOW_AGENT_MS && !failing(own))) return null;
  let best: { profile: Profile; own: AgentSpeed; speed: AgentSpeed } | null = null;
  for (const profile of profiles) {
    const speed = speeds[profile.id];
    if (profile.id === profileId || !speed || speed.n < 2 || failing(speed) || speed.doneMs * 3 > Math.max(own.doneMs, SLOW_AGENT_MS)) continue;
    if (!best || speed.doneMs < best.speed.doneMs) best = { profile, own, speed };
  }
  return best;
}

export interface SmartRouteResult {
  route: Route;
  roleMatch: { profileId: string; name: string; matchedTerms: string[] } | null;
  quotaWarning: {
    company: PlanCompanyId;
    companyName: string;
    usedPercent: number;
    gaugeLabel: string;
    suggestedProfile: Profile | null;
  } | null;
  pinnedTargets: Profile[];
}

const STOP_WORDS = new Set([
  "about", "after", "again", "against", "almost", "already", "also", "always", "among", "another",
  "around", "because", "before", "being", "between", "both", "build", "check", "could", "create",
  "does", "doing", "done", "each", "either", "every", "find", "first", "from", "have", "here",
  "into", "just", "keep", "kerr", "know", "like", "look", "make", "many", "more", "most", "much",
  "must", "need", "next", "only", "open", "other", "over", "part", "please", "really", "right",
  "same", "should", "show", "some", "start", "still", "such", "sure", "take", "tell", "than",
  "that", "their", "them", "then", "there", "these", "they", "thing", "think", "this", "those",
  "through", "time", "under", "using", "very", "want", "well", "were", "what", "when", "where",
  "which", "while", "will", "with", "without", "work", "would", "write", "your",
]);

const CODE_HINT = /\b(code|bug|fix|refactor|test|tests|build|compile|repo|function|component|endpoint|api|deploy|lint|type ?error|stack trace|commit|branch|merge|pr\b|pull request|css|html|typescript|javascript|python|rust|script|feature|implement|auth|database|migration)\b|\.(ts|tsx|js|py|rs|go|css|json|md)\b/i;

export function providerCompanyOf(engineOrModel: string | null | undefined): PlanCompanyId | null {
  const s = (engineOrModel ?? "").toLowerCase();
  if (!s) return null;
  if (/\b(claude|anthropic|sonnet|opus|haiku)\b/.test(s) && !/\b(copilot|kiro|opencode)\b/.test(s)) return "claude";
  if (/\b(gemini|antigravity|google)\b/.test(s) && !/\b(copilot|kiro|opencode)\b/.test(s)) return "gemini";
  if (/\b(codex|openai|chatgpt|gpt-)\b/.test(s) && !/\b(copilot|kiro|opencode)\b/.test(s)) return "chatgpt";
  if (/\b(grok|xai)\b/.test(s)) return "grok";
  return null;
}

export function profileCompany(profile: Pick<Profile, "engine" | "model" | "name">): PlanCompanyId | null {
  const byEngine = providerCompanyOf(profile.engine);
  if (byEngine) return byEngine;
  // Copilot / Kiro / OpenCode carry their own pools and shouldn't be blocked by Claude/OpenAI personal plan caps.
  if (/\b(copilot|github|kiro|opencode|ollama|lmstudio|local)\b/i.test(profile.engine)) return null;
  return providerCompanyOf(profile.model) ?? providerCompanyOf(profile.name);
}

export function highestGaugeFor(
  company: PlanCompanyId,
  planRates: readonly PlanRateEntry[] | null | undefined,
): { entry: PlanRateEntry; gauge: PlanRateGauge } | null {
  const entry = planRates?.find((p) => p.id === company);
  if (!entry || !entry.gauges.length) return null;
  let best = entry.gauges[0]!;
  for (const g of entry.gauges) {
    if (g.usedPercent > best.usedPercent) best = g;
  }
  return { entry, gauge: best };
}

export function quotaScoreOf(profile: Pick<Profile, "engine" | "model" | "name">, planRates: readonly PlanRateEntry[] | null | undefined): number {
  const company = profileCompany(profile);
  if (!company) return 15; // Separate pool (Copilot, Kiro, OpenCode, Local) -> healthy headroom
  const hit = highestGaugeFor(company, planRates);
  return hit ? hit.gauge.usedPercent : 35;
}

export function findAvailableAlternative(
  profiles: readonly Profile[],
  excludeProfileId: string | null,
  planRates: readonly PlanRateEntry[] | null | undefined,
  threshold = 95,
): Profile | null {
  const candidates = profiles
    .filter((p) => p.id !== excludeProfileId)
    .map((p) => ({ profile: p, score: quotaScoreOf(p, planRates) }))
    .filter((x) => x.score < threshold)
    .sort((a, b) => a.score - b.score);
  return candidates[0]?.profile ?? null;
}

function tokenize(text: string): string[] {
  return [...new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !STOP_WORDS.has(w)),
  )];
}

function matchByOrgRole(
  text: string,
  profiles: readonly Profile[],
  org: OrgState | null | undefined,
): { profile: Profile; score: number; matchedTerms: string[] } | null {
  const words = tokenize(text);
  if (!words.length) return null;
  let best: { profile: Profile; score: number; matchedTerms: string[] } | null = null;
  for (const p of profiles) {
    const role = org?.roles?.[p.id];
    const haystack = [p.section, p.title, p.description, role?.does, role?.accepts]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (!haystack.trim()) continue;
    const matchedTerms: string[] = [];
    let score = 0;
    const dept = (p.section ?? "").trim().toLowerCase();
    for (const w of words) {
      if (dept && dept.includes(w)) {
        score += 2;
        matchedTerms.push(w);
      } else if (haystack.includes(w)) {
        score += 1;
        matchedTerms.push(w);
      }
    }
    if (score >= 2 && (!best || score > best.score)) {
      best = { profile: p, score, matchedTerms: matchedTerms.slice(0, 3) };
    }
  }
  return best;
}

/** Upgrades routeAsk with Pinned-target overrides, org role/department matching, and live plan-rate awareness. */
export function smartRouteAsk(input: {
  text: string;
  profiles: readonly Profile[];
  chief: string | null;
  lastCode: { cwd: string | null; profileId: string | null };
  org?: OrgState | null;
  planRates?: readonly PlanRateEntry[] | null;
  pinnedIds?: readonly string[];
  speeds?: Readonly<Record<string, AgentSpeed>> | null;
}): SmartRouteResult {
  const { text, profiles, chief, lastCode, org, planRates, pinnedIds = [], speeds } = input;
  const pinnedTargets = pinnedIds
    .map((id) => profiles.find((p) => p.id === id))
    .filter((p): p is Profile => Boolean(p));

  if (pinnedTargets.length > 0) {
    const lead = pinnedTargets[0]!;
    const route: Route = {
      to: "agent",
      profileId: lead.id,
      why: pinnedTargets.length === 1
        ? `Pinned target · ${lead.name}`
        : `Pinned targets (${pinnedTargets.length} agents)`,
    };
    const company = profileCompany(lead);
    const high = company ? highestGaugeFor(company, planRates) : null;
    const quotaWarning = high && high.gauge.usedPercent >= 95
      ? {
          company: high.entry.id,
          companyName: high.entry.name,
          usedPercent: Math.round(high.gauge.usedPercent),
          gaugeLabel: high.gauge.label,
          suggestedProfile: findAvailableAlternative(profiles, lead.id, planRates),
        }
      : null;
    return { route, roleMatch: null, quotaWarning, pinnedTargets };
  }

  let route = routeAsk(text, profiles, chief, lastCode);
  let roleMatch: SmartRouteResult["roleMatch"] = null;

  // Apply role/department matching unless the user explicitly @-named an agent or asked the Chats room.
  const explicitlyNamed = route.to === "agent" && route.why.startsWith("You named ");
  if (!explicitlyNamed && route.to !== "chats") {
    const hit = matchByOrgRole(text, profiles, org);
    if (hit) {
      roleMatch = { profileId: hit.profile.id, name: hit.profile.name, matchedTerms: hit.matchedTerms };
      if (route.to === "code") {
        route = {
          to: "code",
          cwd: route.cwd,
          profileId: hit.profile.id,
          why: route.cwd
            ? `Code (${folderName(route.cwd)}) · role match: ${hit.profile.name}`
            : `Code · role match: ${hit.profile.name}`,
        };
      } else {
        route = {
          to: "agent",
          profileId: hit.profile.id,
          why: `Role match · ${hit.profile.name} (${hit.matchedTerms.join(", ")})`,
        };
      }
    }
  }

  if (!explicitlyNamed && !roleMatch && chief) {
    const chiefName = profiles.find((p) => p.id === chief)?.name ?? "Your Chief";
    if (route.to === "agent" && route.profileId === chief) {
      const faster = fasterThan(chief, profiles, speeds);
      if (faster) route = { to: "agent", profileId: faster.profile.id, why: `${chiefName} is ${faster.own.failed * 2 > faster.own.n ? "failing" : "slow"} lately (${seconds(faster.own.doneMs)}), so ${faster.profile.name} takes it (${seconds(faster.speed.doneMs)}). @${chiefName} to send it there anyway` };
    } else if (route.to === "code" && !route.profileId) {
      const faster = fasterThan(chief, profiles, speeds);
      if (faster) route = { ...route, profileId: faster.profile.id, why: `${route.why} · ${faster.profile.name}, faster than ${chiefName} lately` };
    }
  }

  // Quota check on the chosen target profile (for both agent and code routes).
  const targetId = route.to === "agent"
    ? route.profileId
    : route.to === "code"
      ? (route.profileId ?? chief ?? profiles[0]?.id ?? null)
      : null;
  const targetProfile = targetId ? profiles.find((p) => p.id === targetId) ?? null : null;
  let quotaWarning: SmartRouteResult["quotaWarning"] = null;
  if (targetProfile) {
    const company = profileCompany(targetProfile);
    const high = company ? highestGaugeFor(company, planRates) : null;
    if (high && high.gauge.usedPercent >= 95) {
      quotaWarning = {
        company: high.entry.id,
        companyName: high.entry.name,
        usedPercent: Math.round(high.gauge.usedPercent),
        gaugeLabel: high.gauge.label,
        suggestedProfile: findAvailableAlternative(profiles, targetProfile.id, planRates),
      };
    }
  }

  return { route, roleMatch, quotaWarning, pinnedTargets: [] };
}

/** Breaks one high-level goal into 2-4 editable parallel tracks assigned across available agents (zero token burn). */
export function proposeMissionSplit(input: {
  goal: string;
  profiles: readonly Profile[];
  chief: string | null;
  org?: OrgState | null;
  planRates?: readonly PlanRateEntry[] | null;
  pinnedIds?: readonly string[];
}): MissionTrack[] {
  const goal = input.goal.trim();
  if (!goal || !input.profiles.length) return [];

  const pinned = (input.pinnedIds ?? [])
    .map((id) => input.profiles.find((p) => p.id === id))
    .filter((p): p is Profile => Boolean(p));

  // Prefer pinned agents first, then agents with quota headroom.
  const ranked = [...input.profiles].sort((a, b) => {
    const pa = pinned.some((p) => p.id === a.id) ? 0 : 1;
    const pb = pinned.some((p) => p.id === b.id) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return quotaScoreOf(a, input.planRates) - quotaScoreOf(b, input.planRates);
  });

  const pickFor = (keywords: string, fallbackIdx: number, used: Set<string>): Profile => {
    const byRole = matchByOrgRole(keywords, ranked, input.org);
    if (byRole && !used.has(byRole.profile.id)) {
      used.add(byRole.profile.id);
      return byRole.profile;
    }
    const fresh = ranked.find((p) => !used.has(p.id));
    if (fresh) {
      used.add(fresh.id);
      return fresh;
    }
    return ranked[fallbackIdx % ranked.length]!;
  };

  const isCode = CODE_HINT.test(goal);
  const shortTitle = titleFrom(goal);
  const used = new Set<string>();

  if (isCode) {
    const scout = pickFor("research architecture explore audit context", 0, used);
    const builder = pickFor(`implement build code feature ${goal}`, 1, used);
    const verifier = pickFor("test verify review security qa regression", 2, used);

    const tracks: MissionTrack[] = [
      {
        id: "track-1",
        role: "Research & Scope",
        title: `Scope · ${shortTitle}`,
        profileId: scout.id,
        to: "agent",
        prompt: `Goal: ${goal}\n\nYour track (Research & Scope): Inspect the relevant files, constraints, and edge cases. Produce a crisp checklist of files to change and risks to avoid. Do not edit files.`,
      },
      {
        id: "track-2",
        role: "Build & Implement",
        title: `Build · ${shortTitle}`,
        profileId: builder.id,
        to: "code",
        prompt: `Goal: ${goal}\n\nYour track (Build & Implement): Implement the core changes cleanly in small steps, keeping existing behavior intact and documenting what changed.`,
      },
      {
        id: "track-3",
        role: "Tests & Review",
        title: `Verify · ${shortTitle}`,
        profileId: verifier.id,
        to: "code",
        prompt: `Goal: ${goal}\n\nYour track (Tests & Review): Write focused unit/integration tests, run the verification checks, and audit for security, edge cases, or regressions.`,
      },
    ];

    if (/\b(doc|docs|readme|security|audit|deploy|release|ui|design)\b/i.test(goal) && ranked.length >= 4) {
      const polish = pickFor("security docs ui design deploy", 3, used);
      tracks.push({
        id: "track-4",
        role: "Audit & Polish",
        title: `Polish · ${shortTitle}`,
        profileId: polish.id,
        to: "agent",
        prompt: `Goal: ${goal}\n\nYour track (Audit & Polish): Review UX/docs/security implications and provide a final launch checklist.`,
      });
    }
    return tracks;
  }

  const analyst = pickFor(`research analysis strategy ${goal}`, 0, used);
  const drafter = pickFor(`write draft plan synthesis ${goal}`, 1, used);
  const critic = pickFor("review critique risks edge cases", 2, used);

  return [
    {
      id: "track-1",
      role: "Research",
      title: `Research · ${shortTitle}`,
      profileId: analyst.id,
      to: "agent",
      prompt: `Goal: ${goal}\n\nYour track (Research): Gather key facts, constraints, options, and trade-offs with concrete evidence.`,
    },
    {
      id: "track-2",
      role: "Draft Plan",
      title: `Draft · ${shortTitle}`,
      profileId: drafter.id,
      to: "agent",
      prompt: `Goal: ${goal}\n\nYour track (Draft Plan): Turn this goal into a clear, actionable deliverable or execution plan.`,
    },
    {
      id: "track-3",
      role: "Stress-Test",
      title: `Review · ${shortTitle}`,
      profileId: critic.id,
      to: "agent",
      prompt: `Goal: ${goal}\n\nYour track (Stress-Test): Identify blind spots, failure modes, and what could go wrong. Propose concrete mitigations.`,
    },
  ];
}

/** Builds zero-token-burn proactive alerts from live plan rates, sessions, and local ai-memory handoffs. */
export function buildBrainRadar(input: {
  planRates?: readonly PlanRateEntry[] | null;
  sessions: readonly Session[];
  profiles: readonly Profile[];
  memoryStatus?: MemoryStatus | null;
}): RadarItem[] {
  const items: RadarItem[] = [];

  // 1. Saturated plan gauges (>= 95%)
  for (const company of input.planRates ?? []) {
    if (!company.gauges.length) continue;
    const peak = company.gauges.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
    if (peak.usedPercent < 95) continue;
    const alt = findAvailableAlternative(
      input.profiles,
      input.profiles.find((p) => profileCompany(p) === company.id)?.id ?? null,
      input.planRates,
    );
    items.push({
      id: `quota-${company.id}`,
      tone: "amber",
      badge: "Quota",
      detail: `${company.name} ${peak.label.toLowerCase()} at ${Math.round(peak.usedPercent)}%`,
      actionLabel: alt ? `Pin ${displayName(alt.name)}` : "Manage AI",
      action: alt
        ? { kind: "pin-profile", profileId: alt.id, label: alt.name }
        : { kind: "open-settings", page: "ai" },
    });
  }

  // 2. Open cross-agent ai-memory handoffs
  const handoffs = input.memoryStatus?.running ? input.memoryStatus.handoffs : [];
  if (handoffs.length > 0) {
    const first = handoffs[0]!;
    const countLabel = handoffs.length === 1 ? "1 open handoff" : `${handoffs.length} open handoffs`;
    items.push({
      id: `handoff-${first.id}`,
      tone: "info",
      badge: "ai-memory",
      detail: `${countLabel} · from ${first.fromAgent || "agent"}`,
      actionLabel: "Resume",
      action: { kind: "accept-handoff", handoffId: first.id, summary: first.summary, fromAgent: first.fromAgent },
    });
  }

  // 3. Failed sessions
  const failed = input.sessions.find((s) => s.state === "failed");
  if (failed) {
    items.push({
      id: `failed-${failed.threadId}`,
      tone: "alert",
      badge: "Failed",
      detail: failed.title,
      actionLabel: "Inspect",
      action: { kind: "open-thread", threadId: failed.threadId },
    });
  }

  // 4. Waiting on approval (only if we still have room)
  const waiting = input.sessions.find((s) => s.state === "needs-you");
  if (waiting && items.length < 4) {
    const agent = input.profiles.find((p) => p.id === waiting.profileId)?.name ?? "Agent";
    items.push({
      id: `needs-${waiting.threadId}`,
      tone: "alert",
      badge: "Approval",
      detail: `${agent} · ${waiting.title}`,
      actionLabel: "Open",
      action: { kind: "open-thread", threadId: waiting.threadId },
    });
  }

  return items.slice(0, 4);
}

/** Combines live /api/team-map edges, recent chain hops, and running Crew jobs into agent-to-agent synapse arcs. */
export function deriveSynapses(input: {
  teamEdges?: readonly { sourceBotId: string; targetBotId: string; threadId?: string }[];
  chain?: readonly ChainEntry[];
  crewJobs?: readonly Job[];
  now?: number;
  windowMs?: number;
}): SynapseEdge[] {
  const now = input.now ?? Date.now();
  const windowMs = input.windowMs ?? 20 * 60_000;
  const byPair = new Map<string, SynapseEdge>();

  const put = (edge: SynapseEdge) => {
    if (!edge.from || !edge.to || edge.from === edge.to) return;
    const key = `${edge.from}->${edge.to}`;
    const prev = byPair.get(key);
    if (!prev || edge.at >= prev.at) byPair.set(key, edge);
  };

  for (const e of input.teamEdges ?? []) {
    put({
      id: `team:${e.sourceBotId}->${e.targetBotId}`,
      from: e.sourceBotId,
      to: e.targetBotId,
      kind: "handoff",
      label: "Live handoff",
      at: now,
    });
  }

  for (const c of input.chain ?? []) {
    if (now - c.at > windowMs) continue;
    put({
      id: `chain:${c.id}`,
      from: c.from,
      to: c.to,
      kind: c.kind === "answer" ? "answer" : c.kind === "ask" ? "ask" : "handoff",
      label: c.note ? c.note.slice(0, 48) : c.kind,
      at: c.at,
    });
  }

  for (const job of input.crewJobs ?? []) {
    if (job.state !== "working" && job.state !== "planning" && job.state !== "merging") continue;
    for (const part of job.parts) {
      if (part.state === "writing" || part.state === "revising") {
        put({
          id: `crew:${job.id}:${part.id}:lead`,
          from: job.lead,
          to: part.writer,
          kind: "crew",
          label: `Crew · ${part.title}`,
          at: now,
        });
      } else if (part.state === "reviewing") {
        put({
          id: `crew:${job.id}:${part.id}:review`,
          from: part.writer,
          to: part.reviewer,
          kind: "crew",
          label: `Review · ${part.title}`,
          at: now,
        });
      }
    }
  }

  return [...byPair.values()];
}
