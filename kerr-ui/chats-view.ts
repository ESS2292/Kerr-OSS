// How a Chats question reads as a channel: the question, then every post in the order it arrived. Consensus gets a
// divider when the discussion ends, then the final answers; Evidence and Debate get one before each stage. Votes stay
// out of the channel; the result card shows them.
import { memberKey, modeOf, type ChatMember, type Post, type Question, type Side, type Step } from "./chats-client";
import { signatureOf, spreadHue } from "./model-signature";

export type Row =
  | { kind: "question"; id: string; text: string; at: number }
  | { kind: "post"; id: string; memberKey: string; step: Step; text: string; at: number; failed?: string; side?: Side }
  | { kind: "divider"; id: string; text: string };

const STATUS_LINE = /\n?\s*`?status:\s*(agree|revise)`?\s*$/i;

/** The chat list title, with the time that separates repeat questions. */
export function chatTitle(title: string, at: number): string { return chatTitleAt(title, at); }

/** The time on a chat list row, which separates repeat questions. */
export function chatTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function chatTitleAt(title: string, at: number): string {
  const time = new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return `${title} · ${time}`;
}

const STAGE: Partial<Record<Step, string>> = {
  answer: "answers from the evidence", review: "cross-check of citations",
  frame: "positions", opening: "opening statements", rebuttal: "rebuttals", synthesis: "synthesis",
  remix: "remixed ideas", rank: "top 5 shortlist", lens: "boardroom lenses", brief: "decision brief",
  risks: "failure modes", draft: "first draft", critique: "peer critiques", polish: "final polish",
  estimate: "round 1 estimates", revise: "round 2 revised estimates", search: "live web search",
};

export function rows(q: Question): Row[] {
  const out: Row[] = [{ kind: "question", id: `${q.id}-q`, text: q.text, at: q.at }];
  if (modeOf(q) !== "consensus") {
    let stage: Step | null = null;
    for (const p of q.posts) {
      if (p.step !== stage) {
        stage = p.step;
        const m = modeOf(q);
        const label = p.step === "answer" && m === "compare" ? "side-by-side answers"
          : p.step === "answer" && m === "brainstorm" ? "initial ideas"
            : p.step === "answer" && m === "research" ? "cited web answers"
              : (STAGE[p.step] ?? p.step);
        out.push({ kind: "divider", id: `${q.id}-${p.step}`, text: label });
      }
      out.push({ kind: "post", id: p.id, memberKey: p.memberKey, step: p.step, text: p.text, at: p.at, ...(p.failed ? { failed: p.failed } : {}), ...(p.side ? { side: p.side } : {}) });
    }
    return out;
  }
  const visible = q.posts.filter((p) => p.step !== "vote");
  const firstFinal = visible.findIndex((p) => p.step === "final");
  const rounds = new Set(visible.filter((p) => p.step === "discuss1" || p.step === "discuss2").map((p) => p.step)).size;
  visible.forEach((p: Post, i) => {
    if (i === firstFinal) out.push({ kind: "divider", id: `${q.id}-div`, text: `discussion done · ${rounds} ${rounds === 1 ? "round" : "rounds"}` });
    out.push({ kind: "post", id: p.id, memberKey: p.memberKey, step: p.step, text: p.step.startsWith("discuss") ? p.text.replace(STATUS_LINE, "").trim() : p.text, at: p.at, ...(p.failed ? { failed: p.failed } : {}) });
  });
  return out;
}

/** A monogram and a colour. A known model family (Claude, ChatGPT, Gemini, Grok...) always wears its signature colour;
 * other members of a chat pass their position, so each gets a clearly different hue (golden-angle spacing); anyone else
 * gets a hue from their name. */
export function badge(label: string, index?: number): { text: string; hue: number; sat: number } {
  const words = label.trim().split(/\s+/).filter(Boolean);
  const text = words.slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
  // A known model family wears its signature colour everywhere; anything else gets a spread hue.
  const signature = signatureOf(label);
  if (signature) return { text, hue: signature.hue, sat: signature.sat };
  return { text, hue: spreadHue(label, index), sat: 70 };
}

const grounded = (p: Post | undefined) => Boolean(p?.grounding && p.grounding.conclusion && !p.grounding.invalidRefs.length
  && p.grounding.status !== "insufficient" && p.grounding.status !== "contradictory" && p.grounding.claims.some((c) => c.refs.length));

