// Atomic shared budget reservation ledger for parent-child work trees.
// Reserves spend, turns, retry allowance, depth, and deadline in one transaction before dispatch,
// settles each accepted operation once, releases unused reservations, displays missing usage as "unknown",
// and holds further metered work whenever remaining allowance cannot be established.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { readJsonSafe, writeAtomicJson } from "./atomic-json.ts";

export interface BudgetReservation {
  id: string;
  parentId: string;
  childId: string;
  operationId: string;
  reservedUsd: number;
  reservedTurns: number;
  reservedRetries: number;
  depth: number;
  deadlineAt: number | null;
  status: "reserved" | "settled" | "released";
  createdAt: number;
  settledAt?: number;
  releasedAt?: number;
  actualUsd?: number | null;
  actualTurns?: number;
  actualRetries?: number;
}

export interface SettledBudgetOp {
  operationId: string;
  reservationId: string;
  actualUsd: number | null;
  actualTurns: number;
  actualRetries: number;
  usageKnown: boolean;
  settledAt: number;
}

export interface BudgetAccount {
  parentId: string;
  metered: boolean;
  limitUsd: number | null;
  spentUsd: number | null;
  usageStatus: "known" | "unknown";
  missingUsageCount: number;
  maxTurns: number;
  usedTurns: number;
  maxRetries: number;
  usedRetries: number;
  maxDepth: number;
  deadlineAt: number | null;
  reservations: Record<string, BudgetReservation>;
  settledOperations: Record<string, SettledBudgetOp>;
  updatedAt: number;
}

interface BudgetFile {
  version: 1;
  accounts: Record<string, BudgetAccount>;
}

export interface InitBudgetInput {
  parentId: string;
  metered?: boolean;
  limitUsd?: number | null;
  maxTurns: number;
  maxRetries?: number;
  maxDepth?: number;
  deadlineAt?: number | null;
}

export interface ReserveBudgetInput {
  parentId: string;
  childId: string;
  operationId: string;
  spendUsd: number;
  turns: number;
  retries?: number;
  depth: number;
  deadlineAt?: number | null;
}

export type ReserveBudgetResult =
  | { ok: true; reservation: BudgetReservation; remaining: BudgetSummary }
  | {
      ok: false;
      code:
        | "not_found"
        | "allowance_unknown"
        | "budget_exceeded"
        | "turns_exceeded"
        | "retries_exceeded"
        | "depth_exceeded"
        | "deadline_exceeded"
        | "invalid_request";
      error: string;
    };

export interface SettleBudgetInput {
  parentId: string;
  reservationId: string;
  operationId: string;
  actualSpendUsd: number | null;
  actualTurns: number;
  actualRetries?: number;
  usageKnown?: boolean;
}

export interface BudgetSummary {
  parentId: string;
  metered: boolean;
  usageStatus: "known" | "unknown";
  displaySpend: string;
  displayRemainingUsd: string;
  spentUsd: number | null;
  reservedUsd: number;
  remainingUsd: number | null;
  usedTurns: number;
  reservedTurns: number;
  remainingTurns: number;
  usedRetries: number;
  reservedRetries: number;
  remainingRetries: number;
  maxDepth: number;
  deadlineAt: number | null;
  heldForUnknownUsage: boolean;
}

export interface BudgetStore {
  initAccount(input: InitBudgetInput): BudgetAccount;
  getAccount(parentId: string): BudgetAccount | null;
  summarize(parentId: string): BudgetSummary | null;
  reserve(input: ReserveBudgetInput, now?: number): ReserveBudgetResult;
  settle(input: SettleBudgetInput, now?: number): { ok: true; account: BudgetAccount; summary: BudgetSummary; duplicate?: boolean } | { ok: false; error: string };
  release(parentId: string, reservationId: string, now?: number): { ok: true; account: BudgetAccount; summary: BudgetSummary } | { ok: false; error: string };
  markUsageUnknown(parentId: string, reason?: string): BudgetSummary | null;
}

