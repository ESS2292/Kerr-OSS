// Runs a question in Evidence or Debate mode. Each step asks its members at once, posts each reply the moment it lands,
// and stops on the run's signal; every call is bounded by the member timeout and a step by its grace time.
import type { ChatMember } from "./engines.ts";
import { ask } from "./council-ask.ts";
import { ballotFor, memberKey, type Ballot, type Debate, type Post, type Question, type Side, type Step } from "./council.ts";
import { evidenceAnswerPrompt, isGrounded, parseGrounding, parseReview, reviewPrompt, settleEvidence } from "./council-evidence.ts";
import {
  assignRoles, FALLBACK_POSITIONS, framePrompt, MIN_DEBATERS, openingPrompt, parsePositions, parseSynthesis, rebuttalPrompt,
  synthesisPrompt, withoutVerdict,
} from "./council-debate.ts";
import type { RunInput } from "./council-run.ts";

/** After the first reply of a review, the rest get this long. */
export const REVIEW_GRACE_MS = 20_000;
/** Once 75% of a 4+ seat room has replied, stragglers get this long before the step moves on. */
export const QUORUM_GRACE_MS = 15_000;
/** Naming the two positions is one short reply. */
export const FRAME_TIMEOUT_MS = 60_000;

type Reply = { text: string } | { failed: string };

function asker(input: RunInput) {
  const { call, signal } = input;
  const now = input.now ?? Date.now;
  const q = input.question;
  let n = q.posts.length;
  const post = (p: Omit<Post, "id" | "at">) => { const full: Post = { id: `p${++n}`, at: now(), ...p }; q.posts.push(full); return full; };
  /** Asks `members` at once; `onReply` runs for each reply as it lands, and for each member cut off by the grace time. */
  const step = (name: Step, members: ChatMember[], promptFor: (m: ChatMember) => string, onReply: (m: ChatMember, r: Reply) => void, opts: { graceMs?: number; quorumGraceMs?: number; quorumReady?: () => boolean; timeoutMs?: number } = {}) =>
    new Promise<void>((resolve) => {
      q.step = name;
      input.save(q);
      const total = members.length;
      const waiting = new Set(members);
      let succeeded = 0;
      let graceUntil: number | undefined;
      const stepAbort = new AbortController();
      let done = false;
      let grace: ReturnType<typeof setTimeout> | undefined;
      const reportProgress = () => input.onProgress?.({ step: name, done: total - waiting.size, total, ...(graceUntil ? { graceUntil } : {}) });
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(grace);
        signal.removeEventListener("abort", finish);
        stepAbort.abort();
        if (!signal.aborted) for (const m of waiting) onReply(m, { failed: "Too slow: the step moved on" });
        if (!signal.aborted && waiting.size) input.save(q);
        input.onProgress?.(null);
        resolve();
      };
      signal.addEventListener("abort", finish, { once: true });
      if (!members.length || signal.aborted) { finish(); return; }
      reportProgress();
      for (const m of members) {
        const mKey = memberKey(m);
        void ask(call, m, promptFor(m), stepAbort.signal, opts.timeoutMs ?? input.memberTimeoutMs, (d) => input.onDelta?.(mKey, name, d)).then((reply) => {
          if (done) return;
          waiting.delete(m);
          if (!("failed" in reply)) succeeded++;
          onReply(m, reply);
          if (waiting.size && grace === undefined) {
            if (opts.graceMs !== undefined) {
              graceUntil = Date.now() + opts.graceMs;
              grace = setTimeout(finish, opts.graceMs);
            } else if (
              opts.quorumGraceMs !== undefined && total >= 4
              && total - waiting.size >= Math.ceil(total * 0.75) && succeeded >= 2
              && (opts.quorumReady ? opts.quorumReady() : true)
            ) {
              graceUntil = Date.now() + opts.quorumGraceMs;
              grace = setTimeout(finish, opts.quorumGraceMs);
            }
          }
          reportProgress();
          input.save(q);
          if (!waiting.size) finish();
        });
      }
    });
  const stopped = () => { q.state = "stopped"; input.save(q); return q; };
  const settle = () => { q.state = q.outcome?.kind === "tie" ? "awaiting-pick" : "done"; input.save(q); return q; };
  return { q, post, step, stopped, settle };
}

const nameIn = (members: ChatMember[]) => (key: string) => members.find((m) => memberKey(m) === key)?.label ?? key;

export async function runEvidence(input: RunInput): Promise<Question> {
  const { members, signal } = input;
  const { q, post, step, stopped, settle } = asker(input);
  const items = q.evidence ?? [];
  const active = () => members.filter((m) => !q.out.includes(memberKey(m)));

  await step("answer", active(), (m) => evidenceAnswerPrompt(input.history, q.text, items, members, m), (m, r) => {
    const key = memberKey(m);
    if ("failed" in r) { post({ memberKey: key, step: "answer", text: "", failed: r.failed }); if (!q.out.includes(key)) q.out.push(key); return; }
    post({ memberKey: key, step: "answer", text: r.text, grounding: parseGrounding(r.text, items) });
  }, { quorumGraceMs: Math.min(input.graceMs ?? QUORUM_GRACE_MS, QUORUM_GRACE_MS) });
  if (signal.aborted) return stopped();

  const answers = () => q.posts.filter((p) => p.step === "answer" && !p.failed);
  // Only members whose answer is grounded check the others: their ratings are the only ones the result counts.
  const reviewers = active().filter((m) => isGrounded(answers().find((p) => p.memberKey === memberKey(m))?.grounding));
  const ballots: Ballot[] = reviewers.map((m) => ballotFor(memberKey(m), answers(), input.rng ?? Math.random)).filter((b) => Object.keys(b.labels).length > 0);
  const ballotOf = (m: ChatMember) => ballots.find((b) => b.voter === memberKey(m))!;
  await step("review", reviewers.filter((m) => ballots.some((b) => b.voter === memberKey(m))), (m) => reviewPrompt(q.text, items, ballotOf(m), answers()), (m, r) => {
    const key = memberKey(m);
    if ("failed" in r) { post({ memberKey: key, step: "review", text: "", failed: r.failed }); return; }
    post({ memberKey: key, step: "review", text: r.text, ...parseReview(r.text, ballotOf(m)) });
  }, { graceMs: input.graceMs ?? REVIEW_GRACE_MS });
  if (signal.aborted) return stopped();

  const { outcome, report } = settleEvidence(q.posts.filter((p) => p.step === "answer"), q.posts.filter((p) => p.step === "review"), items, nameIn(members));
  q.outcome = outcome;
  q.report = report;
  return settle();
}

