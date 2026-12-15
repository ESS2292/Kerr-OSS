// Six additional pure-Chats council protocols: Quick Compare, Brainstorm, Boardroom, Premortem, Workshop, and Forecast.
// Every mode uses bounded parallel calls, streams posts as they land, respects abort signals, and settles cleanly.
import type { ChatMember } from "./engines.ts";
import { ask } from "./council-ask.ts";
import {
  answerPrompt, clip, memberKey, quoteLimit,
  type ForecastEstimate, type Post, type Question, type Step,
} from "./council.ts";
import { searchWebSources, type WebSource } from "./web-research.ts";
import type { RunInput } from "./council-run.ts";

const STEP_GRACE_MS = 20_000;
const QUORUM_GRACE_MS = 15_000;
const COMPARE_QUORUM_GRACE_MS = 10_000;

export const BOARDROOM_LENSES: readonly string[] = [
  "Strategist",
  "Skeptic",
  "Numbers / ROI",
  "Practical Execution",
  "Long-Term Risk",
  "Wildcard",
  "Customer Voice",
  "Operations",
  "Growth",
  "Contrarian",
  "Trust & Ethics",
  "Systems Thinker",
];

type Reply = { text: string } | { failed: string };

function runner(input: RunInput) {
  const { call, signal } = input;
  const now = input.now ?? Date.now;
  const q = input.question;
  let n = q.posts.length;
  const post = (p: Omit<Post, "id" | "at">) => {
    const full: Post = { id: `p${++n}`, at: now(), ...p };
    q.posts.push(full);
    return full;
  };
  const step = (
    name: Step,
    members: ChatMember[],
    promptFor: (m: ChatMember) => string,
    onReply: (m: ChatMember, r: Reply) => void,
    opts: { graceMs?: number; quorumGraceMs?: number; timeoutMs?: number } = {},
  ) =>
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
  const settle = () => { q.state = "done"; input.save(q); return q; };
  return { q, post, step, stopped, settle };
}

const nameOf = (members: readonly ChatMember[], key: string) => {
  const m = members.find((x) => memberKey(x) === key);
  return m ? (m.seatName ? `${m.seatName} (${m.label})` : m.label) : key;
};

const historyLines = (history: { q: string; a: string }[]) =>
  history.length
    ? ["Earlier in this chat:", ...history.flatMap((h) => [`Question: ${clip(h.q, 2000)}`, `Settled: ${clip(h.a, 2000)}`]), ""]
    : [];

function quotePosts(posts: readonly Post[], members: readonly ChatMember[], roleMap?: Record<string, string>): string {
  const ok = posts.filter((p) => !p.failed);
  const limit = quoteLimit(ok.length);
  return ok
    .map((p) => {
      const role = roleMap?.[p.memberKey];
      const head = role ? `${nameOf(members, p.memberKey)} [${role}]` : nameOf(members, p.memberKey);
      return `${head}:\n${clip(p.text, limit)}`;
    })
    .join("\n\n");
}

/** Tries candidate synthesizer seats in order until one produces a non-empty summary. */
async function synthesizeWithFallback(
  run: ReturnType<typeof runner>,
  candidates: ChatMember[],
  stepName: Step,
  title: string,
  promptFor: (m: ChatMember) => string,
  signal: AbortSignal,
): Promise<boolean> {
  for (const m of candidates) {
    let wrote = false;
    await run.step(stepName, [m], () => promptFor(m), (_m, r) => {
      const key = memberKey(m);
      if ("failed" in r) { run.post({ memberKey: key, step: stepName, text: "", failed: r.failed }); return; }
      run.post({ memberKey: key, step: stepName, text: r.text });
      run.q.outcome = { kind: "summary", memberKey: key, title, step: stepName };
      wrote = true;
    });
    if (signal.aborted) return false;
    if (wrote) return true;
  }
  return false;
}

