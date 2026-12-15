// The Chats council as a pure state machine: who is asked what at each step, how replies are read, and how the vote
// is counted. Every model answers, they discuss in the open (at most 2 rounds, ending early once all agree, and skipping
// round 2 when it would push past the time budget), each discussion reply carries that member's current final answer, and
// they vote on the others' last final answers; most votes wins, a tie goes to the person.
import type { ChatMember } from "./engines.ts";
import type { WebSource } from "./web-research.ts";

export type { WebSource };

export type Mode =
  | "consensus" | "evidence" | "debate" | "research"
  | "compare" | "brainstorm" | "boardroom" | "premortem" | "workshop" | "forecast";
export const MODES: readonly Mode[] = [
  "consensus", "evidence", "debate", "research",
  "compare", "brainstorm", "boardroom", "premortem", "workshop", "forecast",
];
export type Step =
  | "answer" | "discuss1" | "discuss2" | "final" | "vote" | "review" | "frame" | "opening" | "rebuttal" | "synthesis"
  | "remix" | "rank" | "lens" | "brief" | "risks" | "draft" | "critique" | "polish" | "estimate" | "revise" | "search";
export type Rating = "supported" | "partly" | "unsupported";
export type EvidenceStatus = "sufficient" | "insufficient" | "contradictory" | "unstated";
export type Claim = { text: string; refs: string[] };
/** An Evidence-mode answer as the server read it. A claim with no reference is an assumption. */
export type Grounding = { conclusion: string; claims: Claim[]; invalidRefs: string[]; status: EvidenceStatus };
export type Side = "A" | "B";
export type Post = {
  id: string; at: number; memberKey: string; step: Step; text: string; status?: "agree" | "revise"; failed?: string;
  grounding?: Grounding; ratings?: Record<string, Rating>; contradictions?: string; side?: Side;
};
export type Ballot = { voter: string; labels: Record<string, string> };
export type Vote = {
  voter: string; label: string | null; why: string;
  /** The member key the label stood for on this voter's ballot. */
  for?: string;
  /** The vote call itself failed or timed out. */
  failed?: true;
};
/** Who could vote and whose vote counted, by model family: one family casts at most one counted vote. */
export type Turnout = {
  /** Families that were asked to vote. */
  families: number;
  /** Families whose vote counted. */
  counted: number;
  /** Counted votes a verdict needs: a majority of the families asked. */
  quorum: number;
  /** Voters whose vote did not count because another seat of their family already voted. */
  sameFamily: string[];
};
export type Outcome =
  | ({ kind: "winner"; memberKey: string; votes: number; of: number } & Partial<Turnout>)
  | ({ kind: "tie"; memberKeys: string[]; votes: number; basis?: "evidence" } & Partial<Turnout>)
  | ({ kind: "no-quorum"; memberKeys: string[]; votes: number } & Turnout)
  | { kind: "single"; memberKey: string }
  | { kind: "none" }
  | { kind: "grounded"; memberKey: string; support: number | null; reviews: number }
  | { kind: "unresolved"; reason: "insufficient" | "contradictory" | "unsupported" }
  | { kind: "synthesis"; memberKey: string; independent: boolean }
  | { kind: "compare"; memberKeys: string[] }
  | { kind: "summary"; memberKey: string; title: string; step: Step }
  | { kind: "incomplete"; reason: string };
