// Runs one Chats question in its mode; Consensus is here: calls every member at each step at once, posts each reply the moment it
// arrives, sits out members that fail or take too long, and settles the outcome. Engine calls come in as `call`.
import type { ChatMember } from "./engines.ts";
import { seatOf } from "../../shared/model-families.ts";
import {
  answerPrompt, ballotFor, discussPrompt, memberKey, modeOf, nextStep, parseStatus, parseVote, splitDiscussion, tally, votePrompt,
  type Ballot, type Post, type Question, type Step, type StepProgress, type WebSource,
} from "./council.ts";
import { ask, MEMBER_TIMEOUT_MS, type CallFn } from "./council-ask.ts";
import { runDebate, runEvidence } from "./council-modes.ts";
import { runBoardroom, runBrainstorm, runCompare, runForecast, runPremortem, runResearch, runWorkshop } from "./council-extra.ts";

export { MEMBER_TIMEOUT_MS, type CallFn };

/** Aim for a pinned answer inside this. Round 2 only runs when the estimate says it still fits; the vote is not counted. */
export const TARGET_MS = 120_000;
/** Once 75% of a 4+ seat room has answered, remaining stragglers get this long before the step moves on. */
export const ANSWER_QUORUM_GRACE_MS = 15_000;
/** Once the first member has posted in a discussion round, the others get this long before the round moves on without
 * them; their latest final answers stand. The vote gives its last stragglers the same. */
export const DISCUSSION_GRACE_MS = 20_000;
/** Kept free at the end of the budget for the vote. */
export const VOTE_RESERVE_MS = 25_000;
/** A discussion round shorter than this is not worth starting. */
export const MIN_ROUND_MS = 15_000;
/** The vote always gets at least this long, even when the answers already ran past the budget. */
export const MIN_VOTE_MS = 20_000;

export type RunInput = {
  members: ChatMember[];
  history: { q: string; a: string }[];
  question: Question;
  call: CallFn;
  save: (q: Question) => void;
  signal: AbortSignal;
  rng?: () => number;
  now?: () => number;
  graceMs?: number;
  targetMs?: number;
  voteReserveMs?: number;
  minRoundMs?: number;
  minVoteMs?: number;
  memberTimeoutMs?: number;
  onDelta?: (memberKey: string, step: Step, delta: string) => void;
  onProgress?: (progress: StepProgress | null) => void;
  searchWeb?: (query: string) => Promise<WebSource[]>;
};

export function runQuestion(input: RunInput): Promise<Question> {
  switch (modeOf(input.question)) {
    case "evidence": return runEvidence(input);
    case "debate": return runDebate(input);
    case "research": return runResearch(input);
    case "compare": return runCompare(input);
    case "brainstorm": return runBrainstorm(input);
    case "boardroom": return runBoardroom(input);
    case "premortem": return runPremortem(input);
    case "workshop": return runWorkshop(input);
    case "forecast": return runForecast(input);
    case "consensus": return runConsensus(input);
  }
}