/** 1. Quick Compare: 1 fast parallel round, zero discussion or voting. User can pin any card or escalate. */
export async function runCompare(input: RunInput): Promise<Question> {
  const { members, signal } = input;
  const run = runner(input);
  const active = members.filter((m) => !run.q.out.includes(memberKey(m)));

  await run.step("answer", active, (m) => answerPrompt(input.history, run.q.text, members, m), (m, r) => {
    const key = memberKey(m);
    if ("failed" in r) {
      run.post({ memberKey: key, step: "answer", text: "", failed: r.failed });
      if (!run.q.out.includes(key)) run.q.out.push(key);
      return;
    }
    run.post({ memberKey: key, step: "answer", text: r.text });
  }, { quorumGraceMs: Math.min(input.graceMs ?? COMPARE_QUORUM_GRACE_MS, COMPARE_QUORUM_GRACE_MS) });
  if (signal.aborted) return run.stopped();

  const answered = run.q.posts.filter((p) => p.step === "answer" && !p.failed).map((p) => p.memberKey);
  run.q.outcome = answered.length ? { kind: "compare", memberKeys: answered } : { kind: "none" };
  return run.settle();
}

/** 2. Brainstorm: Diverge (non-cliché pitches) -> Remix best seeds -> Ranked Top 5 shortlist. */
export async function runBrainstorm(input: RunInput): Promise<Question> {
  const { members, signal } = input;
  const run = runner(input);
  const active = () => members.filter((m) => !run.q.out.includes(memberKey(m)));

  await run.step("answer", active(), (m) => [
    ...historyLines(input.history),
    `You are ${nameOf(members, memberKey(m))} in a ${members.length}-model Brainstorm room.`,
    "Pitch 2 to 3 bold, concrete, non-obvious ideas. Avoid generic clichés and safe filler. Give each idea a punchy title and 1-2 lines on why it stands out.",
    "",
    `Prompt: ${run.q.text}`,
  ].join("\n"), (m, r) => {
    const key = memberKey(m);
    if ("failed" in r) { run.post({ memberKey: key, step: "answer", text: "", failed: r.failed }); if (!run.q.out.includes(key)) run.q.out.push(key); return; }
    run.post({ memberKey: key, step: "answer", text: r.text });
  }, { quorumGraceMs: Math.min(input.graceMs ?? QUORUM_GRACE_MS, QUORUM_GRACE_MS) });
  if (signal.aborted) return run.stopped();

  const seeds = run.q.posts.filter((p) => p.step === "answer" && !p.failed);
  if (!seeds.length) { run.q.outcome = { kind: "none" }; return run.settle(); }

  const remixerPool = active();
  if (remixerPool.length >= 2) {
    await run.step("remix", remixerPool, (m) => {
      const others = seeds.filter((p) => p.memberKey !== memberKey(m));
      return [
        `Prompt: ${run.q.text}`,
        "",
        "Other seats' pitches:",
        quotePosts(others, members),
        "",
        "Pick the 1-2 sharpest seeds from OTHER seats (name them), remix or combine them into a stronger upgraded idea, and cut weak fluff. Keep it crisp.",
      ].join("\n");
    }, (m, r) => {
      const key = memberKey(m);
      run.post({ memberKey: key, step: "remix", text: "text" in r ? r.text : "", ...("failed" in r ? { failed: r.failed } : {}) });
    }, { graceMs: input.graceMs ?? STEP_GRACE_MS });
    if (signal.aborted) return run.stopped();
  }

  const allIdeas = run.q.posts.filter((p) => (p.step === "answer" || p.step === "remix") && !p.failed);
  const rankers = active().slice(0, 3);
  const ok = await synthesizeWithFallback(run, rankers, "rank", "Top 5 Shortlist", () => [
    `Prompt: ${run.q.text}`,
    "",
    "All pitches and remixes from the room:",
    quotePosts(allIdeas, members),
    "",
    "Synthesize and rank the **Top 5** strongest, most distinct ideas (deduplicate overlaps).",
    "Format as a numbered list (#1 to #5) with: **Title**, score out of 10 (Impact × Originality), which seat(s) inspired it, and 1-2 crisp sentences on why it wins.",
  ].join("\n"), signal);
  if (signal.aborted) return run.stopped();
  if (!ok) run.q.outcome = { kind: "incomplete", reason: "No model completed the Top 5 ranking; all pitches are shown above." };
  return run.settle();
}

