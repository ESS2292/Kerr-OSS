// Side chat (Claude Code desktop style): a quick question beside a running session that does not land in it. Kerr runs
// it as its own thread of the same agent, primed with the session's active owner decisions (verbatim, outside the
// rolling window) plus its latest messages so it knows what is going on even after 8+ newer messages or compressions.
import {
  extractIntentDecisions,
  formatIntentBlock,
  mergeIntentDecisions,
  type IntentMessageLike,
  type IntentRecord,
} from "../shared/intent-ledger";
import type { Row } from "./client";

export const SIDE_PREFIX = "Side · ";
export const isSideTitle = (title: string) => title.startsWith(SIDE_PREFIX);

const MAX_ROWS = 8;
const MAX_CHARS = 400;

function rowsToMessages(rows: readonly Row[]): IntentMessageLike[] {
  return rows
    .filter((r): r is Extract<Row, { kind: "user" | "agent" }> => r.kind === "user" || r.kind === "agent")
    .map((r) => ({
      id: r.id,
      role: r.kind === "user" ? "user" : "agent",
      text: r.text,
      at: r.at,
    }));
}

/** Collects all active versioned decisions (scope, cancellations, constraints) from persisted records + full session rows. */
export function collectSideDecisions(
  rows: readonly Row[],
  persisted: readonly IntentRecord[] = [],
  threadId = "",
): IntentRecord[] {
  const messages = rowsToMessages(rows);
  return persisted.length > 0
    ? mergeIntentDecisions(persisted, messages, threadId)
    : extractIntentDecisions(messages, threadId);
}

/**
 * The first message of a side chat: active versioned owner decisions (verbatim, never dropped after 8 messages),
 * plus the main session's latest messages as context, plus the side question.
 */
export function sidePrompt(
  title: string,
  rows: readonly Row[],
  question: string,
  persistedDecisions: readonly IntentRecord[] = [],
  threadId = "",
): string {
  const allChat = rows.filter((r): r is Extract<Row, { kind: "user" | "agent" }> => r.kind === "user" || r.kind === "agent");
  const recent = allChat.slice(-MAX_ROWS);
  const decisions = collectSideDecisions(rows, persistedDecisions, threadId).filter((rec) => rec.active);
  const decisionBlock = formatIntentBlock(decisions, "Active owner decisions (verbatim, outside summary):");

  const lines = recent.map((r) => {
    const text = r.text.replace(/\s+/g, " ").trim();
    return `- ${r.kind === "user" ? "Person" : "Agent"}: ${text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}…` : text}`;
  });
  return [
    `Side question about the session "${title}". Answer it here only: do not change any files and do not continue the session's work.`,
    ...(decisionBlock ? ["", decisionBlock] : []),
    ...(lines.length ? ["", "Latest in that session:", ...lines] : []),
    "",
    `Question: ${question.trim()}`,
  ].join("\n");
}
