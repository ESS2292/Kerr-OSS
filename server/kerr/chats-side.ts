import { extractIntentDecisions, formatIntentBlock } from "../../shared/intent-ledger.ts";
import type { Chat } from "./chats.ts";
import { memberKey, settledText } from "./council.ts";

const ANSWER_CHARS = 2400;
const SIDE_TURNS = 6;

const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n)}…` : text);

/** One seat's private side question about a chat: active owner decisions verbatim, the room's recent questions and answers, then this seat's own side thread. */
export function sidePrompt(chat: Chat, key: string, text: string): string {
  const seat = chat.members.find((m) => memberKey(m) === key);
  const decisions = extractIntentDecisions(
    chat.questions.map((q) => ({ id: q.id, role: "user" as const, text: q.text, at: q.at })),
    chat.id,
  ).filter((rec) => rec.active);
  const decisionBlock = formatIntentBlock(decisions, "Active owner decisions (verbatim, outside rolling window):");
  const room = chat.questions.slice(-4).map((q) => {
    const settled = settledText(q);
    const own = [...q.posts].reverse().find((p) => p.memberKey === key && !p.failed && p.step !== "vote");
    return [
      `Question: ${clip(q.text, 600)}`,
      settled ? `Room's answer: ${clip(settled, ANSWER_CHARS)}` : "Room's answer: none settled yet",
      own && own.text !== settled ? `Your own answer: ${clip(own.text, ANSWER_CHARS)}` : "",
    ].filter(Boolean).join("\n");
  });
  const thread = (chat.side ?? []).filter((m) => m.memberKey === key && m.reply).slice(-SIDE_TURNS)
    .map((m) => `They asked: ${clip(m.text, 600)}\nYou said: ${clip(m.reply!, 1200)}`);
  return [
    `You are ${seat?.seatName ?? seat?.label ?? "one seat"} in a room of AI models. The person is asking you a side question about this chat. Your reply stays between you and them and does not go back into the room.`,
    decisionBlock,
    room.length ? `The chat so far:\n\n${room.join("\n\n")}` : "The chat has no questions yet.",
    thread.length ? `Your side thread so far:\n\n${thread.join("\n\n")}` : "",
    `Their side question: ${text}`,
    "Answer directly and briefly.",
  ].filter(Boolean).join("\n\n");
}