/** 3. Boardroom: Each seat gets a distinct executive lens -> Chair writes a unified Decision Brief. */
export async function runBoardroom(input: RunInput): Promise<Question> {
  const { members, signal } = input;
  const run = runner(input);
  const active = members.filter((m) => !run.q.out.includes(memberKey(m)));
  if (!active.length) { run.q.outcome = { kind: "none" }; return run.settle(); }

  const roles: Record<string, string> = {};
  active.forEach((m, i) => {
    roles[memberKey(m)] = BOARDROOM_LENSES[i % BOARDROOM_LENSES.length]!;
  });
  run.q.boardroom = { roles };
  input.save(run.q);

  await run.step("lens", active, (m) => {
    const lens = roles[memberKey(m)]!;
    return [
      ...historyLines(input.history),
      `You are ${nameOf(members, memberKey(m))}, sitting on a ${active.length}-seat Boardroom panel.`,
      `Your assigned lens is: **${lens}**.`,
      "Speak strictly from your assigned lens — do NOT write a generic all-purpose summary. Give your clearest recommendation, 2-3 specific points only your lens would catch, and one dealbreaker or condition.",
      "",
      `Decision / Question: ${run.q.text}`,
    ].join("\n");
  }, (m, r) => {
    const key = memberKey(m);
    if ("failed" in r) { run.post({ memberKey: key, step: "lens", text: "", failed: r.failed }); if (!run.q.out.includes(key)) run.q.out.push(key); return; }
    run.post({ memberKey: key, step: "lens", text: r.text });
  }, { quorumGraceMs: Math.min(input.graceMs ?? QUORUM_GRACE_MS, QUORUM_GRACE_MS) });
  if (signal.aborted) return run.stopped();

  const inputs = run.q.posts.filter((p) => p.step === "lens" && !p.failed);
  if (!inputs.length) { run.q.outcome = { kind: "none" }; return run.settle(); }

  const chairs = active.filter((m) => !run.q.out.includes(memberKey(m))).slice(0, 3);
  const ok = await synthesizeWithFallback(run, chairs, "brief", "Decision Brief", () => [
    `Decision / Question: ${run.q.text}`,
    "",
    "Boardroom inputs by lens:",
    quotePosts(inputs, members, roles),
    "",
    "As Chair, write a crisp **Decision Brief** with four short sections:",
    "1. **Recommendation** — the clearest path forward.",
    "2. **Where the board agrees** — strongest shared conviction.",
    "3. **Key trade-offs & dissent** — the sharpest tensions between lenses.",
    "4. **Immediate next step** — one concrete action to take first.",
  ].join("\n"), signal);
  if (signal.aborted) return run.stopped();
  if (!ok) run.q.outcome = { kind: "incomplete", reason: "No chair wrote the Decision Brief; each lens is shown above." };
  return run.settle();
}

/** 4. Premortem: Assume the plan failed 6 months from now -> uncover blind spots -> severity-ranked risks + fixes. */
export async function runPremortem(input: RunInput): Promise<Question> {
  const { members, signal } = input;
  const run = runner(input);
  const active = () => members.filter((m) => !run.q.out.includes(memberKey(m)));

  await run.step("risks", active(), (m) => [
    ...historyLines(input.history),
    `You are ${nameOf(members, memberKey(m))} in a Premortem stress-test.`,
    "Assume it is 6 months from now and this plan or idea **completely failed**.",
    "Do not be polite or reassuring. List the 2-3 sharpest, most concrete reasons it failed (hidden assumptions, blind spots, execution traps, or external shocks) and 1 specific preventive fix for each.",
    "",
    `Plan / Idea to stress-test: ${run.q.text}`,
  ].join("\n"), (m, r) => {
    const key = memberKey(m);
    if ("failed" in r) { run.post({ memberKey: key, step: "risks", text: "", failed: r.failed }); if (!run.q.out.includes(key)) run.q.out.push(key); return; }
    run.post({ memberKey: key, step: "risks", text: r.text });
  }, { quorumGraceMs: Math.min(input.graceMs ?? QUORUM_GRACE_MS, QUORUM_GRACE_MS) });
  if (signal.aborted) return run.stopped();

  const riskPosts = run.q.posts.filter((p) => p.step === "risks" && !p.failed);
  if (!riskPosts.length) { run.q.outcome = { kind: "none" }; return run.settle(); }

  const editors = active().slice(0, 3);
  const ok = await synthesizeWithFallback(run, editors, "brief", "Premortem & Fixes", () => [
    `Plan / Idea: ${run.q.text}`,
    "",
    `Failure reports from ${riskPosts.length} seats:`,
    quotePosts(riskPosts, members),
    "",
    "Synthesize into a crisp **Premortem Report**:",
    "- **HIGH-SEVERITY FAILURE MODES** (deduplicated; note how many seats flagged each).",
    "- **MEDIUM / HIDDEN BLIND SPOTS** (sharp non-obvious risks only 1-2 seats caught).",
    "- **HOW TO BULLETPROOF IT** (concrete, actionable changes to apply before starting).",
  ].join("\n"), signal);
  if (signal.aborted) return run.stopped();
  if (!ok) run.q.outcome = { kind: "incomplete", reason: "No model summarized the Premortem; individual failure reports are above." };
  return run.settle();
}

