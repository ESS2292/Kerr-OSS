export interface WorkLedgerEvent {
  at: number;
  phase: string;
  detail: string;
  operationId?: string;
}

export interface WorkLedgerRecord {
  botId: string;
  threadId: string;
  jobId?: string;
  projectId?: string;
  revision: number;
  goal: string;
  phase: string;
  next: string;
  rejected: string[];
  artifacts: Record<string, string>;
  events: WorkLedgerEvent[];
  updatedAt: number;
}

export type WorkLedgerPatch = Partial<Pick<WorkLedgerRecord, "goal" | "phase" | "next" | "rejected" | "artifacts">> & {
  event?: string;
  operationId?: string;
};

export const WORK_LEDGER_SNAPSHOT_CHARS = 2_000;
export const WORK_LEDGER_EVENTS = 20;
export const WORK_LEDGER_REJECTED = 10;
export const WORK_LEDGER_ARTIFACTS = 20;