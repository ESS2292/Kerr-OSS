// The Chats room's seats (Emilio, 2026-11-30): Meta, ChatGPT, Claude, GitHub, Google Gemini, Grok, Qwen (his
// subscription), Kimi Code, GLM through Z.ai, and a local model. A seat is a service, so GitHub Copilot sits apart from
// Claude even when it serves a Claude model. Each seat defaults to its highest model the person can use now (subscriptions
// and local only), and any seat can be switched to any of its models, per-token ones included (marked), at will.
// Engines that fit no seat (Cursor Auto, Devin, Mistral, ...) keep a seat of their own.
import { before, familyOf, familyRank, type Candidate, type FamilyId } from "../../shared/model-families.ts";

export type SeatId = "meta" | "chatgpt" | "claude" | "github" | "kiro" | "gemini" | "grok" | "qwen" | "kimi" | "glm" | "local";
export type SeatCandidate = Candidate & { driver?: string };

type Source = (c: SeatCandidate) => boolean;
type Seat = {
  id: SeatId; label: string;
  /** The seat's own service: its models come first and only they can be the default when `strict`. */
  own: Source;
  /** Other engines' models that may also sit here, listed after the seat's own. */
  family?: FamilyId;
  /** Default only from the seat's own service (Emilio named the subscription). */
  strict?: boolean;
  /** How to add the service when it is missing. */
  connect?: "zai";
};

const LOCAL_LABEL = /\((?:ollama|lm studio|llama\.cpp)\)/i;
/** Kerr's own HTTP connection to Ollama (Settings › AI › Ollama), with no agent CLI in between. */
const directOllama = (c: Pick<Candidate, "engine">) => /^ollama\b/i.test(c.engine ?? "");
export const isLocal = (c: Pick<Candidate, "model" | "label" | "engine">) => directOllama(c) || c.model.startsWith("ollama::") || LOCAL_LABEL.test(c.label);
const isZai = (c: SeatCandidate) => /z\.ai/i.test(c.engine) && familyOf(c.model, c.label) === "glm";
const driverIs = (driver: string, family?: FamilyId): Source => (c) => c.driver === driver && (!family || familyOf(c.model, c.label) === family);

export const SEATS: readonly Seat[] = [
  { id: "meta", label: "Meta", own: driverIs("museCode"), family: "meta" },
  { id: "chatgpt", label: "ChatGPT", own: driverIs("codex", "gpt"), family: "gpt" },
  { id: "claude", label: "Claude", own: driverIs("claudeAgent", "claude"), family: "claude" },
  { id: "github", label: "GitHub", own: driverIs("copilotAgent"), strict: true },
  { id: "kiro", label: "Kiro", own: driverIs("kiroAgent"), strict: true },
  { id: "gemini", label: "Google Gemini", own: (c) => (c.driver === "antigravityAgent" || c.driver === "geminiAgent") && familyOf(c.model, c.label) === "gemini", family: "gemini" },
  { id: "grok", label: "Grok", own: (c) => (c.driver === "grokAgent" || c.driver === "grokBuild") && (!c.model || familyOf(c.model, c.label) === "grok"), family: "grok" },
  { id: "qwen", label: "Qwen", own: driverIs("qwenAgent"), family: "qwen", strict: true },
  { id: "kimi", label: "Kimi Code", own: driverIs("kimiAgent"), family: "kimi" },
  { id: "glm", label: "GLM (Z.ai)", own: isZai, family: "glm", strict: true, connect: "zai" },
  { id: "local", label: "Local", own: isLocal },
];
const byId = new Map(SEATS.map((s) => [s.id, s]));

/** Local models, best first: the fast tool-capable 8B, then the heavy 30B, then the 7B coders; each through Kerr's direct
 * Ollama connection first, then through an agent CLI. */