function roundUsd(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

export function formatBudgetSpend(value: number | null | undefined, status: "known" | "unknown" = "known"): string {
  if (status === "unknown" || typeof value !== "number" || !Number.isFinite(value)) return "unknown";
  return `$${value.toFixed(4)}`;
}

function activeTotals(account: BudgetAccount): { usd: number; turns: number; retries: number } {
  let usd = 0;
  let turns = 0;
  let retries = 0;
  for (const res of Object.values(account.reservations)) {
    if (res.status !== "reserved") continue;
    usd += res.reservedUsd;
    turns += res.reservedTurns;
    retries += res.reservedRetries;
  }
  return { usd: roundUsd(usd), turns, retries };
}

function buildSummary(account: BudgetAccount): BudgetSummary {
  const active = activeTotals(account);
  const unknown = account.usageStatus === "unknown" || account.spentUsd === null;
  const remainingUsd = unknown || account.limitUsd === null
    ? null
    : roundUsd(Math.max(0, account.limitUsd - account.spentUsd! - active.usd));
  return {
    parentId: account.parentId,
    metered: account.metered,
    usageStatus: unknown ? "unknown" : "known",
    displaySpend: formatBudgetSpend(account.spentUsd, unknown ? "unknown" : "known"),
    displayRemainingUsd: formatBudgetSpend(remainingUsd, unknown || account.limitUsd === null ? "unknown" : "known"),
    spentUsd: unknown ? null : account.spentUsd,
    reservedUsd: active.usd,
    remainingUsd,
    usedTurns: account.usedTurns,
    reservedTurns: active.turns,
    remainingTurns: Math.max(0, account.maxTurns - account.usedTurns - active.turns),
    usedRetries: account.usedRetries,
    reservedRetries: active.retries,
    remainingRetries: Math.max(0, account.maxRetries - account.usedRetries - active.retries),
    maxDepth: account.maxDepth,
    deadlineAt: account.deadlineAt,
    heldForUnknownUsage: account.metered && (unknown || account.limitUsd === null),
  };
}

export function createBudgetStore(dataDir: string, nowFn: () => number = Date.now): BudgetStore {
  const filePath = join(dataDir, "kerr", "budget-reservations.json");
  const initial = readJsonSafe<Partial<BudgetFile>>(filePath, { version: 1, accounts: {} });
  const accounts: Record<string, BudgetAccount> = initial.accounts && typeof initial.accounts === "object"
    ? structuredClone(initial.accounts)
    : {};

  function save(): void {
    writeAtomicJson(filePath, { version: 1, accounts } satisfies BudgetFile);
  }

  return {
    initAccount(input) {
      const existing = accounts[input.parentId];
      if (existing) return structuredClone(existing);
      const metered = input.metered !== false;
      const limitUsd = typeof input.limitUsd === "number" && Number.isFinite(input.limitUsd) && input.limitUsd >= 0
        ? roundUsd(input.limitUsd)
        : null;
      const account: BudgetAccount = {
        parentId: input.parentId,
        metered,
        limitUsd,
        spentUsd: metered && limitUsd === null ? null : 0,
        usageStatus: metered && limitUsd === null ? "unknown" : "known",
        missingUsageCount: 0,
        maxTurns: Math.max(0, Math.floor(input.maxTurns)),
        usedTurns: 0,
        maxRetries: Math.max(0, Math.floor(input.maxRetries ?? 0)),
        usedRetries: 0,
        maxDepth: Math.max(1, Math.floor(input.maxDepth ?? 3)),
        deadlineAt: typeof input.deadlineAt === "number" && Number.isFinite(input.deadlineAt) ? input.deadlineAt : null,
        reservations: {},
        settledOperations: {},
        updatedAt: nowFn(),
      };
      accounts[input.parentId] = account;
      save();
      return structuredClone(account);
    },

    getAccount(parentId) {
      const acc = accounts[parentId];
      return acc ? structuredClone(acc) : null;
    },

    summarize(parentId) {
      const acc = accounts[parentId];
      return acc ? buildSummary(acc) : null;
    },

    reserve(input, now = nowFn()) {
      const acc = accounts[input.parentId];
      if (!acc) return { ok: false, code: "not_found", error: `No budget account for ${input.parentId}.` };
      if (!input.operationId.trim() || input.spendUsd < 0 || input.turns < 0 || (input.retries ?? 0) < 0 || input.depth < 1) {
        return { ok: false, code: "invalid_request", error: "Invalid budget reservation parameters." };
      }

      // Idempotent by operationId: return existing active reservation if already reserved for this operation.
      const existingByOp = Object.values(acc.reservations).find((r) => r.operationId === input.operationId);
      if (existingByOp && existingByOp.status === "reserved") {
        return { ok: true, reservation: structuredClone(existingByOp), remaining: buildSummary(acc) };
      }

      // Hold metered work whenever remaining allowance cannot be established.
      if (acc.metered && (acc.usageStatus === "unknown" || acc.spentUsd === null || acc.limitUsd === null)) {
        return {
          ok: false,
          code: "allowance_unknown",
          error: "Further metered work is held because the remaining allowance is unknown.",
        };
      }

      if (input.depth > acc.maxDepth) {
        return { ok: false, code: "depth_exceeded", error: `Depth ${input.depth} exceeds parent max depth ${acc.maxDepth}.` };
      }
      if (acc.deadlineAt !== null && (now >= acc.deadlineAt || (typeof input.deadlineAt === "number" && input.deadlineAt > acc.deadlineAt))) {
        return { ok: false, code: "deadline_exceeded", error: "Child deadline exceeds or misses parent deadline." };
      }

      const active = activeTotals(acc);
      const reqTurns = Math.floor(input.turns);
      const reqRetries = Math.floor(input.retries ?? 0);
      const reqUsd = roundUsd(input.spendUsd);

      if (acc.usedTurns + active.turns + reqTurns > acc.maxTurns) {
        return { ok: false, code: "turns_exceeded", error: "Insufficient remaining turn budget on parent." };
      }
      if (acc.usedRetries + active.retries + reqRetries > acc.maxRetries) {
        return { ok: false, code: "retries_exceeded", error: "Insufficient remaining retry allowance on parent." };
      }
      if (acc.limitUsd !== null && (acc.spentUsd ?? 0) + active.usd + reqUsd > acc.limitUsd + 1e-9) {
        return { ok: false, code: "budget_exceeded", error: "Insufficient remaining spend budget on parent." };
      }

      const id = `rsv_${randomUUID().slice(0, 12)}`;
      const reservation: BudgetReservation = {
        id,
        parentId: input.parentId,
        childId: input.childId,
        operationId: input.operationId,
        reservedUsd: reqUsd,
        reservedTurns: reqTurns,
        reservedRetries: reqRetries,
        depth: input.depth,
        deadlineAt: input.deadlineAt ?? acc.deadlineAt,
        status: "reserved",
        createdAt: now,
      };
      acc.reservations[id] = reservation;
      acc.updatedAt = now;
      save();
      return { ok: true, reservation: structuredClone(reservation), remaining: buildSummary(acc) };
    },

    settle(input, now = nowFn()) {
      const acc = accounts[input.parentId];
      if (!acc) return { ok: false, error: `No budget account for ${input.parentId}.` };
      // Settle each accepted operation at most once.
      if (acc.settledOperations[input.operationId]) {
        return { ok: true, account: structuredClone(acc), summary: buildSummary(acc), duplicate: true };
      }
      const res = acc.reservations[input.reservationId];
      if (!res) return { ok: false, error: `No reservation ${input.reservationId}.` };
      if (res.status === "released") return { ok: false, error: `Reservation ${input.reservationId} was already released.` };

      const usageKnown = input.usageKnown !== false && typeof input.actualSpendUsd === "number" && Number.isFinite(input.actualSpendUsd) && input.actualSpendUsd >= 0;
      const actualUsd = usageKnown ? roundUsd(input.actualSpendUsd!) : null;
      const actualTurns = Math.max(0, Math.floor(input.actualTurns));
      const actualRetries = Math.max(0, Math.floor(input.actualRetries ?? 0));

      res.status = "settled";
      res.settledAt = now;
      res.actualUsd = actualUsd;
      res.actualTurns = actualTurns;
      res.actualRetries = actualRetries;

      acc.usedTurns += actualTurns;
      acc.usedRetries += actualRetries;
      if (usageKnown && acc.spentUsd !== null) {
        acc.spentUsd = roundUsd(acc.spentUsd + actualUsd!);
      } else {
        // Missing usage MUST remain unknown — never converted to 0 — and holds further metered work!
        acc.usageStatus = "unknown";
        acc.missingUsageCount += 1;
      }

      acc.settledOperations[input.operationId] = {
        operationId: input.operationId,
        reservationId: input.reservationId,
        actualUsd,
        actualTurns,
        actualRetries,
        usageKnown,
        settledAt: now,
      };
      acc.updatedAt = now;
      save();
      return { ok: true, account: structuredClone(acc), summary: buildSummary(acc) };
    },

    release(parentId, reservationId, now = nowFn()) {
      const acc = accounts[parentId];
      if (!acc) return { ok: false, error: `No budget account for ${parentId}.` };
      const res = acc.reservations[reservationId];
      if (!res) return { ok: false, error: `No reservation ${reservationId}.` };
      if (res.status === "reserved") {
        res.status = "released";
        res.releasedAt = now;
        acc.updatedAt = now;
        save();
      }
      return { ok: true, account: structuredClone(acc), summary: buildSummary(acc) };
    },

    markUsageUnknown(parentId) {
      const acc = accounts[parentId];
      if (!acc) return null;
      acc.usageStatus = "unknown";
      acc.missingUsageCount += 1;
      acc.updatedAt = nowFn();
      save();
      return buildSummary(acc);
    },
  };
}
