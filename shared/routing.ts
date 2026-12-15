// Shared outcome-based routing decision engine used identically by server (/api/kerr/route),
// desktop (AskBox), and mobile (PhoneApp). Pure TypeScript with zero Node/DOM imports.

export type ComplexityTier = "routine" | "coding" | "deep";

export interface AgentTierOutcome {
  successes: number;
  failures: number;
  corrections: number;
  reopenings?: number;
  lastUsedAt?: number;
}

export type AgentOutcomesByBot = Readonly<Record<string, Partial<Record<ComplexityTier, AgentTierOutcome>>>>;

export interface RoutingSpeedSample {
  n: number;
  firstMs: number;
  doneMs?: number;
  failed: number;
}

export interface RoutingPlanRate {
  id: string;
  name: string;
  gauges: ReadonlyArray<{ label?: string; usedPercent?: number | null }>;
}

export type BillingMode = "subscriptions-only" | "allow-metered";

export interface RoutableCandidate {
  id: string;
  name: string;
  model?: string;
  engine?: string;
  /** Provider access type: "api" (metered), "subscription" / "plan", or "local". */
  access?: "api" | "subscription" | "plan" | "local" | "free" | string;
  /** Whether the provider / bot is currently signed in and ready to run. */
  signedIn?: boolean;
  /** Approval / permission capability if known. */
  approvalMode?: string;
  /** Optional list of enabled tool names for tool-requirement filtering. */
  tools?: readonly string[];
  /** Whether this worker is currently blocked on quota until a timestamp. */
  quotaBlocked?: boolean;
  /** Whether this worker's host/local capacity is currently saturated. */
  overloaded?: boolean;
}

export interface ExcludedCandidate {
  id: string;
  name: string;
  reason: string;
}

export type RoutingUncertainty = "high" | "medium" | "low";

export interface CandidateScoreDetail<T extends RoutableCandidate = RoutableCandidate> {
  candidate: T;
  score: number;
  baseRank: number;
  outcomeDelta: number;
  latencyBonus: number;
  latencyMs: number | null;
  quotaPenalty: number;
  healthy: boolean;
  sampleSize: number;
  acceptedRate: number | null;
  corrections: number;
  reopenings: number;
  uncertainty: RoutingUncertainty;
}

export interface RoutingDecision<T extends RoutableCandidate = RoutableCandidate> {
  tier: ComplexityTier;
  chosen: T;
  failover: T[];
  sampleSize: number;
  totalTierSamples: number;
  /** True when recorded comparable outcomes support auto-routing over a blind baseline guess. */
  outcomeAdvantage: boolean;
  /** "auto" only when outcomeAdvantage is proven and no explicit named worker overrides it; otherwise "suggested". */
  mode: "auto" | "suggested";
  latencyMs: number | null;
  uncertainty: RoutingUncertainty;
  /** Human-readable suggestion pill shown beside manual choices (always displays sample size, latency & uncertainty). */
  suggestedLabel: string;
  reason: string;
  excluded: ExcludedCandidate[];
  scores: CandidateScoreDetail<T>[];
}

const DEEP_RE = /\b(?:architect(?:ure)?|refactor|migrate|migration|security audit|vulnerability|race condition|deadlock|distributed|design doc|system design|root cause|memory leak|performance audit|optimize .* across|multi[- ]file)\b/i;
const CODING_RE = /\b(?:code|bug|fix|test|vitest|pytest|tsc|typecheck|lint|build|deploy|commit|branch|diff|pr\b|endpoint|api|component|function|class|sql|regex|script|css|html|react|typescript)\b/i;

