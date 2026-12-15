// Kerr's view of the engine room for Chats: which engines can answer a one-off question, and the call itself. The
// server hands its registry over once at start (index.ts); tests provide their own.
import { textViaTurn, type TurnAdapter } from "./turn-text.ts";
import type { Billing } from "./settings.ts";
import type { LocalModelFacts } from "../../shared/local-model.ts";
import { isLoopback } from "../provider-key-check.ts";
export type TextCallUsage = { model: string; input?: number; output?: number; cachedInput?: number; costUsd?: number };
type TextOptions = { model?: string; signal?: AbortSignal; timeoutMs?: number; onUsage?: (u: TextCallUsage) => void; onDelta?: (delta: string) => void };

export interface KerrEngineInstance {
  instanceId: string;
  driverKind: string;
  displayName?: string | undefined;
  enabled: boolean;
  models: { options?: { id: string; label?: string; local?: LocalModelFacts }[]; default?: string };
  generateText?(prompt: string, o?: TextOptions): Promise<string>;
  generateMemoryText?(prompt: string, o?: TextOptions): Promise<string>;
  /** The engine's turn runner, for engines that only run whole agent turns (see TURN_ONLY). */
  adapter?: TurnAdapter;
}

export interface GeneralSeatBot {
  id: string;
  name: string;
  section?: string;
  hidden?: boolean;
  chiefOfStaff?: boolean;
  modelSelection?: { instanceId?: string; model?: string };
}

export interface KerrEngines {
  instances(): KerrEngineInstance[];
  access(id: string): "subscription" | "api" | "custom" | undefined;
  signedIn(id: string): boolean | undefined;
  book(chatId: string, instanceId: string, driverKind: string, usage: TextCallUsage): void;
  /** Until when this engine refuses work for its usage limit (ms since epoch), or null when it should work. */
  outUntil?(id: string): number | null;
  /** The engine's saved settings (driver and config), to tell a direct Ollama or Z.ai connection apart. */
  configOf?(id: string): { driver?: string; displayName?: string; access?: string; config?: unknown } | undefined;
  /** Live agents so Chats can mirror the General department's specialist models 1:1. */
  generalBots?(): readonly GeneralSeatBot[];
}

export type ChatMember = {
  instanceId: string;
  model: string;
  label: string;
  engine: string;
  direct: boolean;
  /** Optional General-department agent seat identifier & display name so two agents on one engine keep distinct seats. */
  seatId?: string;
  seatName?: string;
};
type Payer = "plan" | "local" | "metered" | "unknown";
export type MemberState = ChatMember & { driver: string; usable: boolean; reason?: string; outUntil?: number; models: { id: string; label: string; payer: Payer }[] };

let current: KerrEngines | null = null;
export function provideKerrEngines(engines: KerrEngines): void { current = engines; }
export function kerrEngines(): KerrEngines | null { return current; }

/** Engines with no one-off text call that answer Chats through one fresh agent turn instead. */
const TURN_ONLY = new Set(["museCode"]);
const byTurn = (i: KerrEngineInstance) => TURN_ONLY.has(i.driverKind) && Boolean(i.adapter);
const canAnswer = (i: KerrEngineInstance) => typeof i.generateText === "function" || typeof i.generateMemoryText === "function" || byTurn(i);

const isGeneralDepartment = (section?: string) => {
  const s = (section ?? "").trim().toLowerCase();
  return !s || s === "general";
};

function modelPayerWith(
  instance: KerrEngineInstance,
  option: { id: string; local?: LocalModelFacts },
  saved: { driver?: string; config?: unknown } | undefined,
  access: string | undefined,
): Payer {
  if (option.local && !/[:/-]cloud(?:$|:)/i.test(option.id)) {
    if (instance.driverKind !== "openai-compat" && /^(ollama|lmstudio)::/.test(option.id)) return "local";
    const url = (saved?.config as { url?: string } | undefined)?.url;
    if (saved?.driver === "openai-compat" && url && URL.canParse(url) && isLoopback(new URL(url).hostname)) return "local";
  }
  return access === "api" ? "metered" : access === "subscription" ? "plan" : "unknown";
}

function modelPayer(engines: KerrEngines, instance: KerrEngineInstance, option: { id: string; local?: LocalModelFacts }): Payer {
  return modelPayerWith(instance, option, engines.configOf?.(instance.instanceId), engines.access(instance.instanceId));
}

export function billingRefusal(engines: KerrEngines, member: Pick<ChatMember, "instanceId" | "model" | "engine">, billing: Billing): string | null {
  if (billing === "allow-metered") return null;
  const instance = engines.instances().find(i => i.instanceId === member.instanceId);
  const option = instance?.models.options?.find(o => o.id === member.model);
  const payer = instance && option ? modelPayer(engines, instance, option) : "unknown";
  if (payer === "plan" || payer === "local") return null;
  return `${member.engine} / ${member.model}: ${payer === "metered" ? "pay-per-token" : "billing unconfirmed"}. Choose a subscription or local model for this seat.`;
}

/** Work that runs on an agent's own engine (crews, routines) stops only for a model confirmed as pay-per-token: an engine
 * Kerr cannot read the billing of is the person's own setup, not a reason to hold their work. */