/** 5. Workshop: 1 lead seat drafts -> remaining seats critique in parallel -> editor weaves one polished final piece. */
export async function runWorkshop(input: RunInput): Promise<Question> {
  const { members, signal } = input;
  const run = runner(input);
  const active = () => members.filter((m) => !run.q.out.includes(memberKey(m)));
  const pool = active();
  if (!pool.length) { run.q.outcome = { kind: "none" }; return run.settle(); }

  let draftPost: Post | null = null;
  let drafterKey: string | null = null;
  for (const m of pool.slice(0, 3)) {
    await run.step("draft", [m], () => [
      ...historyLines(input.history),
      `You are ${nameOf(members, memberKey(m))}, writing the first draft for a multi-model Workshop.`,
      "Write a strong, complete first draft directly fulfilling the request — no meta-commentary, just the piece itself.",
      "",
      `Request: ${run.q.text}`,
    ].join("\n"), (_m, r) => {
      const key = memberKey(m);
      if ("failed" in r) { run.post({ memberKey: key, step: "draft", text: "", failed: r.failed }); if (!run.q.out.includes(key)) run.q.out.push(key); return; }
      draftPost = run.post({ memberKey: key, step: "draft", text: r.text });
      drafterKey = key;
    });
    if (signal.aborted) return run.stopped();
    if (draftPost) break;
  }
  if (!draftPost || !drafterKey) { run.q.outcome = { kind: "none" }; return run.settle(); }

  const draftText = (draftPost as Post).text;
  const critics = active().filter((m) => memberKey(m) !== drafterKey);
  if (critics.length) {
    await run.step("critique", critics, (m) => [
      `Request: ${run.q.text}`,
      "",
      `First draft (by ${nameOf(members, drafterKey!)}):`,
      clip(draftText, 6000),
      "",
      `You are ${nameOf(members, memberKey(m))}, reviewing this draft.`,
      "Give 2-4 crisp, specific edits (clarity, tone, persuasion, structure, or missing points). Don't rewrite the whole thing — point directly at what to cut, sharpen, or fix.",
    ].join("\n"), (m, r) => {
      const key = memberKey(m);
      run.post({ memberKey: key, step: "critique", text: "text" in r ? r.text : "", ...("failed" in r ? { failed: r.failed } : {}) });
    }, { graceMs: input.graceMs ?? STEP_GRACE_MS });
    if (signal.aborted) return run.stopped();
  }

  const critiques = run.q.posts.filter((p) => p.step === "critique" && !p.failed);
  const editors = [...critics.filter((m) => critiques.some((c) => c.memberKey === memberKey(m))), ...active()].slice(0, 3);
  const ok = await synthesizeWithFallback(run, editors, "polish", "Polished Final Piece", () => [
    `Request: ${run.q.text}`,
    "",
    "Original draft:",
    clip(draftText, 5000),
    "",
    critiques.length ? `Critiques from ${critiques.length} reviewers:\n${quotePosts(critiques, members)}` : "No external critiques arrived; tighten and polish the draft yourself.",
    "",
    "Produce the **final, publication-ready piece** incorporating the strongest valid edits (ignore nitpicks or contradictory suggestions).",
    "At the very end, add a brief `What improved:` section with 3 short bullets explaining the biggest upgrades.",
  ].join("\n"), signal);
  if (signal.aborted) return run.stopped();
  if (!ok) run.q.outcome = { kind: "single", memberKey: drafterKey };
  return run.settle();
}

/** Extracts a probability (0-100%) or plain numeric estimate from a Forecast reply. */
export function parseEstimate(text: string): { value: number; unit: "%" | "number" } | null {
  const explicit = /estimate:\s*\$?(-?\d+(?:\.\d+)?)\s*(%)?/i.exec(text);
  if (explicit) {
    const value = Number(explicit[1]);
    if (Number.isFinite(value)) return { value, unit: explicit[2] === "%" ? "%" : "number" };
  }
  const pct = /\b(\d{1,3}(?:\.\d+)?)\s*%/.exec(text);
  if (pct) {
    const value = Number(pct[1]);
    if (Number.isFinite(value) && value >= 0 && value <= 100) return { value, unit: "%" };
  }
  const num = /(?:^|\s)\$?(-?\d+(?:\.\d+)?)\b/.exec(text);
  if (num) {
    const value = Number(num[1]);
    if (Number.isFinite(value)) return { value, unit: "number" };
  }
  return null;
}

