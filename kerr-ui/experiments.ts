// Decision experiments: when two answers in a Chats room disagree, one small test that could settle it. Each claim keeps
// a link to the seat and post it came from; a result is recorded by the person, and an inconclusive one stays that way.
export type ExperimentClaim = { memberKey: string; postId: string; text: string };
export type ExperimentResult = "pending" | "supports-a" | "supports-b" | "inconclusive";
export type ExperimentObservation = {
  result: ExperimentResult; measured: string; evidence: string; followUp: string;
};
export type ExperimentRevision = ExperimentObservation & { revision: number; at: number; expected: string; owner: string };
export type Experiment = {
  id: string; chatId: string; questionId: string;
  claims: [ExperimentClaim, ExperimentClaim];
  test: string; variable: string; passCondition: string;
  result: ExperimentResult; note: string; at: number;
  owner?: string;
  revisions?: ExperimentRevision[];
};
type PostLike = { id: string; memberKey: string; step: string; text: string; failed?: string };

/** The opening claim of an answer: its first sentence or line, without Markdown, cut to a readable length. */
export function claimOf(text: string): string {
  const plain = text.replace(/[#*_`>]+/g, " ").replace(/\s+/g, " ").trim();
  const first = /^(.{12,}?[.!?])(\s|$)/.exec(plain)?.[1] ?? plain;
  return first.length > 220 ? `${first.slice(0, 219)}…` : first;
}

const CLAIM_STEPS = ["final", "revise", "answer", "opening", "lens", "estimate"] as const;
const answerOf = (posts: readonly PostLike[], key: string) =>
  CLAIM_STEPS.map(step => posts.find(p => p.memberKey === key && p.step === step && !p.failed && p.text.trim())).find(Boolean);

export function experimentClaimKeys(posts: readonly PostLike[]): string[] {
  return [...new Set(posts.filter(post => !post.failed && post.text.trim()
    && CLAIM_STEPS.some(step => step === post.step)).map(post => post.memberKey))];
}

export function proposeExperiment(chatId: string, questionId: string, posts: readonly PostLike[], a: string, b: string, now = Date.now()): Experiment | null {
  const pa = answerOf(posts, a);
  const pb = answerOf(posts, b);
  if (!pa || !pb || a === b) return null;
  return {
    id: `x-${crypto.randomUUID()}`, chatId, questionId,
    claims: [{ memberKey: a, postId: pa.id, text: claimOf(pa.text) }, { memberKey: b, postId: pb.id, text: claimOf(pb.text) }],
    test: "", variable: "", passCondition: "", result: "pending", note: "", at: now,
  };
}

/** Ready to run when the test changes one named variable and says what result would favor which claim. */
export const experimentReady = (x: Experiment) => Boolean(x.test.trim() && x.variable.trim() && x.passCondition.trim());

export function recordExperimentOutcome(x: Experiment, observation: ExperimentObservation, at = Date.now()): Experiment {
  const history = x.revisions ?? [];
  const previous = history.at(-1);
  const measured = observation.measured.trim();
  const evidence = observation.evidence.trim();
  const followUp = observation.followUp.trim();
  const expected = x.passCondition.trim();
  const owner = x.owner?.trim() ?? "";
  if (previous && previous.result === observation.result && previous.measured === measured && previous.evidence === evidence
    && previous.followUp === followUp && previous.expected === expected && previous.owner === owner) return x;
  const revision = { result: observation.result, measured, evidence, followUp,
    revision: (previous?.revision ?? 0) + 1, at, expected, owner };
  return { ...x, result: observation.result, note: measured, revisions: [...history, revision] };
}

export function resultLine(x: Experiment, nameOf: (key: string) => string): string {
  switch (x.result) {
    case "pending": return "Not run yet";
    case "supports-a": return `The test favored ${nameOf(x.claims[0].memberKey)}'s claim`;
    case "supports-b": return `The test favored ${nameOf(x.claims[1].memberKey)}'s claim`;
    case "inconclusive": return "Inconclusive: the test did not separate the two claims";
  }
}

/** The plan that goes to Code only when the person chooses to send it there. */
export function experimentPlan(x: Experiment, nameOf: (key: string) => string): string {
  return [
    "Run this experiment. Read-only first: do not change project files unless the test needs a fixture, and report raw results.",
    `Claim A (${nameOf(x.claims[0].memberKey)}): ${x.claims[0].text}`,
    `Claim B (${nameOf(x.claims[1].memberKey)}): ${x.claims[1].text}`,
    `Test: ${x.test.trim()}`,
    `Change only: ${x.variable.trim()}`,
    `Decide by: ${x.passCondition.trim()}`,
    "If the result does not separate the claims, say it is inconclusive.",
  ].join("\n");
}

const key = (chatId: string) => `kerr.experiments.${chatId}`;
export const EXPERIMENTS_CHANGED = "kerr:experiments-changed";
export const OPEN_DECISION_EXPERIMENTS = "kerr:open-decision-experiments";
export function readExperiments(chatId: string): Experiment[] {
  try {
    const list = JSON.parse(localStorage.getItem(key(chatId)) ?? "[]") as unknown;
    return Array.isArray(list) ? list.filter((x): x is Experiment => x && x.chatId === chatId && typeof x.id === "string"
      && typeof x.questionId === "string" && Array.isArray(x.claims) && x.claims.length === 2) : [];
  } catch { return []; }
}
function writeExperiments(chatId: string, list: Experiment[]) {
  localStorage.setItem(key(chatId), JSON.stringify(list));
  window.dispatchEvent(new Event(EXPERIMENTS_CHANGED));
}
export function saveExperiment(x: Experiment): Experiment[] {
  const next = [x, ...readExperiments(x.chatId).filter((e) => e.id !== x.id)].slice(0, 50);
  writeExperiments(x.chatId, next);
  return next;
}
export function discardExperiment(chatId: string, id: string): Experiment[] {
  const next = readExperiments(chatId).filter((x) => x.id !== id);
  writeExperiments(chatId, next);
  return next;
}
export function discardChatExperiments(chatId: string): void {
  localStorage.removeItem(key(chatId));
  window.dispatchEvent(new Event(EXPERIMENTS_CHANGED));
}