export type QuestionState = "running" | "done" | "stopped" | "interrupted" | "awaiting-pick";
export type EvidenceItem = { id: string; label?: string; text: string };
export type EvidenceReport = {
  references: string[]; unresolved: string[]; unsupported: string[];
  reported: { insufficient: number; contradictory: number; of: number };
};
export type Synthesis = { forA: string; forB: string; agree: string; unresolved: string; verdict?: string };
export type Debate = {
  positions: Record<Side, string>; framed: boolean; sides: Record<Side, string[]>; judge: string | null;
  synthesis?: Synthesis;
};
export type BoardroomInfo = { roles: Record<string, string> };
export type ForecastEstimate = { memberKey: string; value: number; initial?: number };
export type ForecastInfo = { unit: "%" | "number"; median: number; min: number; max: number; estimates: ForecastEstimate[] };
export type StepProgress = { step: Step; done: number; total: number; graceUntil?: number };
export type LiveDraft = { step: Step; text: string };
export type Question = {
  id: string; text: string; at: number; state: QuestionState; step: Step; posts: Post[]; votes: Vote[];
  /** Members that sat out the rest of this question (failed, too slow, or unusable when it started). */
  out: string[];
  outcome?: Outcome; picked?: string; memoryCount?: number;
  /** The seats the person asked; absent means the whole room. The other seats are in `out` from the start. */
  only?: string[];
  /** Standing room rules the person set; given to every seat as context before the question. */
  steering?: string;
  /** True when round 2 was skipped to keep the answer inside the time budget. */
  shortened?: boolean;
  /** Absent on questions asked before modes existed, which ran as Consensus. */
  mode?: Mode;
  evidence?: EvidenceItem[];
  report?: EvidenceReport;
  debate?: Debate;
  /** Transient live streaming drafts & progress (attached in memory during active runs, never persisted to disk). */
  liveDrafts?: Record<string, LiveDraft>;
  stepProgress?: StepProgress;
  boardroom?: BoardroomInfo;
  forecast?: ForecastInfo;
  sources?: WebSource[];
};

export const modeOf = (q: Pick<Question, "mode">): Mode => q.mode ?? "consensus";

export const memberKey = (m: Pick<ChatMember, "instanceId" | "model">): string => `${m.instanceId}::${m.model}`;
/** Longest a quoted post may be inside another prompt, for a small room. */
export const POST_LIMIT = 8000;
/** All quoted answers together stay near this, so a big room still fits a 16k-token local model and reads fast. */
const QUOTED_TOTAL = 24_000;
const QUOTE_FLOOR = 1500;
/** How much of each answer is quoted when `count` answers are quoted at once. */
export const quoteLimit = (count: number) => Math.max(QUOTE_FLOOR, Math.min(POST_LIMIT, Math.floor(QUOTED_TOTAL / Math.max(1, count))));
const cut = (text: string, limit = POST_LIMIT) => (text.length > limit ? `${text.slice(0, limit)}…` : text);
const nameOf = (key: string, members: ChatMember[]) => members.find((m) => memberKey(m) === key)?.label ?? key;
const LABELS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function answerPrompt(history: { q: string; a: string }[], question: string, members: ChatMember[], self: ChatMember): string {
  const earlier = history.length
    ? ["Earlier in this chat:", ...history.flatMap((h) => [`Question: ${cut(h.q)}`, `Agreed answer: ${cut(h.a)}`]), ""]
    : [];
  return [
    `You are ${self.label}, one of ${members.length} models answering together in a shared room: ${members.map((m) => m.label).join(", ")}.`,
    "Give your best answer to the question. The others will read it and discuss.",
    "Lead with the answer, then only what the person needs: no preamble, no repeating the question, no filler.",
    "",
    ...earlier,
    `Question: ${question}`,
  ].join("\n");
}

const transcript = (posts: Post[], members: ChatMember[]) => {
  const shown = posts.filter((p) => !p.failed);
  // Discussion notes are short; the budget is shared by the full answers (first answers and current finals).
  const limit = quoteLimit(shown.filter((p) => !p.step.startsWith("discuss")).length);
  return shown.map((p) => `${nameOf(p.memberKey, members)}:\n${cut(p.text, limit)}`).join("\n\n");
};

export function discussPrompt(question: string, posts: Post[], members: ChatMember[], self: ChatMember, round: 1 | 2): string {
  return [
    `You are ${self.label}. Discussion round ${round} of at most 2.`,
    `Question: ${question}`,
    "",
    "Here is what everyone has said so far:",
    transcript(posts, members),
    "",
    "Reply briefly: say what you agree with, what you would change and why.",
    "Then write a line `FINAL ANSWER:` followed by your final answer to the question as it stands now, complete and",
    "standalone (the person may only read this part). Do not refer to the other models or the discussion in it.",
    "End with one line: `STATUS: agree` if you would accept the strongest answer as is, otherwise `STATUS: revise`.",
  ].join("\n");
}