export function meteredRefusal(engines: KerrEngines, seat: Pick<ChatMember, "instanceId" | "model" | "engine">, billing: Billing): string | null {
  if (billing === "allow-metered") return null;
  const instance = engines.instances().find(i => i.instanceId === seat.instanceId);
  if (!instance) return null;
  const option = instance.models.options?.find(o => o.id === seat.model);
  const payer = option ? modelPayer(engines, instance, option) : engines.access(instance.instanceId) === "api" ? "metered" : "unknown";
  return payer === "metered" ? `${seat.engine} / ${seat.model}: pay-per-token. Choose a subscription or local model, or allow pay-per-token in Settings.` : null;
}

export function generalRoomSeats(engines: KerrEngines, billing: Billing): ChatMember[] {
  const bots = engines.generalBots?.() ?? [];
  if (!bots.length) return [];
  const byInstance = new Map(engines.instances().filter((i) => i.enabled && canAnswer(i)).map((i) => [i.instanceId, i]));
  const seats: ChatMember[] = [];
  for (const bot of bots) {
    if (bot.hidden || bot.chiefOfStaff || !isGeneralDepartment(bot.section)) continue;
    const instanceId = bot.modelSelection?.instanceId?.trim();
    const model = bot.modelSelection?.model?.trim();
    if (!instanceId || !model) continue;
    const inst = byInstance.get(instanceId);
    if (!inst) continue;
    const matched = (inst.models.options ?? []).find((o) => o.id === model);
    if (billing !== "allow-metered") {
      const payer = matched ? modelPayer(engines, inst, matched) : "unknown";
      if (payer !== "plan" && payer !== "local") continue;
    }
    seats.push({
      instanceId: inst.instanceId,
      model,
      label: matched?.label?.trim() || model,
      engine: inst.displayName ?? inst.instanceId,
      direct: typeof inst.generateText === "function",
      seatId: `bot:${bot.id}`,
      seatName: bot.name.trim() || inst.displayName || inst.instanceId,
    });
  }
  return seats;
}

export function usableMembers(engines: KerrEngines, billing: "subscriptions-only" | "allow-metered"): MemberState[] {
  return engines.instances()
    .filter((i) => i.enabled && canAnswer(i))
    .flatMap((i) => {
      // Read instance config and access once per engine instead of once per model (saves hundreds of config rebuilds).
      const saved = engines.configOf?.(i.instanceId);
      const access = engines.access(i.instanceId);
      const models = (i.models.options ?? []).filter(o => o.id.trim()).map(o => ({ id: o.id, label: o.label?.trim() || o.id, payer: modelPayerWith(i, o, saved, access) }))
        .filter(o => billing === "allow-metered" || o.payer === "plan" || o.payer === "local");
      const model = i.models.default && models.some((m) => m.id === i.models.default) ? i.models.default : models[0]?.id;
      if (!model) return [];
      const label = models.find((m) => m.id === model)!.label;
      const signedOut = engines.signedIn(i.instanceId) === false;
      const outUntil = signedOut ? null : engines.outUntil?.(i.instanceId) ?? null;
      const reason = signedOut ? "Signed out" : outUntil !== null ? "Out of quota" : undefined;
      return [{ instanceId: i.instanceId, driver: i.driverKind, model, label, engine: i.displayName ?? i.instanceId, direct: typeof i.generateText === "function",
        usable: !reason, ...(reason ? { reason } : {}), ...(outUntil !== null ? { outUntil } : {}), models }];
    });
}

export function textCall(engines: KerrEngines, member: ChatMember): ((prompt: string, o: { signal: AbortSignal; timeoutMs: number; onUsage: (u: TextCallUsage) => void; onDelta?: (delta: string) => void }) => Promise<string>) | null {
  const instance = engines.instances().find((i) => i.instanceId === member.instanceId);
  if (!instance) return null;
  const call = instance.generateText?.bind(instance) ?? instance.generateMemoryText?.bind(instance)
    ?? (byTurn(instance) ? (prompt: string, o?: TextOptions) => textViaTurn(instance.adapter!, prompt, o) : undefined);
  if (!call) return null;
  return (prompt, o) => call(prompt, { model: member.model, signal: o.signal, timeoutMs: o.timeoutMs, onUsage: o.onUsage, ...(o.onDelta ? { onDelta: o.onDelta } : {}) });
}

/** Derives seat candidates from an already-computed usableMembers list (avoids recomputing usableMembers twice). */
export function candidatesFromMembers(engines: KerrEngines, members: readonly MemberState[]) {
  return members.filter((m) => m.usable).flatMap((m) => {
    const access = engines.access(m.instanceId);
    return m.models.map((o) => ({
      instanceId: m.instanceId, driver: m.driver, model: o.id, label: o.label, engine: m.engine, direct: m.direct, access,
    }));
  });
}

/** Every model a usable engine offers, with how it is paid for: what the room's family seats are chosen from. */
export function roomCandidates(engines: KerrEngines, billing: "subscriptions-only" | "allow-metered") {
  return candidatesFromMembers(engines, usableMembers(engines, billing));
}
