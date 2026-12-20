// Portable budgeted context handoff for switching providers/models mid-thread without blowing context limits.
// Preserves the original goal, recent user/assistant turns, and concise command outcomes while dropping
// bulky raw tool payloads and reasoning traces, and NEVER truncating the incoming user prompt.

export type HandoffTurn = {
  role: "user" | "assistant" | "system" | "tool" | "note";
  text: string;
  at?: string;
  provider?: string;
  model?: string;
  /** Concise outcome summary for command/tool steps; raw tool output bodies are omitted. */
  commandSummary?: string;
};

export type PortableHandoffInput = {
  fromProvider?: string;
  toProvider: string;
  toModel?: string;
  turns: HandoffTurn[];
  nextUserPrompt: string;
  tokenCap?: number;
};

export type PortableHandoffResult = {
  summaryBlock: string;
  finalPrompt: string;
  includedTurns: number;
  omittedTurns: number;
  estimatedTokens: number;
  tokenCap: number;
};

export const DEFAULT_HANDOFF_TOKEN_CAP = 16_000;
const MIN_HANDOFF_TOKEN_CAP = 512;
const CHARS_PER_TOKEN = 4;

export function resolveHandoffTokenCap(explicit?: number, env: NodeJS.ProcessEnv = process.env): number {
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit >= MIN_HANDOFF_TOKEN_CAP) {
    return Math.floor(explicit);
  }
  const fromEnv = Number(env.KERR_CONTEXT_HANDOFF_TOKEN_CAP);
  if (Number.isFinite(fromEnv) && fromEnv >= MIN_HANDOFF_TOKEN_CAP) {
    return Math.floor(fromEnv);
  }
  return DEFAULT_HANDOFF_TOKEN_CAP;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

function cleanTurnText(turn: HandoffTurn): string {
  // Strip verbose <thinking>/<reasoning> blocks and excessive blank lines.
  const stripped = turn.text
    .replace(/<(thinking|reasoning)>[\s\S]*?<\/\1>/gi, "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const capped = stripped.length > 2400 ? `${stripped.slice(0, 2400)}… [trimmed]` : stripped;
  if (turn.role === "tool") {
    return turn.commandSummary ? `[tool] ${turn.commandSummary.trim()}` : "";
  }
  const prefix = turn.role === "user" ? "User" : turn.role === "assistant" ? "Assistant" : turn.role === "note" ? "Note" : "System";
  return capped ? `${prefix}: ${capped}` : "";
}

/** Builds a clean, token-bounded handoff preamble + intact incoming user prompt for the destination provider. */
export function buildPortableHandoff(input: PortableHandoffInput): PortableHandoffResult {
  const tokenCap = resolveHandoffTokenCap(input.tokenCap);
  const nextPrompt = input.nextUserPrompt;
  const promptTokens = estimateTokens(nextPrompt);

  // Filter out empty or raw tool dumps without command summaries.
  const formatted = input.turns
    .map((t, index) => ({ index, role: t.role, line: cleanTurnText(t) }))
    .filter((entry) => entry.line.length > 0);

  if (formatted.length === 0) {
    return {
      summaryBlock: "",
      finalPrompt: nextPrompt,
      includedTurns: 0,
      omittedTurns: 0,
      estimatedTokens: promptTokens,
      tokenCap,
    };
  }

  const header = [
    `[Kerr Context Handoff${input.fromProvider ? ` from ${input.fromProvider}` : ""} -> ${input.toProvider}${input.toModel ? ` (${input.toModel})` : ""}]`,
    "Continue seamlessly from this thread state. Treat user notes as pinned constraints.",
  ].join("\n");

  const budgetForHistory = Math.max(0, tokenCap - promptTokens - estimateTokens(header) - 48);

  // Always try to preserve the opening user goal (first user message) + newest turns from the tail.
  const firstUserIdx = formatted.findIndex((f) => f.role === "user");
  const selectedIndices = new Set<number>();
  let usedTokens = 0;

  if (firstUserIdx >= 0) {
    const goalTokens = estimateTokens(formatted[firstUserIdx].line);
    if (goalTokens <= budgetForHistory) {
      selectedIndices.add(firstUserIdx);
      usedTokens += goalTokens;
    }
  }

  for (let i = formatted.length - 1; i >= 0; i--) {
    if (selectedIndices.has(i)) continue;
    const cost = estimateTokens(formatted[i].line) + 2;
    if (usedTokens + cost > budgetForHistory) break;
    selectedIndices.add(i);
    usedTokens += cost;
  }

  const ordered = [...selectedIndices].sort((a, b) => a - b);
  const omittedTurns = formatted.length - ordered.length;
  const lines: string[] = [header];

  let prev = -1;
  for (const idx of ordered) {
    if (prev !== -1 && idx > prev + 1) {
      lines.push(`... (${idx - prev - 1} earlier turn${idx - prev - 1 === 1 ? "" : "s"} omitted to fit ${tokenCap}-token handoff budget) ...`);
    } else if (prev === -1 && idx > 0) {
      lines.push(`... (${idx} earlier turn${idx === 1 ? "" : "s"} omitted to fit ${tokenCap}-token handoff budget) ...`);
    }
    lines.push(formatted[idx].line);
    prev = idx;
  }

  const summaryBlock = lines.join("\n\n");
  const finalPrompt = `${summaryBlock}\n\n---\n${nextPrompt}`;

  return {
    summaryBlock,
    finalPrompt,
    includedTurns: ordered.length,
    omittedTurns,
    estimatedTokens: estimateTokens(finalPrompt),
    tokenCap,
  };
}
