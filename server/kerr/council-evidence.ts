// Evidence mode: every member answers from the same numbered evidence, members with grounded answers check each other's
// citations, and the result follows from support, never from how many members gave an answer.
import type { ChatMember } from "./engines.ts";
import {
  clip, quoteLimit,
  type Ballot, type Claim, type EvidenceItem, type EvidenceReport, type EvidenceStatus, type Grounding, type Outcome, type Post, type Rating,
} from "./council.ts";

export const MAX_EVIDENCE_ITEMS = 20;
export const MAX_EVIDENCE_ITEM = 20_000;
export const MAX_EVIDENCE_TOTAL = 60_000;
const EVIDENCE_IN_PROMPT = 30_000;

/** Validates evidence as sent by the page; numbers it E1, E2, … in the order given. */
export function readEvidence(raw: unknown): { items: EvidenceItem[] } | { error: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { error: "Evidence mode needs at least one piece of evidence" };
  if (raw.length > MAX_EVIDENCE_ITEMS) return { error: `Up to ${MAX_EVIDENCE_ITEMS} pieces of evidence` };
  const items: EvidenceItem[] = [];
  let total = 0;
  for (const [i, entry] of raw.entries()) {
    const e = entry as { text?: unknown; label?: unknown } | null;
    const text = typeof e?.text === "string" ? e.text.trim() : "";
    if (!text) return { error: `Evidence ${i + 1} is empty` };
    if (text.length > MAX_EVIDENCE_ITEM) return { error: `Evidence ${i + 1} is over ${MAX_EVIDENCE_ITEM.toLocaleString("en-US")} characters` };
    if (e?.label !== undefined && typeof e.label !== "string") return { error: `Evidence ${i + 1} has a label that is not text` };
    total += text.length;
    const label = typeof e?.label === "string" ? e.label.trim().slice(0, 120) : "";
    items.push({ id: `E${i + 1}`, ...(label ? { label } : {}), text });
  }
  if (total > MAX_EVIDENCE_TOTAL) return { error: `Evidence is over ${MAX_EVIDENCE_TOTAL.toLocaleString("en-US")} characters in all` };
  return { items };
}

export function evidenceBlock(items: EvidenceItem[]): string {
  const each = Math.max(1000, Math.floor(EVIDENCE_IN_PROMPT / Math.max(1, items.length)));
  return items.map((e) => `[${e.id}]${e.label ? ` ${e.label}` : ""}\n${clip(e.text, each)}`).join("\n\n");
}

export function evidenceAnswerPrompt(history: { q: string; a: string }[], question: string, items: EvidenceItem[], members: ChatMember[], self: ChatMember): string {
  const earlier = history.length ? ["Earlier in this chat:", ...history.flatMap((h) => [`Question: ${clip(h.q)}`, `Settled answer: ${clip(h.a)}`]), ""] : [];
  return [
    `You are ${self.label}, one of ${members.length} models answering from the same evidence: ${members.map((m) => m.label).join(", ")}.`,
    "Answer from the evidence below. Keep what it supports apart from what you assume, and cite every supported claim by its ID.",
    "If the evidence does not answer the question, or its items conflict, say so in the conclusion instead of guessing.",
    "",
    ...earlier,
    `Question: ${question}`,
    "",
    "Evidence:",
    evidenceBlock(items),
    "",
    "Reply in exactly this form:",
    "CONCLUSION: <your answer, complete and standalone>",
    "CLAIMS:",
    "- <a claim the evidence supports> [E1]",
    "- <a claim you assume, which the evidence does not show> [ASSUMPTION]",
    "EVIDENCE: sufficient | insufficient | contradictory",
  ].join("\n");
}

const MARK = (name: string) => new RegExp(`^[\\s>*_#-]*${name}[\\s*_]*:[\\s*_]*`, "im");
const STATUS = /^[\s>*_`#-]*evidence[\s*_`]*:\s*\**\s*(sufficient|insufficient|contradictory)\b/gim;

