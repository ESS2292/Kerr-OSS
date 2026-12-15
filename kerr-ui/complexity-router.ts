// Opt-in Factory-style Complexity Router + Auto-Failover for Kerr's AskBox & PhoneApp.
// Delegates directly to shared/routing.ts (identical to server /api/kerr/route) so Desktop and Mobile
// evaluate the exact same outcome history, billing constraints, quota, and latency signals.
import {
  classifyPromptComplexity,
  evaluateRoutingDecision,
  type AgentOutcomesByBot,
  type AgentTierOutcome,
  type BillingMode,
  type ComplexityTier,
  type ExcludedCandidate,
  type RoutableCandidate,
  type RoutingUncertainty,
} from "../shared/routing";
import type { AgentSpeed, PlanRateEntry } from "./brain-smart";
import type { Profile } from "./client";

export { classifyPromptComplexity, type AgentOutcomesByBot, type AgentTierOutcome, type BillingMode, type ComplexityTier, type ExcludedCandidate, type RoutingUncertainty };

export interface ComplexityRouteResult {
  tier: ComplexityTier;
  chosen: Profile;
  failover: Profile[];
  sampleSize: number;
  totalTierSamples: number;
  outcomeAdvantage: boolean;
  mode: "auto" | "suggested";
  latencyMs: number | null;
  uncertainty: RoutingUncertainty;
  suggestedLabel: string;
  excluded: ExcludedCandidate[];
  reason: string;
}

/** Enables automatic routing ONLY when opt-in is enabled AND the candidate has a measured outcome advantage. */
export function selectEffectiveAutoRoute(
  autoRoute: boolean,
  suggested: ComplexityRouteResult | null,
): ComplexityRouteResult | null {
  if (!autoRoute || !suggested || !suggested.outcomeAdvantage) return null;
  return suggested;
}

export function routeByComplexity(input: {
  text: string;
  profiles: readonly Profile[];
  speeds?: Readonly<Record<string, AgentSpeed>> | null;
  outcomes?: AgentOutcomesByBot | null;
  planRates?: readonly PlanRateEntry[] | null;
  billing?: BillingMode;
  accessByBot?: Readonly<Record<string, string>> | null;
  requiredTools?: readonly string[];
}): ComplexityRouteResult | null {
  if (input.profiles.length === 0) return null;
  const candidates = input.profiles.map((profile) => ({
    ...profile,
    access: input.accessByBot?.[profile.id] ?? (profile as Profile & { access?: string }).access,
    signedIn: (profile as Profile & { signedIn?: boolean }).signedIn,
    quotaBlocked: (profile as Profile & { quotaBlocked?: boolean }).quotaBlocked,
    overloaded: (profile as Profile & { overloaded?: boolean }).overloaded,
    tools: (profile as Profile & { tools?: readonly string[] }).tools,
  }));
  const decision = evaluateRoutingDecision({
    text: input.text,
    candidates,
    speeds: input.speeds,
    outcomes: input.outcomes,
    planRates: input.planRates,
    billing: input.billing,
    requiredTools: input.requiredTools,
  });
  if (!decision) return null;
  const byId = new Map(input.profiles.map((p) => [p.id, p]));
  const chosen = byId.get(decision.chosen.id) ?? input.profiles[0]!;
  const failover = decision.failover.map((f) => byId.get(f.id)).filter((p): p is Profile => Boolean(p));
  return {
    tier: decision.tier,
    chosen,
    failover,
    sampleSize: decision.sampleSize,
    totalTierSamples: decision.totalTierSamples,
    outcomeAdvantage: decision.outcomeAdvantage,
    mode: decision.mode,
    latencyMs: decision.latencyMs,
    uncertainty: decision.uncertainty,
    suggestedLabel: decision.suggestedLabel,
    excluded: decision.excluded,
    reason: decision.reason,
  };
}

let cachedOutcomes: { at: number; data: AgentOutcomesByBot } | null = null;
const OUTCOMES_TTL_MS = 15_000;