async function runConsensus(input: RunInput): Promise<Question> {
  const { members, call, save, signal } = input;
  const rng = input.rng ?? Math.random;
  const now = input.now ?? Date.now;
  const q = input.question;
  const keys = members.map(memberKey);
  const active = () => members.filter((m) => !q.out.includes(memberKey(m)));
  let n = q.posts.length;
  const ballots: Ballot[] = [];
  const started = now();
  /** Each member's current final answer: its first answer until a discussion reply carries a FINAL ANSWER section. */
  const latestFinal = new Map<string, string>();

  const graceMs = input.graceMs ?? DISCUSSION_GRACE_MS;
  const targetMs = input.targetMs ?? TARGET_MS;
  /** When the discussion must end so the vote still fits in the budget. */
  const discussionEnds = () => started + targetMs - (input.voteReserveMs ?? VOTE_RESERVE_MS);

  /** Asks every active member at once and posts each reply as it lands. A discussion round stops waiting the grace time
   * after its first reply, the vote the grace time after all but one voted; `decided` ends a step early (the vote, once
   * the rest cannot change it). A member cut off, or failing, in a discussion is not sat out: its latest final stands. */
  const runStep = (step: Step, promptFor: (m: ChatMember) => string, opts: { keep?: (m: ChatMember, text: string) => void; decided?: () => boolean } = {}) => new Promise<void>((resolve) => {
    q.step = step;
    save(q);
    const asked = active();
    const total = asked.length;
    const waiting = new Set(asked);
    let pending = total;
    let succeeded = 0;
    let graceUntil: number | undefined;
    let cut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cap: ReturnType<typeof setTimeout> | undefined;
    const stepAbort = new AbortController();
    const reportProgress = () => input.onProgress?.({ step, done: total - pending, total, ...(graceUntil ? { graceUntil } : {}) });
    const finish = () => {
      if (cut) return;
      cut = true;
      clearTimeout(timer);
      clearTimeout(cap);
      signal.removeEventListener("abort", finish);
      stepAbort.abort();
      if (!signal.aborted && step === "answer" && waiting.size) {
        for (const m of waiting) {
          const key = memberKey(m);
          q.posts.push({ id: `p${++n}`, at: now(), memberKey: key, step, text: "", failed: "Too slow: the step moved on" });
          if (!q.out.includes(key)) q.out.push(key);
        }
        save(q);
      }
      input.onProgress?.(null);
      resolve();
    };
    signal.addEventListener("abort", finish, { once: true });
    if (pending === 0 || signal.aborted) { finish(); return; }
    reportProgress();
    // A discussion round never runs past the time kept for the vote, however its members are doing.
    if (step.startsWith("discuss")) cap = setTimeout(finish, Math.max(0, discussionEnds() - now()));
    // The vote ends at the 2-minute mark, or after its minimum when the answers already ran long.
    if (step === "vote") cap = setTimeout(finish, Math.max(input.minVoteMs ?? MIN_VOTE_MS, started + targetMs - now()));
    for (const member of asked) void (async () => {
      const mKey = memberKey(member);
      const reply = await ask(call, member, promptFor(member), stepAbort.signal, input.memberTimeoutMs, step === "vote" ? undefined : (d) => input.onDelta?.(mKey, step, d));
      if (cut || signal.aborted) return;
      waiting.delete(member);
      const key = mKey;
      if (!("failed" in reply)) succeeded++;
      if ("failed" in reply && step === "vote") {
        // A vote that failed counts as cast for nobody, with the reason, as before.
        q.votes.push({ voter: key, label: null, why: reply.failed, failed: true });
      } else if ("failed" in reply) {
        q.posts.push({ id: `p${++n}`, at: now(), memberKey: key, step, text: "", failed: reply.failed });
        if (step === "answer" && !q.out.includes(key)) q.out.push(key);
      } else if (step === "vote") {
        opts.keep?.(member, reply.text);
      } else if (step.startsWith("discuss")) {
        const { note, final } = splitDiscussion(reply.text);
        latestFinal.set(key, final);
        q.posts.push({ id: `p${++n}`, at: now(), memberKey: key, step, text: note || "Posted a revised answer.", status: parseStatus(reply.text) });
      } else {
        if (step === "answer") latestFinal.set(key, reply.text);
        q.posts.push({ id: `p${++n}`, at: now(), memberKey: key, step, text: reply.text });
      }
      pending--;
      const answered = total - pending;
      const quorumHit = total >= 4 && answered >= Math.ceil(total * 0.75) && succeeded >= 2;
      if (pending > 0 && !opts.decided?.() && timer === undefined) {
        if (step.startsWith("discuss") || (step === "vote" && (pending === 1 || quorumHit))) {
          graceUntil = Date.now() + graceMs;
          timer = setTimeout(finish, graceMs);
        } else if (step === "answer" && quorumHit) {
          const ms = Math.min(graceMs, ANSWER_QUORUM_GRACE_MS);
          graceUntil = Date.now() + ms;
          timer = setTimeout(finish, ms);
        }
      }
      reportProgress();
      save(q);
      if (pending === 0 || opts.decided?.()) finish();
    })();
  });
  const stopped = () => { q.state = "stopped"; save(q); return q; };
  const postsOf = (...steps: Step[]) => q.posts.filter((p) => steps.includes(p.step));

  await runStep("answer", (m) => answerPrompt(input.history, q.text, members, m));
  if (signal.aborted) return stopped();
  // Fewer than two answers leaves nothing to discuss or vote on.
  if (active().length < 2) return settle();

  // What the next round reads: the first answers, the discussion so far, and everyone's current final answer.
  const discussionSoFar = (): Post[] => [
    ...postsOf("answer", "discuss1", "discuss2"),
    ...[...latestFinal].filter(([key]) => !q.out.includes(key))
      .map(([key, text]) => ({ id: `f-${key}`, at: 0, memberKey: key, step: "final" as const, text: `Current final answer:\n${text}` })),
  ];
  let step = nextStep(q, keys);
  let lastRoundMs = 0;
  while (step === "discuss1" || step === "discuss2") {
    // Not enough time left for a useful round (answers ran long), or round 2 would not fit: the vote comes next.
    const left = discussionEnds() - now();
    if (left < (input.minRoundMs ?? MIN_ROUND_MS) || (step === "discuss2" && now() - started + lastRoundMs * 1.5 > targetMs)) {
      q.shortened = true;
      break;
    }
    const round = step === "discuss1" ? 1 : 2;
    const roundStart = now();
    await runStep(step, (m) => discussPrompt(q.text, discussionSoFar(), members, m, round));
    if (signal.aborted) return stopped();
    lastRoundMs = now() - roundStart;
    step = nextStep(q, keys);
  }

  // Each member's last final answer becomes its post in the vote. No separate call: the discussion already carried it.
  q.step = "final";
  for (const member of active()) {
    const key = memberKey(member);
    const text = latestFinal.get(key);
    if (text) q.posts.push({ id: `p${++n}`, at: now(), memberKey: key, step: "final", text });
  }
  save(q);

  const finals = () => postsOf("final").filter((p) => !p.failed);
  if (finals().length >= 2) {
    const voters = active().filter((m) => finals().some((p) => p.memberKey !== memberKey(m)));
    for (const voter of voters) ballots.push(ballotFor(memberKey(voter), finals(), rng));
    const ballotOf = (m: ChatMember) => ballots.find((b) => b.voter === memberKey(m))!;
    const asked = new Set(voters.map(memberKey));
    // Settled once the leader is ahead by more than the votes still out.
    const decided = () => {
      const counts = new Map<string, number>();
      for (const vote of q.votes) {
        const key = vote.label ? ballots.find((b) => b.voter === vote.voter)?.labels[vote.label] : undefined;
        if (key && key !== vote.voter) counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const [first = 0, second = 0] = [...counts.values()].sort((x, y) => y - x);
      return first - second > asked.size - q.votes.length;
    };
    await runStep("vote", (member) => votePrompt(q.text, ballotOf(member), finals()), {
      keep: (member, text) => {
        const ballot = ballotOf(member);
        const vote = parseVote(text, Object.keys(ballot.labels));
        const chosen = vote.label ? ballot.labels[vote.label] : undefined;
        q.votes.push({ voter: memberKey(member), ...vote, ...(chosen ? { for: chosen } : {}) });
      },
      decided,
    });
    if (signal.aborted) return stopped();
  }
  return settle();

  function settle(): Question {
    const familyOf = (key: string) => {
      const m = input.members.find((x) => memberKey(x) === key);
      return m ? seatOf(m) : key;
    };
    const outcome = tally(q.votes, ballots, q.step === "answer" ? postsOf("answer") : postsOf("final"), familyOf);
    q.outcome = outcome;
    q.state = outcome.kind === "tie" || outcome.kind === "no-quorum" ? "awaiting-pick" : "done";
    save(q);
    return q;
  }
}