function claimsOf(block: string): Claim[] {
  const claims: Claim[] = [];
  for (const line of block.split("\n")) {
    const item = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/.exec(line);
    if (!item) continue;
    const refs = new Set<string>();
    for (const bracket of item[1]!.matchAll(/\[([^\]]*)\]/g)) for (const ref of bracket[1]!.matchAll(/\bE\s*(\d+)\b/gi)) refs.add(`E${Number(ref[1])}`);
    const text = item[1]!.replace(/\s*\[[^\]]*\]/g, "").trim();
    if (text) claims.push({ text, refs: [...refs] });
  }
  return claims;
}

/** Reads a reply in the answer form. A model that ignores the form gets a conclusion and no supported claims. */
export function parseGrounding(text: string, items: EvidenceItem[]): Grounding {
  const statuses = [...text.matchAll(STATUS)];
  const status = (statuses.at(-1)?.[1]?.toLowerCase() ?? "unstated") as EvidenceStatus;
  const body = text.replace(STATUS, "").trim();
  const claimsAt = MARK("claims").exec(body);
  const conclusionAt = MARK("conclusion").exec(body);
  const head = claimsAt ? body.slice(0, claimsAt.index) : body;
  const conclusion = (conclusionAt && (!claimsAt || conclusionAt.index < claimsAt.index) ? head.slice(conclusionAt.index + conclusionAt[0].length) : head).trim();
  const claims = claimsAt ? claimsOf(body.slice(claimsAt.index + claimsAt[0].length)) : [];
  const ids = new Set(items.map((e) => e.id));
  const invalidRefs = [...new Set(claims.flatMap((c) => c.refs).filter((ref) => !ids.has(ref)))];
  return { conclusion, claims, invalidRefs, status };
}

/** Grounded: a conclusion, at least one claim citing real evidence, no citation of evidence that does not exist, and the
 * member did not itself report the evidence as insufficient or contradictory. */
export function isGrounded(g: Grounding | undefined): boolean {
  return Boolean(g && g.conclusion && g.invalidRefs.length === 0 && g.status !== "insufficient" && g.status !== "contradictory"
    && g.claims.some((c) => c.refs.length > 0));
}

export function reviewPrompt(question: string, items: EvidenceItem[], ballot: Ballot, answers: Post[]): string {
  const limit = quoteLimit(Object.keys(ballot.labels).length);
  const text = (key: string) => clip(answers.find((p) => p.memberKey === key)?.text ?? "", limit);
  return [
    `Question: ${question}`,
    "",
    "Evidence:",
    evidenceBlock(items),
    "",
    "Below are other models' answers, labelled. Check each one against the evidence: does the evidence it cites say what it claims?",
    ...Object.entries(ballot.labels).flatMap(([label, key]) => ["", `Answer ${label}:`, text(key)]),
    "",
    "Reply with one line per answer, `A: supported`, `A: partly` or `A: unsupported`, then a short reason on the same line.",
    "Then one line `CONTRADICTIONS:` naming evidence items that conflict with each other, or `CONTRADICTIONS: none`.",
  ].join("\n");
}

