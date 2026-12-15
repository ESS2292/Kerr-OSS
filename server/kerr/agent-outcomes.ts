// Server-persisted Agent Outcome Ledger (Upgrade 4.2): records per-agent, per-tier job outcomes
// (successes, failures, corrections, reopenings) once per attemptId so replayed events never double-count.
import { join } from "node:path";
import { readJsonSafe, writeAtomicJson } from "./atomic-json.ts";

export type OutcomeTier = "routine" | "coding" | "deep";

export interface TierOutcomeStats {
  successes: number;
  failures: number;
  corrections: number;
  reopenings?: number;
  lastUsedAt: number;
}

export type AgentOutcomeMap = Record<string, Partial<Record<OutcomeTier, TierOutcomeStats>>>;

const TIERS = new Set<OutcomeTier>(["routine", "coding", "deep"]);
const outcomesFile = (dir: string) => join(dir, "kerr", "agent-outcomes.json");
const attemptsFile = (dir: string) => join(dir, "kerr", "agent-outcome-attempts.json");
const MAX_ATTEMPTS = 2_000;

export function readAgentOutcomes(dir: string): AgentOutcomeMap {
  const raw = readJsonSafe<unknown>(outcomesFile(dir), {});
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as AgentOutcomeMap) : {};
}

function readRecordedAttempts(dir: string): Record<string, number> {
  const raw = readJsonSafe<unknown>(attemptsFile(dir), {});
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, number>) : {};
}

export function recordAgentOutcome(
  dir: string,
  input: unknown,
  now = Date.now(),
): { ok: true; outcomes: AgentOutcomeMap; duplicate?: boolean } | { ok: false; error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "outcome must be a JSON object" };
  }
  const b = input as Record<string, unknown>;
  const botId = typeof b.botId === "string" ? b.botId.trim() : "";
  if (!botId) return { ok: false, error: "botId is required" };
  const tier = typeof b.tier === "string" && TIERS.has(b.tier as OutcomeTier) ? (b.tier as OutcomeTier) : null;
  if (!tier) return { ok: false, error: "tier must be routine, coding, or deep" };
  if (typeof b.ok !== "boolean") return { ok: false, error: "ok boolean is required" };
  const corrected = b.corrected === true;
  const reopened = b.reopened === true;
  const attemptId = typeof b.attemptId === "string" && b.attemptId.trim()
    ? b.attemptId.trim().slice(0, 160)
    : typeof b.operationId === "string" && b.operationId.trim()
      ? b.operationId.trim().slice(0, 160)
      : undefined;

  const all = readAgentOutcomes(dir);
  if (attemptId) {
    const dedupeKey = `${botId}:${tier}:${attemptId}:${corrected ? "corr" : reopened ? "reopen" : "term"}`;
    const seen = readRecordedAttempts(dir);
    if (seen[dedupeKey]) {
      return { ok: true, outcomes: all, duplicate: true };
    }
    seen[dedupeKey] = now;
    const keys = Object.keys(seen);
    if (keys.length > MAX_ATTEMPTS) {
      keys.sort((a, bKey) => (seen[a] ?? 0) - (seen[bKey] ?? 0));
      for (const old of keys.slice(0, keys.length - MAX_ATTEMPTS)) delete seen[old];
    }
    writeAtomicJson(attemptsFile(dir), seen);
  }

  const agent = { ...all[botId] };
  const prev = agent[tier] ?? { successes: 0, failures: 0, corrections: 0, reopenings: 0, lastUsedAt: 0 };
  agent[tier] = {
    successes: prev.successes + (b.ok ? 1 : 0),
    failures: prev.failures + (b.ok ? 0 : 1),
    corrections: prev.corrections + (corrected ? 1 : 0),
    reopenings: (prev.reopenings ?? 0) + (reopened ? 1 : 0),
    lastUsedAt: now,
  };
  const next: AgentOutcomeMap = { ...all, [botId]: agent };
  writeAtomicJson(outcomesFile(dir), next);
  return { ok: true, outcomes: next };
}