const LOCAL_RANK = [/qwen3-8b/i, /glm-4\.7-flash/i, /qwen2\.5-coder:7b-16k/i, /qwen2\.5-coder/i];
const free = (c: SeatCandidate) => c.access !== "api" || isLocal(c);

/** Which seat a candidate takes, and whether as the seat's own service (0) or another engine's model of its family (1). */
function place(c: SeatCandidate): { seat: SeatId; tier: 0 | 1 } | null {
  if (isLocal(c)) return { seat: "local", tier: 0 };
  for (const s of SEATS) if (s.id !== "local" && s.own(c)) return { seat: s.id, tier: 0 };
  const family = familyOf(c.model, c.label);
  const s = family ? SEATS.find((x) => x.family === family) : undefined;
  return s ? { seat: s.id, tier: 1 } : null;
}

/** A member's seat: its explicit agent seatId if set, else one of SEATS, or its own engine's. */
export function seatOf(m: Pick<SeatCandidate, "instanceId" | "model" | "label" | "engine"> & { driver?: string; seatId?: string }, driverOf?: (instanceId: string) => string | undefined): string {
  if (m.seatId) return m.seatId;
  const driver = m.driver ?? driverOf?.(m.instanceId);
  return place({ ...m, driver, direct: false, access: undefined } as SeatCandidate)?.seat ?? `engine:${m.instanceId}`;
}

function rank(c: SeatCandidate, tier: number): number[] {
  const local = isLocal(c) ? LOCAL_RANK.findIndex((re) => re.test(c.model)) : 0;
  return [free(c) ? 0 : 1, tier, local === -1 ? LOCAL_RANK.length : local, !isLocal(c) || directOllama(c) ? 0 : c.model.startsWith("ollama::") ? 1 : 2, ...familyRank(c)];
}

export type SeatChoice = { id: SeatId; label: string; options: (SeatCandidate & { paid: boolean })[]; connect?: "zai" };

/** Every seat with its models, best first: the seat's own service, then other engines' models of its family, per-token last. */
export function seatChoices(candidates: readonly SeatCandidate[]): SeatChoice[] {
  const placed = candidates.map((c, i) => ({ c, i, at: place(c) }));
  return SEATS.flatMap((seat) => {
    const mine = placed.filter((p) => p.at?.seat === seat.id).map((p) => ({ ...p, r: rank(p.c, p.at!.tier) }));
    mine.sort((a, b) => (before(a.r, b.r) ? -1 : before(b.r, a.r) ? 1 : a.i - b.i));
    const options = mine.map(({ c }) => ({ ...c, paid: !free(c) }));
    const hasOwn = mine.some((p) => p.at!.tier === 0);
    if (!options.length && !seat.connect) return [];
    return [{ id: seat.id, label: seat.label, options, ...(seat.connect && !hasOwn ? { connect: seat.connect } : {}) }];
  });
}

/** The default room: each seat on its highest model the person can use now, never a per-token one. */
export function defaultRoom(candidates: readonly SeatCandidate[]): SeatCandidate[] {
  return seatChoices(candidates).flatMap((choice) => {
    const seat = byId.get(choice.id)!;
    const pick = choice.options.find((o) => !o.paid && (!seat.strict || place(o)?.tier === 0));
    if (!pick) return [];
    const { paid: _paid, ...member } = pick;
    return [member];
  });
}

/** At most one member per seat: the later pick wins and takes its place in the order. */
export function oneSeatEach<T extends Pick<SeatCandidate, "instanceId" | "model" | "label" | "engine"> & { driver?: string; seatId?: string }>(members: readonly T[], driverOf?: (instanceId: string) => string | undefined): T[] {
  const seen = new Set<string>();
  const kept: T[] = [];
  for (let i = members.length - 1; i >= 0; i--) {
    const seat = seatOf(members[i]!, driverOf);
    if (seen.has(seat)) continue;
    seen.add(seat);
    kept.unshift(members[i]!);
  }
  return kept;
}