export function parseReview(text: string, ballot: Ballot): { ratings: Record<string, Rating>; contradictions?: string } {
  const ratings: Record<string, Rating> = {};
  for (const m of text.matchAll(/^[\s*_>-]*(?:answer\s+)?([A-Z])[\s*_]*[:.)–-]+[\s*_]*(supported|partly|partially supported|partial|unsupported|not supported)\b/gim)) {
    const key = ballot.labels[m[1]!.toUpperCase()];
    if (!key || ratings[key]) continue;
    const word = m[2]!.toLowerCase();
    ratings[key] = word === "supported" ? "supported" : word.startsWith("part") ? "partly" : "unsupported";
  }
  const line = /^[\s*_>-]*contradictions[\s*_]*:\s*(.*)$/im.exec(text)?.[1]?.replace(/[*_`]/g, "").trim();
  return { ratings, ...(line && !/^(none|no|n\/a)\.?$/i.test(line) ? { contradictions: line.slice(0, 400) } : {}) };
}

const SCORE: Record<Rating, number> = { supported: 1, partly: 0.5, unsupported: 0 };

/** The Evidence-mode result. Only reviewers whose own answer is grounded are counted, so members who share an
 * unsupported answer cannot vote each other in or a supported one out. */
export function settleEvidence(answers: Post[], reviews: Post[], items: EvidenceItem[], nameOf: (key: string) => string): { outcome: Outcome; report: EvidenceReport } {
  const answered = answers.filter((p) => !p.failed && p.grounding);
  const reported = {
    insufficient: answered.filter((p) => p.grounding!.status === "insufficient").length,
    contradictory: answered.filter((p) => p.grounding!.status === "contradictory").length,
    of: answered.length,
  };
  const grounded = new Set(answered.filter((p) => isGrounded(p.grounding)).map((p) => p.memberKey));
  const counted = reviews.filter((r) => !r.failed && grounded.has(r.memberKey));
  const support = new Map<string, { score: number | null; reviews: number; rejected: boolean }>();
  for (const key of grounded) {
    const ratings = counted.filter((r) => r.memberKey !== key).map((r) => r.ratings?.[key]).filter((x): x is Rating => Boolean(x));
    const score = ratings.length ? ratings.reduce((sum, r) => sum + SCORE[r], 0) / ratings.length : null;
    support.set(key, { score, reviews: ratings.length, rejected: ratings.filter((r) => r === "unsupported").length * 2 > ratings.length && ratings.length > 0 });
  }
  const candidates = answered.filter((p) => grounded.has(p.memberKey) && !support.get(p.memberKey)!.rejected);
  const unsupported = answered.filter((p) => !candidates.includes(p)).map((p) => p.memberKey);
  const validIds = new Set(items.map((e) => e.id));
  const refsOf = (posts: Post[]) => [...new Set(posts.flatMap((p) => p.grounding!.claims.flatMap((c) => c.refs)).filter((r) => validIds.has(r)))]
    .sort((x, y) => Number(x.slice(1)) - Number(y.slice(1)));
  const unresolvedOf = (posts: Post[]) => {
    const out: string[] = [];
    for (const p of posts) for (const c of p.grounding!.claims) if (!c.refs.length) out.push(`${nameOf(p.memberKey)} assumes: ${c.text}`);
    for (const p of answered) if (p.grounding!.invalidRefs.length) out.push(`${nameOf(p.memberKey)} cited ${p.grounding!.invalidRefs.join(", ")}, which ${p.grounding!.invalidRefs.length === 1 ? "is" : "are"} not in the evidence`);
    for (const r of reviews) if (!r.failed && r.contradictions) out.push(`${nameOf(r.memberKey)} found a conflict: ${r.contradictions}`);
    for (const p of answered) if (p.grounding!.status === "insufficient" || p.grounding!.status === "contradictory") out.push(`${nameOf(p.memberKey)} found the evidence ${p.grounding!.status}`);
    return [...new Set(out)].slice(0, 16);
  };
  const report = (picked: Post[]): EvidenceReport => ({ references: refsOf(picked), unresolved: unresolvedOf(picked), unsupported, reported });

  if (!answered.length) return { outcome: { kind: "none" }, report: report([]) };
  if ((reported.insufficient + reported.contradictory) * 2 > reported.of) {
    const reason = reported.contradictory > 0 && reported.contradictory >= reported.insufficient ? "contradictory" : "insufficient";
    return { outcome: { kind: "unresolved", reason }, report: report(answered) };
  }
  if (!candidates.length) return { outcome: { kind: "unresolved", reason: "unsupported" }, report: report(answered) };
  const rank = (p: Post) => ({ score: support.get(p.memberKey)!.score ?? 0.5, cited: p.grounding!.claims.filter((c) => c.refs.length).length });
  const top = candidates.map(rank).reduce((a, b) => (b.score > a.score || (b.score === a.score && b.cited > a.cited) ? b : a));
  const best = candidates.filter((p) => { const r = rank(p); return r.score === top.score && r.cited === top.cited; });
  if (best.length > 1) return { outcome: { kind: "tie", memberKeys: best.map((p) => p.memberKey), votes: 0, basis: "evidence" }, report: report(best) };
  const winner = best[0]!;
  const s = support.get(winner.memberKey)!;
  return { outcome: { kind: "grounded", memberKey: winner.memberKey, support: s.score, reviews: s.reviews }, report: report([winner]) };
}

