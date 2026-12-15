// One Code session's usage, summed from the usage ledger: tokens by kind, cost, tool calls, models, and each turn's model,
// duration and output speed (for the Usage pane and the turn footer).
import { costSourceOf, type UsageRow } from "../usage-ledger.ts";
import type { UsageEvidenceRow } from "../../shared/usage-evidence.ts";

export type TurnUsage = { turnId: string; model: string; seconds: number; output: number; tokensPerSecond: number | null };
export type ThreadUsage = {
  input: number; output: number; cachedInput: number; cacheWrite: number; reasoning: number;
  cost: number; unpriced: number; tools: number; toolErrors: number; models: string[];
  first: string | null; last: string | null; turns: TurnUsage[];
};

export function threadEvidence(rows: readonly UsageRow[], threadId: string): UsageEvidenceRow[] {
  return rows.filter(row => row.threadId === threadId).slice().reverse()
    .sort((a, b) => b.at.localeCompare(a.at)).slice(0, 100).map(row => ({
      at: row.at,
      turnId: row.turnId,
      instanceId: row.instanceId,
      model: row.model,
      billing: row.billing ?? null,
      costUsd: typeof row.costUsd === "number" && Number.isFinite(row.costUsd) ? row.costUsd : null,
      costSource: costSourceOf(row),
      outcome: row.outcome?.status ?? null,
      usage: row.usageStatus ?? null,
      input: row.input,
      output: row.output,
    }));
}

export function summarizeThread(rows: readonly UsageRow[], threadId: string): ThreadUsage {
  const out: ThreadUsage = { input: 0, output: 0, cachedInput: 0, cacheWrite: 0, reasoning: 0, cost: 0, unpriced: 0, tools: 0, toolErrors: 0, models: [], first: null, last: null, turns: [] };
  const turns = new Map<string, TurnUsage>();
  for (const r of rows) {
    if (r.threadId !== threadId) continue;
    out.input += r.input; out.output += r.output;
    out.cachedInput += r.cachedInput ?? 0; out.cacheWrite += r.cacheWrite ?? 0; out.reasoning += r.reasoning ?? 0;
    if (r.costUsd === null) out.unpriced++; else out.cost += r.costUsd;
    out.tools += r.tools ?? 0; out.toolErrors += r.toolErrors ?? 0;
    if (r.model && !out.models.includes(r.model)) out.models.push(r.model);
    if (!out.first || r.at < out.first) out.first = r.at;
    if (!out.last || r.at > out.last) out.last = r.at;
    if (r.turnId && r.startedAt && r.endedAt) {
      const seconds = Math.max(0, (Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 1000);
      const prior = turns.get(r.turnId);
      const output = (prior?.output ?? 0) + r.output;
      const secs = Math.max(prior?.seconds ?? 0, seconds);
      turns.set(r.turnId, { turnId: r.turnId, model: r.model, seconds: secs, output, tokensPerSecond: secs > 0 ? Math.round((output / secs) * 10) / 10 : null });
    }
  }
  out.cost = Math.round(out.cost * 1e6) / 1e6;
  out.turns = [...turns.values()];
  return out;
}