function medianOf(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : Number(((s[mid - 1]! + s[mid]!) / 2).toFixed(1));
}

/** 6. Forecast (Delphi Panel): Independent estimates -> 1 revision round -> Median, range & key swing factors. */
export async function runForecast(input: RunInput): Promise<Question> {
  const { members, signal } = input;
  const run = runner(input);
  const active = () => members.filter((m) => !run.q.out.includes(memberKey(m)));

  const initialMap = new Map<string, { value: number; unit: "%" | "number" }>();
  await run.step("estimate", active(), (m) => [
    ...historyLines(input.history),
    `You are ${nameOf(members, memberKey(m))} on a Delphi Forecasting Panel.`,
    "Give your independent estimate first on its own line as `ESTIMATE: <number>%` (for probabilities 0-100%) or `ESTIMATE: <number>` (for counts/budgets/timelines).",
    "Then give 2-3 short bullets on your base rate, key assumptions, and what would push the number higher or lower.",
    "",
    `Forecast question: ${run.q.text}`,
  ].join("\n"), (m, r) => {
    const key = memberKey(m);
    if ("failed" in r) { run.post({ memberKey: key, step: "estimate", text: "", failed: r.failed }); if (!run.q.out.includes(key)) run.q.out.push(key); return; }
    run.post({ memberKey: key, step: "estimate", text: r.text });
    const parsed = parseEstimate(r.text);
    if (parsed) initialMap.set(key, parsed);
  }, { quorumGraceMs: Math.min(input.graceMs ?? QUORUM_GRACE_MS, QUORUM_GRACE_MS) });
  if (signal.aborted) return run.stopped();

  const round1 = run.q.posts.filter((p) => p.step === "estimate" && !p.failed);
  if (!round1.length) { run.q.outcome = { kind: "none" }; return run.settle(); }

  const finalMap = new Map(initialMap);
  const revisers = active();
  if (revisers.length >= 2) {
    await run.step("revise", revisers, (m) => {
      const others = round1.filter((p) => p.memberKey !== memberKey(m));
      const mine = initialMap.get(memberKey(m));
      return [
        `Forecast question: ${run.q.text}`,
        mine ? `Your Round 1 estimate: ${mine.value}${mine.unit === "%" ? "%" : ""}` : "",
        "",
        "Other panelists' Round 1 estimates & reasoning:",
        quotePosts(others, members),
        "",
        "Delphi Round 2: Start with `ESTIMATE: <number>%` (or `<number>`) — hold your number or update it if another panelist surfaced an argument you missed. Explain in 2 short lines why you held or moved.",
      ].filter(Boolean).join("\n");
    }, (m, r) => {
      const key = memberKey(m);
      if ("failed" in r) { run.post({ memberKey: key, step: "revise", text: "", failed: r.failed }); return; }
      run.post({ memberKey: key, step: "revise", text: r.text });
      const parsed = parseEstimate(r.text);
      if (parsed) finalMap.set(key, parsed);
    }, { graceMs: input.graceMs ?? STEP_GRACE_MS });
    if (signal.aborted) return run.stopped();
  }

  const parsedAll = [...finalMap.entries()];
  const pctCount = parsedAll.filter(([, v]) => v.unit === "%").length;
  const unit: "%" | "number" = pctCount >= parsedAll.length / 2 ? "%" : "number";
  const compatible = parsedAll.filter(([, v]) => v.unit === unit);
  if (compatible.length) {
    const vals = compatible.map(([, v]) => v.value);
    const estimates: ForecastEstimate[] = compatible.map(([key, v]) => {
      const init = initialMap.get(key);
      return { memberKey: key, value: v.value, ...(init && init.unit === unit ? { initial: init.value } : {}) };
    });
    run.q.forecast = {
      unit,
      median: medianOf(vals),
      min: Math.min(...vals),
      max: Math.max(...vals),
      estimates,
    };
    input.save(run.q);
  }

  const latestPosts = run.q.posts.filter((p) => (p.step === "revise" || p.step === "estimate") && !p.failed);
  const f = run.q.forecast;
  const statsLine = f
    ? `Panel statistics (${f.estimates.length} estimates): median ${f.median}${f.unit === "%" ? "%" : ""}, range ${f.min}–${f.max}${f.unit === "%" ? "%" : ""}.`
    : "Panel gave qualitative estimates.";
  const editors = active().slice(0, 3);
  const ok = await synthesizeWithFallback(run, editors, "brief", "Delphi Forecast", () => [
    `Forecast question: ${run.q.text}`,
    statsLine,
    "",
    "Panelists' reasoning:",
    quotePosts(latestPosts, members),
    "",
    "Write a concise **Forecast Summary**:",
    "1. **Consensus Outlook** (referencing the median and spread).",
    "2. **Biggest Swing Factors** (what moves the outcome to the high end vs low end).",
    "3. **What to Watch Next** (1-2 early signals that will confirm which direction it's heading).",
  ].join("\n"), signal);
  if (signal.aborted) return run.stopped();
  if (!ok) run.q.outcome = { kind: "incomplete", reason: "No model wrote the forecast synthesis; panel estimates are shown above." };
  return run.settle();
}

