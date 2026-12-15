// What a Chats question will cost before it is sent: model calls, tokens, rough time, who pays, and a cheaper way.
// The shape of each mode follows the council's steps (server/kerr/council-*.ts): Discuss + Vote asks every seat up to
// four times (answer, two discussion rounds, vote); Quick Compare asks each once; the rest add a round or a final writer.
import type { ChatMember, ChatPayer, Mode } from "./chats-client";
import type { CatalogModel } from "./switch-preview";

type Shape = { perSeat: number; extra: number; rounds: number; upTo?: boolean };
const SHAPE: Record<Mode, Shape> = {
  compare: { perSeat: 1, extra: 0, rounds: 1 },
  consensus: { perSeat: 4, extra: 0, rounds: 4, upTo: true },
  evidence: { perSeat: 2, extra: 0, rounds: 2 },
  debate: { perSeat: 2, extra: 2, rounds: 4 },
  research: { perSeat: 2, extra: 2, rounds: 4 },
  brainstorm: { perSeat: 2, extra: 1, rounds: 3 },
  workshop: { perSeat: 1, extra: 2, rounds: 3 },
  boardroom: { perSeat: 1, extra: 1, rounds: 2 },
  premortem: { perSeat: 1, extra: 1, rounds: 2 },
  forecast: { perSeat: 2, extra: 0, rounds: 2 },
};

/** Tokens per call, rough: a first answer reads the question; later rounds read everyone's answers so far. */
const FIRST = 1_500;
const LATER_BASE = 1_000;
const PER_ANSWER = 800;
const SECONDS_PER_ROUND = 25;

export type Payer = ChatPayer;
export type RunEstimate = { calls: number; tokens: number; seconds: number; upTo: boolean; payers: { kind: Payer; name: string }[] };

/** Who pays for a model, from the engine catalog: the same answer the server gives before dispatch. Unknown until the
 * catalog has loaded or when the engine does not say, never a guess of "plan". */
export function catalogPayer(catalog: readonly Pick<CatalogModel, "instanceId" | "model" | "local" | "access">[], seat: { instanceId: string; model: string }): ChatPayer {
  const found = catalog.find((m) => m.instanceId === seat.instanceId && m.model === seat.model);
  if (!found) return "unknown";
  if (found.local) return "local";
  return found.access === "api" ? "metered" : found.access === "subscription" ? "plan" : "unknown";
}

export const PAYER_LABEL: Record<ChatPayer, string> = { local: "Local · free", plan: "Subscription", metered: "API key", unknown: "Billing unconfirmed" };

export function payerOf(member: Pick<ChatMember, "engine" | "model" | "direct">): { kind: Payer; name: string } {
  if (member.model.includes("::") || /ollama|lm ?studio|local/i.test(member.engine)) return { kind: "local", name: "free on this PC" };
  if (member.direct) return { kind: "metered", name: `${member.engine} pay-per-token` };
  return { kind: "plan", name: /\bplan$/i.test(member.engine.trim()) ? `your ${member.engine.trim()}` : `your ${member.engine} plan` };
}

export function estimateRun(mode: Mode, seats: readonly (Pick<ChatMember, "engine" | "model" | "direct"> & { payer?: ChatPayer })[]): RunEstimate {
  const shape = SHAPE[mode];
  const n = Math.max(1, seats.length);
  const later = LATER_BASE + n * PER_ANSWER;
  const calls = n * shape.perSeat + shape.extra;
  const tokens = n * FIRST + n * (shape.perSeat - 1) * later + shape.extra * later;
  const seen = new Map<string, { kind: Payer; name: string }>();
  for (const seat of seats) {
    const kind = seat.payer ?? "unknown";
    const name = kind === "local" ? "local model" : kind === "metered" ? `${seat.engine} pay-per-token`
      : kind === "plan" ? `your ${seat.engine.replace(/\s+plan$/i, "")} plan` : `${seat.engine} billing unconfirmed`;
    seen.set(name, { kind, name });
  }
  const order: Payer[] = ["metered", "unknown", "plan", "local"];
  const payers = [...seen.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return { calls, tokens, seconds: shape.rounds * SECONDS_PER_ROUND, upTo: Boolean(shape.upTo), payers };
}

/** "~40k tokens", "~900 tokens". */
export function tokenText(tokens: number): string {
  return tokens >= 1_000 ? `~${Math.round(tokens / 1_000)}k tokens` : `~${Math.round(tokens / 100) * 100} tokens`;
}

export function timeText(seconds: number): string {
  return seconds < 60 ? `about ${Math.round(seconds / 5) * 5} s` : `about ${Math.round(seconds / 60)} min`;
}

/** One line for the composer, e.g. "Up to 16 model calls · ~70k tokens · about 2 min · your Claude plan, free on this PC". */
export function estimateLine(e: RunEstimate): string {
  const calls = `${e.upTo ? "Up to" : "~"}${e.upTo ? " " : ""}${e.calls} model ${e.calls === 1 ? "call" : "calls"}`;
  return [calls, tokenText(e.tokens), timeText(e.seconds), e.payers.map((p) => p.name).join(", ")].filter(Boolean).join(" · ");
}
