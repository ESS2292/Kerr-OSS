// A whole Chats conversation as Markdown to share: each question, every seat's answer and reasoning step by step, the
// votes, and how it ended. Plain Markdown, so it pastes into a doc, an issue, a post or a team chat as-is.
import type { Chat, Post, Question } from "./chats-client";

const STEP: Partial<Record<Post["step"], string>> = {
  answer: "Answer", discuss1: "Discussion, round 1", discuss2: "Discussion, round 2", final: "Final answer", review: "Citation check",
  frame: "Positions", opening: "Opening", rebuttal: "Rebuttal", synthesis: "Synthesis", remix: "Remix", rank: "Top 5", lens: "Lens",
  brief: "Brief", risks: "Failure modes", draft: "Draft", critique: "Critique", polish: "Polished", estimate: "Round 1", revise: "Round 2", search: "Web search",
};

function outcomeLine(q: Question, nameOf: (key: string) => string): string {
  const o = q.outcome;
  if (q.picked) return `**Picked:** ${nameOf(q.picked)}`;
  if (!o) return q.state === "running" ? "_Still running._" : "";
  if (o.kind === "winner") return `**Winner:** ${nameOf(o.memberKey)} (${o.votes} of ${o.of} votes)`;
  if (o.kind === "tie") return `**Tie:** ${o.memberKeys.map(nameOf).join(", ")}`;
  if (o.kind === "single") return `**Answer from:** ${nameOf(o.memberKey)}`;
  return "";
}

export function chatMarkdown(chat: Chat, nameOf: (key: string) => string, when = new Date()): string {
  const out: string[] = [`# ${chat.title}`, "", `_Shared from Kerr, ${when.toLocaleDateString()}. Seats: ${chat.members.map((m) => m.seatName ?? m.label).join(", ")}._`, ""];
  chat.questions.forEach((q, i) => {
    out.push(`## ${i + 1}. ${q.text.trim().split("\n")[0]}`, "");
    if (q.text.includes("\n")) out.push(q.text.trim(), "");
    const result = outcomeLine(q, nameOf);
    if (result) out.push(result, "");
    for (const post of q.posts) {
      if (post.failed || !post.text.trim()) continue;
      out.push(`### ${nameOf(post.memberKey)}, ${STEP[post.step] ?? post.step}`, "", post.text.trim(), "");
    }
    const votes = q.votes.filter((v) => v.why?.trim());
    if (votes.length) {
      out.push("### Votes", "");
      for (const v of votes) out.push(`- ${nameOf(v.voter)}: ${v.why.trim().replace(/\s+/g, " ")}`);
      out.push("");
    }
  });
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}