/** Fetches server-persisted agent outcomes shared identically across Desktop and Mobile. */
export async function fetchAgentOutcomes(force = false): Promise<AgentOutcomesByBot> {
  const now = Date.now();
  if (!force && cachedOutcomes && now - cachedOutcomes.at < OUTCOMES_TTL_MS) {
    return cachedOutcomes.data;
  }
  try {
    const res = await fetch("/api/kerr/agents/outcomes");
    if (!res.ok) return cachedOutcomes?.data ?? {};
    const body = (await res.json()) as { outcomes?: AgentOutcomesByBot };
    const data = body.outcomes && typeof body.outcomes === "object" ? body.outcomes : {};
    cachedOutcomes = { at: now, data };
    return data;
  } catch {
    return cachedOutcomes?.data ?? {};
  }
}

export function clearCachedAgentOutcomes(): void {
  cachedOutcomes = null;
}

/** Records a completed or corrected routing outcome back to the server ledger. */
export async function reportAgentOutcome(input: {
  botId: string;
  tier: ComplexityTier;
  ok: boolean;
  corrected?: boolean;
  reopened?: boolean;
  attemptId?: string;
}): Promise<AgentOutcomesByBot | null> {
  try {
    const res = await fetch("/api/kerr/agents/outcomes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { outcomes?: AgentOutcomesByBot };
    if (body.outcomes) {
      cachedOutcomes = { at: Date.now(), data: body.outcomes };
      return body.outcomes;
    }
    return null;
  } catch {
    return null;
  }
}

/** Queries the unified server decision endpoint (/api/kerr/route) shared by Desktop and Mobile. */
export async function requestServerRoute(input: {
  text: string;
  profiles: readonly Profile[];
  speeds?: Readonly<Record<string, AgentSpeed>> | null;
  planRates?: readonly PlanRateEntry[] | null;
  requiredTools?: readonly string[];
  signal?: AbortSignal;
}): Promise<{ route: ComplexityRouteResult | null; outcomes: AgentOutcomesByBot; billing?: BillingMode } | null> {
  try {
    const res = await fetch("/api/kerr/route", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: input.text,
        speeds: input.speeds ?? undefined,
        planRates: input.planRates ?? undefined,
        requiredTools: input.requiredTools ?? undefined,
      }),
      signal: input.signal,
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      decision: {
        tier: ComplexityTier;
        chosen: RoutableCandidate;
        failover: RoutableCandidate[];
        sampleSize: number;
        totalTierSamples: number;
        outcomeAdvantage: boolean;
        mode?: "auto" | "suggested";
        latencyMs?: number | null;
        uncertainty?: RoutingUncertainty;
        suggestedLabel: string;
        excluded: ExcludedCandidate[];
        reason: string;
      } | null;
      outcomes?: AgentOutcomesByBot;
      billing?: BillingMode;
    };
    const outcomes = body.outcomes ?? {};
    cachedOutcomes = { at: Date.now(), data: outcomes };
    if (!body.decision) return { route: null, outcomes, billing: body.billing };
    const byId = new Map(input.profiles.map((p) => [p.id, p]));
    const chosen = byId.get(body.decision.chosen.id);
    if (!chosen) return { route: null, outcomes, billing: body.billing };
    const failover = body.decision.failover.map((f) => byId.get(f.id)).filter((p): p is Profile => Boolean(p));
    return {
      route: {
        tier: body.decision.tier,
        chosen,
        failover,
        sampleSize: body.decision.sampleSize,
        totalTierSamples: body.decision.totalTierSamples,
        outcomeAdvantage: body.decision.outcomeAdvantage,
        mode: body.decision.mode ?? (body.decision.outcomeAdvantage ? "auto" : "suggested"),
        latencyMs: body.decision.latencyMs ?? null,
        uncertainty: body.decision.uncertainty ?? (body.decision.sampleSize < 2 ? "high" : body.decision.sampleSize < 5 ? "medium" : "low"),
        suggestedLabel: body.decision.suggestedLabel,
        excluded: body.decision.excluded ?? [],
        reason: body.decision.reason,
      },
      outcomes,
      billing: body.billing,
    };
  } catch {
    return null;
  }
}

const SAFE_PRE_START_STATUSES = new Set([404]);
const SAFE_PRE_START_CODES = new Set(["not_started", "quota_blocked", "bot_unavailable", "model_unavailable", "no_such_bot"]);

/**
 * Returns true ONLY when the failure explicitly proves the host rejected the request BEFORE starting work.
 * Bare HTTP 502/503/504, timeouts, and dropped responses are uncertain and MUST reconcile first before any failover.
 */