export function classifyPromptComplexity(text: string): ComplexityTier {
  const clean = text.trim();
  if (DEEP_RE.test(clean) || clean.length > 500) return "deep";
  if (CODING_RE.test(clean) || /```/.test(clean) || clean.length > 180) return "coding";
  return "routine";
}

function botRank(profile: RoutableCandidate, tier: ComplexityTier): number {
  const key = `${profile.name} ${profile.model ?? ""} ${profile.engine ?? ""}`.toLowerCase();
  if (tier === "routine") {
    if (/zen|deepseek.*free/.test(key)) return 100;
    if (/nvidia|nemotron/.test(key)) return 90;
    if (/kerr|ollama/.test(key)) return 85;
    if (/github|copilot/.test(key)) return 75;
    if (/claude|openai|google/.test(key)) return 50;
    return 40;
  }
  if (tier === "coding") {
    if (/claude|opus|sonnet/.test(key)) return 100;
    if (/openai|codex|gpt/.test(key)) return 95;
    if (/github|mai-code|copilot/.test(key)) return 88;
    if (/zen|deepseek/.test(key)) return 80;
    if (/google|gemini/.test(key)) return 78;
    return 50;
  }
  // deep
  if (/claude|opus/.test(key)) return 100;
  if (/openai|gpt-6|codex/.test(key)) return 96;
  if (/google|gemini/.test(key)) return 90;
  if (/nvidia|nemotron/.test(key)) return 75;
  return 45;
}

function isHealthy(profile: RoutableCandidate, speeds?: Readonly<Record<string, RoutingSpeedSample>> | null): boolean {
  const s = speeds?.[profile.id];
  if (!s || s.n < 2) return true;
  return s.failed * 2 <= s.n;
}

function outcomeMetrics(
  profile: RoutableCandidate,
  tier: ComplexityTier,
  outcomes?: AgentOutcomesByBot | null,
): { delta: number; sampleSize: number; acceptedRate: number | null; corrections: number; reopenings: number; uncertainty: RoutingUncertainty } {
  const rec = outcomes?.[profile.id]?.[tier];
  if (!rec) return { delta: 0, sampleSize: 0, acceptedRate: null, corrections: 0, reopenings: 0, uncertainty: "high" };
  const sampleSize = Math.max(0, (rec.successes ?? 0) + (rec.failures ?? 0));
  const corrections = Math.max(0, rec.corrections ?? 0);
  const reopenings = Math.max(0, rec.reopenings ?? 0);
  const uncertainty: RoutingUncertainty = sampleSize < 2 ? "high" : sampleSize < 5 ? "medium" : "low";
  if (sampleSize === 0) return { delta: 0, sampleSize: 0, acceptedRate: null, corrections, reopenings, uncertainty };
  const acceptedRate = (rec.successes ?? 0) / sampleSize;
  if (sampleSize < 2) {
    return { delta: 0, sampleSize, acceptedRate, corrections, reopenings, uncertainty };
  }
  const correctionPenalty = Math.min(25, corrections * 5 + reopenings * 8);
  return {
    delta: Math.round((acceptedRate - 0.5) * 40) - correctionPenalty,
    sampleSize,
    acceptedRate,
    corrections,
    reopenings,
    uncertainty,
  };
}

function quotaPenaltyFor(profile: RoutableCandidate, planRates?: readonly RoutingPlanRate[] | null): number {
  if (!planRates?.length) return 0;
  const key = `${profile.engine ?? ""} ${profile.model ?? ""} ${profile.name}`.toLowerCase();
  let worstPct = 0;
  for (const rate of planRates) {
    const company = `${rate.id} ${rate.name}`.toLowerCase();
    const matches = (company.includes("anthropic") || company.includes("claude")) ? /claude|anthropic/.test(key)
      : (company.includes("openai") || company.includes("chatgpt") || company.includes("codex")) ? /openai|codex|gpt/.test(key)
      : company.includes("google") || company.includes("gemini") ? /google|gemini/.test(key)
      : company.includes("grok") ? /grok/.test(key)
      : false;
    if (!matches) continue;
    for (const g of rate.gauges) {
      if (typeof g.usedPercent === "number" && g.usedPercent > worstPct) worstPct = g.usedPercent;
    }
  }
  if (worstPct >= 90) return 50;
  if (worstPct >= 80) return 20;
  return 0;
}

function isMetered(candidate: RoutableCandidate): boolean {
  const access = (candidate.access ?? "").toLowerCase();
  return access === "api" || access === "metered";
}

export function evaluateRoutingDecision<T extends RoutableCandidate>(input: {
  text: string;
  candidates: readonly T[];
  speeds?: Readonly<Record<string, RoutingSpeedSample>> | null;
  outcomes?: AgentOutcomesByBot | null;
  planRates?: readonly RoutingPlanRate[] | null;
  billing?: BillingMode;
  requiredTools?: readonly string[];
  requiredApproval?: string;
}): RoutingDecision<T> | null {
  if (input.candidates.length === 0) return null;
  const tier = classifyPromptComplexity(input.text);
  const excluded: ExcludedCandidate[] = [];
  const eligible: T[] = [];

  for (const candidate of input.candidates) {
    if (candidate.signedIn === false) {
      excluded.push({ id: candidate.id, name: candidate.name, reason: "Not signed in or provider unavailable" });
      continue;
    }
    if (input.billing === "subscriptions-only" && isMetered(candidate)) {
      excluded.push({ id: candidate.id, name: candidate.name, reason: "Metered API blocked under subscriptions-only billing" });
      continue;
    }
    if (candidate.quotaBlocked === true) {
      excluded.push({ id: candidate.id, name: candidate.name, reason: "Provider is currently out of quota" });
      continue;
    }
    if (candidate.overloaded === true) {
      excluded.push({ id: candidate.id, name: candidate.name, reason: "Machine capacity limit reached" });
      continue;
    }
    if (input.requiredTools?.length && candidate.tools) {
      const owned = new Set(candidate.tools.map((t) => t.toLowerCase()));
      const missing = input.requiredTools.filter((req) => !owned.has(req.toLowerCase()));
      if (missing.length > 0) {
        excluded.push({ id: candidate.id, name: candidate.name, reason: `Missing required tool(s): ${missing.join(", ")}` });
        continue;
      }
    }
    if (input.requiredApproval && candidate.approvalMode && candidate.approvalMode !== input.requiredApproval) {
      excluded.push({ id: candidate.id, name: candidate.name, reason: `Permission mode ${candidate.approvalMode} does not match ${input.requiredApproval}` });
      continue;
    }
    eligible.push(candidate);
  }

  if (eligible.length === 0) return null;

  const scores: CandidateScoreDetail<T>[] = eligible.map((candidate) => {
    const healthy = isHealthy(candidate, input.speeds);
    const speed = input.speeds?.[candidate.id];
    const latencyMs = speed && speed.n >= 1 && Number.isFinite(speed.firstMs) ? Math.round(speed.firstMs) : null;
    const latencyBonus = speed && speed.n >= 2 ? Math.max(0, 10 - Math.floor(speed.firstMs / 2000)) : 0;
    const om = outcomeMetrics(candidate, tier, input.outcomes);
    const quotaPenalty = quotaPenaltyFor(candidate, input.planRates);
    const baseRank = botRank(candidate, tier);
    const score = baseRank + latencyBonus + om.delta - quotaPenalty - (healthy ? 0 : 80);
    return {
      candidate,
      score,
      baseRank,
      outcomeDelta: om.delta,
      latencyBonus,
      latencyMs,
      quotaPenalty,
      healthy,
      sampleSize: om.sampleSize,
      acceptedRate: om.acceptedRate,
      corrections: om.corrections,
      reopenings: om.reopenings,
      uncertainty: om.uncertainty,
    };
  }).sort((a, b) => b.score - a.score);

  const explicitMention = input.text.trim().match(/^@([a-z0-9._-]+)/i)?.[1]?.toLowerCase();
  const namedScore = explicitMention
    ? scores.find((s) => s.candidate.id.toLowerCase() === explicitMention || s.candidate.name.toLowerCase().includes(explicitMention))
    : undefined;
  const top = namedScore ?? scores[0]!;
  const chosen = top.candidate;
  const failover = scores.filter((s) => s.candidate.id !== chosen.id).slice(0, 2).map((s) => s.candidate);
  const totalTierSamples = scores.reduce((sum, s) => sum + s.sampleSize, 0);
  const baselineTop = [...scores].sort((a, b) => b.baseRank - a.baseRank)[0]!;
  // Auto-routing has demonstrated outcome advantage when chosen has >= 2 comparable samples with
  // a healthy acceptance rate (>= 70%) or demonstrably outperformed the baseline pick.
  const outcomeAdvantage = !namedScore && top.sampleSize >= 2 && (
    (top.acceptedRate !== null && top.acceptedRate >= 0.7 && top.corrections + top.reopenings <= Math.floor(top.sampleSize / 2))
    || (top.candidate.id !== baselineTop.candidate.id && top.outcomeDelta > baselineTop.outcomeDelta)
  );
  const mode: "auto" | "suggested" = outcomeAdvantage ? "auto" : "suggested";

  const latencyTag = top.latencyMs !== null ? `, ${top.latencyMs}ms` : "";
  const sampleTag = top.sampleSize > 0
    ? `n=${top.sampleSize}, ${Math.round((top.acceptedRate ?? 0) * 100)}% ok${top.corrections > 0 ? `, ${top.corrections} corr` : ""}${top.reopenings > 0 ? `, ${top.reopenings} reopen` : ""}${latencyTag}, ${top.uncertainty} uncertainty`
    : `n=0, baseline${latencyTag}, high uncertainty`;
  const suggestedLabel = `Suggested: ${chosen.name} (${sampleTag})`;
  const failoverText = failover.length ? ` · failover: ${failover.map((p) => p.name).join(", ")}` : "";

  return {
    tier,
    chosen,
    failover,
    sampleSize: top.sampleSize,
    totalTierSamples,
    outcomeAdvantage,
    mode,
    latencyMs: top.latencyMs,
    uncertainty: top.uncertainty,
    suggestedLabel,
    reason: `${mode === "auto" ? "Auto" : "Suggested"} (${tier}, ${sampleTag}) → ${chosen.name}${failoverText}`,
    excluded,
    scores,
  };
}
