import type { TraceStatus, TraceUsageStatus } from "./usage-trace.ts";

export interface UsageEvidenceRow {
  at: string;
  turnId?: string;
  instanceId: string;
  model: string;
  billing: "subscription" | "metered" | null;
  costUsd: number | null;
  costSource: "estimated" | "reported" | null;
  outcome: TraceStatus | null;
  usage: TraceUsageStatus | null;
  input: number;
  output: number;
}