export function isSafePreStartFailure(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as {
    status?: number;
    notStarted?: boolean;
    confirmedNotStarted?: boolean;
    code?: string;
    body?: { notStarted?: boolean; confirmedNotStarted?: boolean; code?: string };
  };
  if (e.notStarted === true || e.confirmedNotStarted === true) return true;
  if (e.body?.notStarted === true || e.body?.confirmedNotStarted === true) return true;
  if (typeof e.code === "string" && SAFE_PRE_START_CODES.has(e.code)) return true;
  if (typeof e.body?.code === "string" && SAFE_PRE_START_CODES.has(e.body.code)) return true;
  if (typeof e.status === "number" && SAFE_PRE_START_STATUSES.has(e.status)) return true;
  return false;
}

export interface FailoverReconcileResult {
  accepted: boolean;
  confirmedNotStarted?: boolean;
  receiptId?: string;
  threadId?: string;
}

export interface FailoverOutcome {
  deliveredTo: Profile;
  failedOverFrom: Profile | null;
  attempted: Profile[];
  operationId?: string;
  reconciled?: boolean;
  receiptId?: string;
}

export async function sendWithFailover(input: {
  primary: Profile;
  failover: readonly Profile[];
  operationId?: string;
  attempt: (profile: Profile, reason?: string) => Promise<void>;
  reconcile?: (profile: Profile, operationId: string) => Promise<FailoverReconcileResult | null>;
}): Promise<FailoverOutcome> {
  const opId = input.operationId ?? `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const attempted: Profile[] = [input.primary];
  try {
    await input.attempt(input.primary);
    return { deliveredTo: input.primary, failedOverFrom: null, attempted, operationId: opId };
  } catch (primaryErr) {
    let confirmedNotStarted = isSafePreStartFailure(primaryErr);
    if (!confirmedNotStarted && input.reconcile) {
      try {
        const reconciled = await input.reconcile(input.primary, opId);
        if (reconciled?.accepted) {
          return {
            deliveredTo: input.primary,
            failedOverFrom: null,
            attempted,
            operationId: opId,
            reconciled: true,
            receiptId: reconciled.receiptId,
          };
        }
        if (reconciled?.confirmedNotStarted === true) {
          confirmedNotStarted = true;
        }
      } catch {
        // Reconcile probe failed -> status remains uncertain; do not duplicate work on backup.
      }
    }
    if (!confirmedNotStarted || input.failover.length === 0) {
      const baseErr = primaryErr instanceof Error ? primaryErr : new Error(String(primaryErr));
      throw Object.assign(baseErr, {
        attempted,
        operationId: opId,
        ...(!confirmedNotStarted ? { uncertain: true, unresolved: true } : {}),
      });
    }
    let lastErr: unknown = primaryErr;
    const primaryMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    for (const backup of input.failover) {
      attempted.push(backup);
      try {
        await input.attempt(backup, `Failover from ${input.primary.name} (${primaryMsg})`);
        return { deliveredTo: backup, failedOverFrom: input.primary, attempted, operationId: opId };
      } catch (backupErr) {
        lastErr = backupErr;
        let backupNotStarted = isSafePreStartFailure(backupErr);
        if (!backupNotStarted && input.reconcile) {
          try {
            const reconciled = await input.reconcile(backup, opId);
            if (reconciled?.accepted) {
              return {
                deliveredTo: backup,
                failedOverFrom: input.primary,
                attempted,
                operationId: opId,
                reconciled: true,
                receiptId: reconciled.receiptId,
              };
            }
            if (reconciled?.confirmedNotStarted === true) backupNotStarted = true;
          } catch {
            // Remains uncertain.
          }
        }
        if (!backupNotStarted) {
          throw Object.assign(
            new Error(`Delivery status uncertain after trying ${backup.name}: ${backupErr instanceof Error ? backupErr.message : String(backupErr)}. Reconcile before retrying to avoid duplicate work.`),
            { attempted, operationId: opId, uncertain: true, unresolved: true },
          );
        }
      }
    }
    const triedNames = attempted.map((p) => p.name).join(", ");
    const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
    throw Object.assign(new Error(`All routed agents unavailable (${triedNames}): ${msg}`), { attempted, operationId: opId });
  }
}
