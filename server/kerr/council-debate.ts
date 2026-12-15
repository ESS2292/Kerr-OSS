// Debate mode: two sides argue opposing positions through an opening and a rebuttal, then a neutral synthesis. A member
// who argued neither side writes it as an independent judge; without one, a debater writes a summary that claims no verdict.
import type { ChatMember } from "./engines.ts";
import { clip, quoteLimit, type Debate, type Side, type Synthesis } from "./council.ts";

export const MIN_DEBATERS = 2;

/** With three or more members the last one judges; the rest alternate sides, A first. */
export function assignRoles(keys: string[]): { sides: Record<Side, string[]>; judge: string | null } {
  const judge = keys.length > MIN_DEBATERS ? keys.at(-1)! : null;
  const debaters = judge ? keys.slice(0, -1) : keys;
  return { sides: { A: debaters.filter((_, i) => i % 2 === 0), B: debaters.filter((_, i) => i % 2 === 1) }, judge };
}

export const FALLBACK_POSITIONS: Record<Side, string> = {
  A: "Yes: argue for the proposal or claim in the question.",
  B: "No: argue against it, or for the strongest alternative.",
};

export function framePrompt(question: string): string {
  return [
    "Two models will debate this question. Name the two strongest opposing positions a reasonable person could hold on it.",
    "Each position is one sentence, stated as that side would state it. Do not argue either one yet.",
    "",
    `Question: ${question}`,
    "",
    "Reply in exactly this form:",
    "POSITION A: <one sentence>",
    "POSITION B: <one sentence>",
  ].join("\n");
}

export function parsePositions(text: string): Record<Side, string> | null {
  const read = (side: Side) => new RegExp(`^[\\s>*_#-]*position\\s+${side}[\\s*_]*:[\\s*_]*(.+)$`, "im").exec(text)?.[1]?.replace(/[*_]+$/g, "").trim();
  const A = read("A"), B = read("B");
  return A && B && A.toLowerCase() !== B.toLowerCase() ? { A: A.slice(0, 400), B: B.slice(0, 400) } : null;
}

const other = (side: Side): Side => (side === "A" ? "B" : "A");

export function openingPrompt(history: { q: string; a: string }[], question: string, positions: Record<Side, string>, side: Side, self: ChatMember): string {
  const earlier = history.length ? ["Earlier in this chat:", ...history.flatMap((h) => [`Question: ${clip(h.q)}`, `Settled answer: ${clip(h.a)}`]), ""] : [];
  return [
    `You are ${self.label}, debating side ${side}. Argue it as well as it can be argued, whatever you would conclude yourself.`,
    "This is the opening statement: make your case, concede nothing yet. Lead with the position, then at most five numbered arguments.",
    "",
    ...earlier,
    `Question: ${question}`,
    `Your position (side ${side}): ${positions[side]}`,
    `The other side (side ${other(side)}): ${positions[other(side)]}`,
  ].join("\n");
}

export function rebuttalPrompt(question: string, positions: Record<Side, string>, side: Side, self: ChatMember, opposing: { name: string; text: string }[]): string {
  const limit = quoteLimit(opposing.length);
  return [
    `You are ${self.label}, debating side ${side}: ${positions[side]}`,
    `Question: ${question}`,
    "",
    `The opening statement${opposing.length > 1 ? "s" : ""} for side ${other(side)} (${positions[other(side)]}):`,
    ...opposing.flatMap((o) => ["", `${o.name}:`, clip(o.text, limit)]),
    "",
    "This is your rebuttal. Reply in exactly this form:",
    "STRONGEST OPPOSING ARGUMENT: <the other side's best point, stated fairly>",
    "RESPONSE: <your direct answer to that point>",
    "WHAT STILL STANDS: <your side's points that survive>",
  ].join("\n");
}

export function synthesisPrompt(question: string, debate: Pick<Debate, "positions">, openings: { side: Side; name: string; text: string }[], rebuttals: { side: Side; name: string; text: string }[], independent: boolean): string {
  const limit = quoteLimit(openings.length + rebuttals.length);
  const block = (title: string, posts: typeof openings) => [title, ...posts.flatMap((p) => ["", `${p.name} (side ${p.side}):`, clip(p.text, limit)])];
  return [
    independent
      ? "You did not argue either side of this debate. Write a neutral synthesis of it."
      : "Write a neutral summary of this debate. You argued one side, so do not pick a winner and do not give a verdict.",
    `Question: ${question}`,
    `Side A: ${debate.positions.A}`,
    `Side B: ${debate.positions.B}`,
    "",
    ...block("Opening statements:", openings),
    "",
    ...block("Rebuttals:", rebuttals),
    "",
    "Reply in exactly this form:",
    "STRONGEST FOR A: <side A's best points after the rebuttals>",
    "STRONGEST FOR B: <side B's best points after the rebuttals>",
    "AGREEMENT: <what both sides accept>",
    "UNRESOLVED: <what remains open, and what would settle it>",
    ...(independent ? ["VERDICT: <which side the arguments favour and why, or `none` if neither clearly does>"] : []),
  ].join("\n");
}

const SECTIONS = ["strongest for a", "strongest for b", "agreement", "unresolved", "verdict"] as const;

/** Splits a synthesis into its sections. A verdict is kept only from an independent judge, and `none` is no verdict. */
export function parseSynthesis(text: string, independent: boolean): Synthesis {
  const marks = SECTIONS.flatMap((name) => {
    const m = new RegExp(`^[\\s>*_#-]*${name}[\\s*_]*:[\\s*_]*`, "im").exec(text);
    return m ? [{ name, start: m.index, body: m.index + m[0].length }] : [];
  }).sort((x, y) => x.start - y.start);
  const read = (name: (typeof SECTIONS)[number]) => {
    const i = marks.findIndex((m) => m.name === name);
    if (i < 0) return "";
    return text.slice(marks[i]!.body, marks[i + 1]?.start ?? text.length).trim();
  };
  const verdict = read("verdict").replace(/[*_`]/g, "").trim();
  return {
    forA: read("strongest for a"), forB: read("strongest for b"), agree: read("agreement"),
    unresolved: marks.length ? read("unresolved") : text.trim(),
    ...(independent && verdict && !/^none\.?$/i.test(verdict) ? { verdict } : {}),
  };
}

/** A summary by a debater is shown without any verdict it added anyway. */
export function withoutVerdict(text: string): string {
  const m = /^[\s>*_#-]*verdict[\s*_]*:/im.exec(text);
  if (!m) return text;
  const next = /^[\s>*_#-]*(?:strongest for [ab]|agreement|unresolved)[\s*_]*:/im.exec(text.slice(m.index + m[0].length));
  return (text.slice(0, m.index) + (next ? text.slice(m.index + m[0].length + next.index) : "")).trim();
}