export async function runDebate(input: RunInput): Promise<Question> {
  const { members, signal } = input;
  const { q, post, step, stopped, settle } = asker(input);
  const member = (key: string) => members.find((m) => memberKey(m) === key)!;
  const name = nameIn(members);
  const usable = members.filter((m) => !q.out.includes(memberKey(m))).map(memberKey);
  if (usable.length < MIN_DEBATERS) {
    q.outcome = { kind: "incomplete", reason: `Debate needs at least ${MIN_DEBATERS} models that can answer; ${usable.length} could.` };
    return settle();
  }
  const roles = assignRoles(usable);
  const debate: Debate = { positions: { ...FALLBACK_POSITIONS }, framed: false, sides: roles.sides, judge: roles.judge };
  q.debate = debate;
  const sideOf = (key: string): Side => (debate.sides.A.includes(key) ? "A" : "B");
  const debaters = [...debate.sides.A, ...debate.sides.B].map(member);

  const framer = member(roles.judge ?? debate.sides.A[0]!);
  await step("frame", [framer], () => framePrompt(q.text), (m, r) => {
    const positions = "text" in r ? parsePositions(r.text) : null;
    if (positions) { debate.positions = positions; debate.framed = true; }
    post({ memberKey: memberKey(m), step: "frame", text: "text" in r ? r.text : "", ...("failed" in r ? { failed: r.failed } : {}) });
  }, { timeoutMs: Math.min(FRAME_TIMEOUT_MS, input.memberTimeoutMs ?? FRAME_TIMEOUT_MS) });
  if (signal.aborted) return stopped();

  const record = (s: Step) => (m: ChatMember, r: Reply) => {
    const key = memberKey(m);
    post({ memberKey: key, step: s, side: sideOf(key), text: "text" in r ? r.text : "", ...("failed" in r ? { failed: r.failed } : {}) });
  };
  const quorumGraceMs = Math.min(input.graceMs ?? QUORUM_GRACE_MS, QUORUM_GRACE_MS);
  await step("opening", debaters, (m) => openingPrompt(input.history, q.text, debate.positions, sideOf(memberKey(m)), m), record("opening"), {
    quorumGraceMs,
    quorumReady: () => q.posts.some((p) => p.step === "opening" && !p.failed && p.side === "A") && q.posts.some((p) => p.step === "opening" && !p.failed && p.side === "B"),
  });
  if (signal.aborted) return stopped();
  const said = (s: Step, side?: Side) => q.posts.filter((p) => p.step === s && !p.failed && (!side || p.side === side));
  const silent = (["A", "B"] as const).filter((side) => !said("opening", side).length);
  if (silent.length) {
    q.outcome = { kind: "incomplete", reason: `Side ${silent.join(" and ")} made no opening statement, so there was no debate to continue.` };
    return settle();
  }

  const opened = debaters.filter((m) => said("opening").some((p) => p.memberKey === memberKey(m)));
  await step("rebuttal", opened, (m) => {
    const side = sideOf(memberKey(m));
    return rebuttalPrompt(q.text, debate.positions, side, m, said("opening", side === "A" ? "B" : "A").map((p) => ({ name: name(p.memberKey), text: p.text })));
  }, record("rebuttal"), { quorumGraceMs });
  if (signal.aborted) return stopped();

  const quoted = (s: Step) => said(s).map((p) => ({ side: p.side!, name: name(p.memberKey), text: p.text }));
  const writers: { m: ChatMember; independent: boolean }[] = [
    ...(roles.judge ? [{ m: member(roles.judge), independent: true }] : []),
    { m: opened[0]!, independent: false },
  ];
  for (const { m, independent } of writers) {
    let wrote = false;
    await step("synthesis", [m], () => synthesisPrompt(q.text, debate, quoted("opening"), quoted("rebuttal"), independent), (_m, r) => {
      if ("failed" in r) { post({ memberKey: memberKey(m), step: "synthesis", text: "", failed: r.failed }); return; }
      const text = independent ? r.text : withoutVerdict(r.text);
      post({ memberKey: memberKey(m), step: "synthesis", text });
      debate.synthesis = parseSynthesis(text, independent);
      q.outcome = { kind: "synthesis", memberKey: memberKey(m), independent };
      wrote = true;
    });
    if (signal.aborted) return stopped();
    if (wrote) return settle();
  }
  q.outcome = { kind: "incomplete", reason: "No model wrote the synthesis; the openings and rebuttals above are the whole debate." };
  return settle();
}