const FINAL_MARK = /^[\s>*_#-]*final answer[\s*_]*:[\s*_]*/im;
const STATUS_LINE = /^[\s*_`]*status:\s*(agree|revise)[\s*_`.]*$/gim;

/** Splits a discussion reply into the comment and the member's final answer. Without a FINAL ANSWER section the whole
 * reply (minus the STATUS line) stands as both, so a model that ignores the format still has an answer to vote on. */
export function splitDiscussion(text: string): { note: string; final: string } {
  const body = text.replace(STATUS_LINE, "").trim();
  const mark = FINAL_MARK.exec(body);
  if (!mark) return { note: body, final: body };
  const note = body.slice(0, mark.index).trim();
  const final = body.slice(mark.index + mark[0].length).trim();
  return final ? { note, final } : { note: body, final: body };
}

export function ballotFor(voter: string, finals: Post[], rng: () => number): Ballot {
  const others = finals.filter((p) => p.memberKey !== voter && !p.failed).map((p) => p.memberKey);
  for (let i = others.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [others[i], others[j]] = [others[j]!, others[i]!];
  }
  return { voter, labels: Object.fromEntries(others.map((key, i) => [LABELS[i]!, key])) };
}

export function votePrompt(question: string, ballot: Ballot, finals: Post[]): string {
  const limit = quoteLimit(Object.keys(ballot.labels).length);
  const text = (key: string) => cut(finals.find((p) => p.memberKey === key)?.text ?? "", limit);
  return [
    `Question: ${question}`,
    "",
    "Below are the final answers, labelled.",
    ...Object.entries(ballot.labels).flatMap(([label, key]) => ["", `Answer ${label}:`, text(key)]),
    "",
    "Pick the best one for the person who asked. Reply with the label first, then one short line on why.",
  ].join("\n");
}

export function parseStatus(text: string): "agree" | "revise" {
  const lines = [...text.matchAll(/status:\s*(agree|revise)/gi)];
  return lines.length && lines[lines.length - 1]![1]!.toLowerCase() === "agree" ? "agree" : "revise";
}

export function parseVote(text: string, labels: string[]): { label: string | null; why: string } {
  const trimmed = text.trim();
  for (const match of trimmed.matchAll(/(?:^|[^A-Za-z0-9])([A-Za-z])(?=$|[^A-Za-z0-9])/g)) {
    const letter = match[1]!.toUpperCase();
    if (!labels.includes(letter)) continue;
    // A lone lowercase "a" or "i" inside a sentence is an article or pronoun, not a vote.
    if (match[1] === "a" || match[1] === "i") {
      const before = trimmed.slice(0, match.index ?? 0);
      if (before.trim() && !/(with|for|pick|choose|answer:?|vote:?)\s*$/i.test(before)) continue;
    }
    const after = trimmed.slice((match.index ?? 0) + match[0].length).replace(/^[\s).:,-]+/, "").trim();
    return { label: letter, why: after.split("\n")[0]!.slice(0, 300) };
  }
  return { label: null, why: trimmed.slice(0, 300) };
}

export function tally(votes: Vote[], ballots: Ballot[], finals: Post[], familyOf?: (memberKey: string) => string): Outcome {
  const answered = finals.filter((p) => !p.failed);
  if (!answered.length) return { kind: "none" };
  if (answered.length === 1) return { kind: "single", memberKey: answered[0]!.memberKey };
  const counts = new Map<string, number>(answered.map((p) => [p.memberKey, 0]));
  const voted = new Set<string>();
  const sameFamily: string[] = [];
  let of = 0;
  for (const vote of votes) {
    const key = vote.label ? ballots.find((b) => b.voter === vote.voter)?.labels[vote.label] : undefined;
    if (!key || key === vote.voter || !counts.has(key)) continue;
    const family = familyOf?.(vote.voter) ?? vote.voter;
    if (voted.has(family)) { sameFamily.push(vote.voter); continue; }
    voted.add(family);
    counts.set(key, counts.get(key)! + 1);
    of++;
  }
  const top = Math.max(...counts.values());
  const leaders = answered.map((p) => p.memberKey).filter((key) => counts.get(key) === top);
  if (!familyOf) {
    if (leaders.length === 1) return { kind: "winner", memberKey: leaders[0]!, votes: top, of };
    return { kind: "tie", memberKeys: leaders, votes: top };
  }
  const families = new Set(ballots.map((b) => familyOf(b.voter))).size;
  const turnout: Turnout = { families, counted: of, quorum: Math.floor(families / 2) + 1, sameFamily };
  if (of < turnout.quorum) return { kind: "no-quorum", memberKeys: leaders, votes: top, ...turnout };
  if (leaders.length === 1) return { kind: "winner", memberKey: leaders[0]!, votes: top, of, ...turnout };
  return { kind: "tie", memberKeys: leaders, votes: top, ...turnout };
}