/** Who the current step of a running question is still waiting on. */
export function waitingOn(q: Question, members: ChatMember[]): string[] {
  if (q.state !== "running") return [];
  const keys = members.map(memberKey).filter((key) => !q.out.includes(key));
  const posted = (key: string) => q.posts.some((p) => p.step === q.step && p.memberKey === key);
  const d = q.debate;
  const asked = (() => {
    switch (q.step) {
      case "vote": return keys.filter((key) => !q.votes.some((v) => v.voter === key));
      case "review": return keys.filter((key) => grounded(q.posts.find((p) => p.step === "answer" && p.memberKey === key)));
      case "frame": return d ? [d.judge ?? d.sides.A[0]!] : [];
      case "opening": return d ? [...d.sides.A, ...d.sides.B] : [];
      case "rebuttal": return keys.filter((key) => q.posts.some((p) => p.step === "opening" && p.memberKey === key && !p.failed));
      case "synthesis": {
        const tried = q.posts.filter((p) => p.step === "synthesis").map((p) => p.memberKey);
        const first = q.posts.find((p) => p.step === "opening" && !p.failed)?.memberKey;
        const next = [d?.judge, first].find((key) => key && !tried.includes(key));
        return next ? [next] : [];
      }
      case "draft": return keys.length ? [keys[0]!] : [];
      case "critique": {
        const drafter = q.posts.find((p) => p.step === "draft" && !p.failed)?.memberKey;
        return drafter ? keys.filter((k) => k !== drafter) : keys;
      }
      case "rank":
      case "brief":
      case "polish": {
        const tried = q.posts.filter((p) => p.step === q.step).map((p) => p.memberKey);
        const next = keys.find((k) => !tried.includes(k));
        return next ? [next] : [];
      }
      default: return keys;
    }
  })();
  return q.step === "vote" ? asked : asked.filter((key) => !posted(key));
}

/** The debate's tug of war, -1 (side A pulling) to 1 (side B): openings and rebuttals land as pulls, the latest one
 * strongest; once the synthesis is in, the rope settles in the middle. A picture of the exchange, not a verdict. */
export function tug(q: Pick<Question, "posts" | "state">): number {
  const pulls = q.posts.filter((p) => !p.failed && p.side && (p.step === "opening" || p.step === "rebuttal"));
  if (!pulls.length || q.posts.some((p) => p.step === "synthesis" && !p.failed)) return 0;
  let lean = 0;
  pulls.forEach((p, i) => { lean += (p.side === "A" ? -1 : 1) * (0.5 + (i + 1) / pulls.length); });
  const last = pulls.at(-1)!;
  return Math.max(-0.85, Math.min(0.85, lean / (pulls.length * 1.5) * 0.6 + (last.side === "A" ? -0.25 : 0.25)));
}
export type TurnoutRow = { key: string; status: "supported" | "voted-other" | "same-family" | "abstained" | "failed" | "no-vote"; detail: string };

/** Each seat's part in the vote, for "How the room voted": whose vote counted, whose did not and why. */
export function turnoutRows(q: Pick<Question, "votes" | "posts" | "out" | "outcome">, nameOf: (key: string) => string): TurnoutRow[] {
  const o = q.outcome;
  const winner = o?.kind === "winner" ? o.memberKey : null;
  const sameFamily = new Set(o && "sameFamily" in o ? o.sameFamily ?? [] : []);
  const seats = [...new Set([...q.posts.map((p) => p.memberKey), ...q.votes.map((v) => v.voter), ...q.out])];
  return seats.map((key): TurnoutRow => {
    const vote = q.votes.find((v) => v.voter === key);
    if (!vote) return { key, status: "no-vote", detail: q.out.includes(key) ? "Sat out before the vote" : "Was not asked to vote" };
    if (vote.failed) return { key, status: "failed", detail: `Vote failed: ${vote.why || "no reply"}` };
    if (!vote.label || !vote.for) return { key, status: "abstained", detail: vote.why ? `Abstained: ${vote.why}` : "Abstained" };
    if (sameFamily.has(key)) return { key, status: "same-family", detail: `Voted for ${nameOf(vote.for)}; not counted, its model family already voted` };
    if (vote.for === winner) return { key, status: "supported", detail: "Supported this answer" };
    return { key, status: "voted-other", detail: `Voted for ${nameOf(vote.for)}` };
  });
}

/** One line for the verdict: how many families voted against what a verdict needs. */
export function turnoutLine(o: { families?: number; counted?: number; quorum?: number } | undefined): string | null {
  if (!o || o.families === undefined || o.counted === undefined || o.quorum === undefined) return null;
  return `${o.counted} of ${o.families} model ${o.families === 1 ? "family" : "families"} voted · ${o.quorum} needed`;
}
