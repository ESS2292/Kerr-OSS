export type GoalCheckStatus = "pending" | "passed" | "failed" | "running";
export type GoalContractAction = "start" | "pause" | "stop";

export interface GoalCheck {
  id: string;
  label: string;
  status: GoalCheckStatus;
}

export interface GoalContract {
  id: string;
  title: string;
  goal: string;
  checks: GoalCheck[];
  maxTurns: number;
  budget: number;
  createdAt: number;
  threadId?: string;
  /** Server-run verification command. Empty: no gate. */
  gateCommand?: string;
  /** Files or directories hashed when the gate is created. */
  freezePaths?: string[];
}

export type GoalCheckInput = string | {
  id?: string;
  label: string;
  status?: GoalCheckStatus;
};

export interface GoalContractInput {
  id?: string;
  title: string;
  goal: string;
  checks?: readonly GoalCheckInput[] | string;
  maxTurns?: number;
  budget?: number;
  createdAt?: number;
  threadId?: string;
  gateCommand?: string;
  freezePaths?: readonly string[];
}

export const GOAL_CONTRACTS_KEY = "kerr.goalContracts.v1";
export const GOAL_CONTRACTS_STORAGE_KEY = GOAL_CONTRACTS_KEY;
export const MAX_GOAL_CONTRACTS = 20;
export const GOAL_PROMPT_CHAR_LIMIT = 6000;

const DEFAULT_MAX_TURNS = 8;
const STATUSES: readonly GoalCheckStatus[] = ["pending", "passed", "failed", "running"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isCheckStatus(value: unknown): value is GoalCheckStatus {
  return typeof value === "string" && (STATUSES as readonly string[]).includes(value);
}

function storage(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function normalizeChecks(input: GoalContractInput["checks"]): GoalCheck[] {
  const source = typeof input === "string" ? input.split(/\r?\n/) : input ?? [];
  const checks: GoalCheck[] = [];
  const usedIds = new Set<string>();

  for (const [index, entry] of source.entries()) {
    const label = typeof entry === "string"
      ? entry.trim()
      : isRecord(entry) && typeof entry.label === "string"
        ? entry.label.trim()
        : "";
    if (!label) continue;

    const requestedId = isRecord(entry) && typeof entry.id === "string" ? entry.id.trim() : "";
    const baseId = requestedId || `check-${index + 1}`;
    let id = baseId;
    for (let suffix = 2; usedIds.has(id); suffix += 1) id = `${baseId}-${suffix}`;
    usedIds.add(id);

    const status = isRecord(entry) && isCheckStatus(entry.status) ? entry.status : "pending";
    checks.push({ id, label, status });
  }

  return checks;
}

export function createGoalContract(input: GoalContractInput, now = Date.now()): GoalContract {
  const createdAt = typeof input.createdAt === "number" && Number.isFinite(input.createdAt) && input.createdAt >= 0
    ? input.createdAt
    : now;
  const id = input.id?.trim() || `goal-${createdAt.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const maxTurns = typeof input.maxTurns === "number" && Number.isFinite(input.maxTurns) && input.maxTurns >= 1
    ? Math.floor(input.maxTurns)
    : DEFAULT_MAX_TURNS;
  const budget = typeof input.budget === "number" && Number.isFinite(input.budget) && input.budget >= 0
    ? input.budget
    : 0;
  const threadId = input.threadId?.trim();
  const gateCommand = input.gateCommand?.trim();
  const freezePaths = input.freezePaths?.map((path) => path.trim()).filter(Boolean);

  const contract: GoalContract = {
    id,
    title: input.title.trim(),
    goal: input.goal.trim(),
    checks: normalizeChecks(input.checks),
    maxTurns,
    budget,
    createdAt,
  };
  if (threadId) contract.threadId = threadId;
  if (gateCommand) contract.gateCommand = gateCommand;
  if (freezePaths?.length) contract.freezePaths = freezePaths;
  return contract;
}

export function validateGoalContract(value: unknown): value is GoalContract {
  if (!isRecord(value)) return false;
  if (typeof value.id !== "string" || !value.id.trim()) return false;
  if (typeof value.title !== "string" || !value.title.trim()) return false;
  if (typeof value.goal !== "string" || !value.goal.trim()) return false;
  if (!Array.isArray(value.checks)) return false;
  if (!value.checks.every((check) => isRecord(check)
    && typeof check.id === "string" && Boolean(check.id.trim())
    && typeof check.label === "string" && Boolean(check.label.trim())
    && isCheckStatus(check.status))) return false;
  if (typeof value.maxTurns !== "number" || !Number.isInteger(value.maxTurns) || value.maxTurns < 1) return false;
  if (typeof value.budget !== "number" || !Number.isFinite(value.budget) || value.budget < 0) return false;
  if (typeof value.createdAt !== "number" || !Number.isFinite(value.createdAt) || value.createdAt < 0) return false;
  if (value.threadId !== undefined && typeof value.threadId !== "string") return false;
  if (value.gateCommand !== undefined && typeof value.gateCommand !== "string") return false;
  if (value.freezePaths !== undefined && (!Array.isArray(value.freezePaths) || !value.freezePaths.every((path) => typeof path === "string"))) return false;
  return true;
}

export function contractProgress(contract: GoalContract): number {
  if (!contract.checks.length) return 0;
  const passed = contract.checks.filter((check) => check.status === "passed").length;
  return Math.round((passed / contract.checks.length) * 100);
}

export function contractPrompt(contract: GoalContract): string {
  const checks = contract.checks.length
    ? contract.checks.map((check) => `- [${check.status}] ${check.label}`)
    : ["- No checks defined."];
  const lines = [
    `Goal: ${contract.title}`,
    contract.goal,
    "",
    "Checks:",
    ...checks,
    "",
    `Limits: at most ${contract.maxTurns} turns; budget ${contract.budget}.`,
  ];
  if (contract.threadId) lines.push(`Thread: ${contract.threadId}`);
  return lines.join("\n").slice(0, GOAL_PROMPT_CHAR_LIMIT);
}

export function updateCheck(contract: GoalContract, checkId: string, status: GoalCheckStatus): GoalContract {
  let changed = false;
  const checks = contract.checks.map((check) => {
    if (check.id !== checkId) return check;
    changed = true;
    return { ...check, status };
  });
  return changed ? { ...contract, checks } : contract;
}

export function loadGoalContracts(): GoalContract[] {
  try {
    const raw = storage()?.getItem(GOAL_CONTRACTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(validateGoalContract).slice(0, MAX_GOAL_CONTRACTS);
  } catch {
    return [];
  }
}

export function saveGoalContracts(contracts: readonly GoalContract[]): GoalContract[] {
  const saved = contracts.filter(validateGoalContract).slice(0, MAX_GOAL_CONTRACTS);
  try {
    storage()?.setItem(GOAL_CONTRACTS_KEY, JSON.stringify(saved));
  } catch {
    // Storage can be unavailable or full; the caller still receives the bounded list.
  }
  return saved;
}