/** 7. Web Research: Fetch live public web sources -> seats analyze & cite [W1..W6] -> Chair writes Cited Research Brief. */
export async function runResearch(input: RunInput): Promise<Question> {
  const { members, signal } = input;
  const run = runner(input);
  const active = () => members.filter((m) => !run.q.out.includes(memberKey(m)));

  run.q.step = "search";
  input.onProgress?.({ step: "search", done: 0, total: 1 });
  input.save(run.q);
  const fetcher = input.searchWeb ?? ((query: string) => searchWebSources(query, { limit: 6 }));
  let sources: WebSource[] = [];
  try {
    sources = await fetcher(run.q.text);
  } catch {
    sources = [];
  }
  if (signal.aborted) return run.stopped();
  run.q.sources = sources;
  input.onProgress?.({ step: "search", done: 1, total: 1 });
  input.save(run.q);

  const sourceBlock = sources.length
    ? [
      "Live web sources retrieved right now (cite inline as [W1], [W2], etc.; never invent URLs or facts beyond what is verified):",
      ...sources.map((s) => `[${s.id}] ${s.title} (${s.domain})\nURL: ${s.url}${s.snippet ? `\nSnippet: ${s.snippet}` : ""}`),
    ].join("\n\n")
    : "No live web results were returned for this query. State clearly what you know with confidence vs. what needs fresh verification.";

  await run.step("answer", active(), (m) => [
    ...historyLines(input.history),
    `You are ${nameOf(members, memberKey(m))} on a Web-Grounded Research Council.`,
    sourceBlock,
    "",
    "Answer the question thoroughly using the live sources above. Cite sources inline as [W1], [W2], etc., highlight any contradictions or gaps in the sources, and stay crisp.",
    "",
    `Research question: ${run.q.text}`,
  ].join("\n"), (m, r) => {
    const key = memberKey(m);
    if ("failed" in r) { run.post({ memberKey: key, step: "answer", text: "", failed: r.failed }); if (!run.q.out.includes(key)) run.q.out.push(key); return; }
    run.post({ memberKey: key, step: "answer", text: r.text });
  }, { quorumGraceMs: Math.min(input.graceMs ?? QUORUM_GRACE_MS, QUORUM_GRACE_MS) });
  if (signal.aborted) return run.stopped();

  const answers = run.q.posts.filter((p) => p.step === "answer" && !p.failed);
  if (!answers.length) { run.q.outcome = { kind: "none" }; return run.settle(); }

  const editors = active().slice(0, 3);
  const ok = await synthesizeWithFallback(run, editors, "brief", "Web Research Brief", () => [
    `Research question: ${run.q.text}`,
    "",
    sourceBlock,
    "",
    `Council findings from ${answers.length} seats:`,
    quotePosts(answers, members),
    "",
    "Write a crisp, authoritative **Web Research Brief**:",
    "1. **Bottom Line** — direct answer with inline `[W#]` citations.",
    "2. **Verified Findings** — key facts supported by the live sources.",
    "3. **Gaps, Caveats & Disagreements** — what remains uncertain or needs direct verification.",
  ].join("\n"), signal);
  if (signal.aborted) return run.stopped();
  if (!ok) run.q.outcome = { kind: "incomplete", reason: "No model wrote the Web Research Brief; individual cited answers are shown above." };
  return run.settle();
}