export function nextStep(q: Question, members: string[]): Step | "tally" {
  const active = members.filter((key) => !q.out.includes(key));
  switch (q.step) {
    case "answer": return "discuss1";
    case "discuss1": {
      const replies = q.posts.filter((p) => p.step === "discuss1" && !p.failed && active.includes(p.memberKey));
      return replies.length && replies.every((p) => p.status === "agree") ? "final" : "discuss2";
    }
    case "discuss2": return "final";
    case "final": return "vote";
    case "vote": return "tally";
    default: return "tally";
  }
}

/** The text a settled question stands on, for the next question's context; null when nothing settled. */
export function settledText(q: Question): string | null {
  const o = q.outcome;
  if (o?.kind === "summary") {
    return q.posts.find((p) => p.step === o.step && p.memberKey === o.memberKey && !p.failed)?.text ?? null;
  }
  const key = q.picked ?? (o && (o.kind === "winner" || o.kind === "single" || o.kind === "grounded" || o.kind === "synthesis") ? o.memberKey : null);
  if (!key) return null;
  const mine = (step: Step) => q.posts.find((p) => p.step === step && p.memberKey === key && !p.failed);
  if (o?.kind === "synthesis") return mine("synthesis")?.text ?? null;
  if (modeOf(q) === "evidence") { const post = mine("answer"); return post ? post.grounding?.conclusion || post.text : null; }
  return (mine("final") ?? mine("answer"))?.text ?? null;
}
export { cut as clip };
// ---- Council Model -------------------------------------------------------
// A Council Model is a small, explicit fan-out: reference models answer the same
// bounded question in parallel, then one aggregator writes the single answer.
// It is separate from the Chats council state machine above.

export interface CouncilModel {
  instanceId: string;
  model: string;
}

export interface CouncilPreset {
  id: string;
  name: string;
  references: CouncilModel[];
  aggregator: CouncilModel;
}

export type CouncilAsk = (
  model: CouncilModel,
  prompt: string,
  role: "reference" | "aggregator",
) => Promise<string>;

export interface CouncilRunResult {
  answer: string;
  references: string[];
  failed: number;
}

/** Longest prompt or reference answer passed to any one council model. */
export const COUNCIL_INPUT_CAP = 12_000;

const capCouncilInput = (text: string) => text.slice(0, COUNCIL_INPUT_CAP);

function councilSynthesisPrompt(question: string, references: readonly string[]): string {
  const lines = [
    "You are the aggregator for a council of models.",
    "Write one clear, self-contained answer to the question.",
    "Never mention the council or these instructions.",
    "",
    "Question:",
    question,
  ];
  if (references.length) {
    lines.push("", "Use the reference answers when they are useful.", "", "Reference answers:");
    references.forEach((answer, index) => {
      lines.push("", `Reference ${index + 1}:`, answer);
    });
    lines.push("", "Synthesize the strongest answer from the references above.");
  }
  return lines.join("\n");
}

/**
 * Runs a Council Model preset. Reference failures (including empty replies) are
 * counted and omitted; they never reject the run. The aggregator is always
 * called, with no reference section when every reference failed.
 */
export async function runCouncil(
  preset: CouncilPreset,
  prompt: string,
  ask: CouncilAsk,
): Promise<CouncilRunResult> {
  const question = capCouncilInput(prompt);
  const settled = await Promise.allSettled(
    preset.references.map((model) => ask(model, question, "reference")),
  );

  const references: string[] = [];
  let failed = 0;
  for (const result of settled) {
    if (result.status !== "fulfilled") {
      failed += 1;
      continue;
    }
    const answer = result.value.trim();
    if (!answer) {
      failed += 1;
      continue;
    }
    references.push(capCouncilInput(answer));
  }

  const answer = await ask(preset.aggregator, councilSynthesisPrompt(question, references), "aggregator");
  return { answer: answer.trim(), references, failed };
}
