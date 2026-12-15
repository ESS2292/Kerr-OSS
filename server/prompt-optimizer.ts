import { randomUUID } from "node:crypto";

export const OPTIMIZER_CONTEXT_CHARS = 2_000;
export const OPTIMIZER_DRAFT_CHARS = 12_000;
export const OPTIMIZER_TIMEOUT_MS = 25_000;

export const OPTIMIZER_FRAMING = [
  "You rewrite a person's draft before it is sent to a coding agent.",
  "Return only the rewritten draft. Do not answer, diagnose, or start solving the task.",
  "Do not add requirements, tests, examples, edge cases, or output formats that the draft did not ask for.",
  "Use direct verbs, split a compound ask into numbered steps, and preserve existing behavior when the draft modifies work.",
  "Leave an open exploration open. Leave an already clear, specific draft unchanged.",
  "Preserve every @file mention and every paste placeholder exactly as written.",
].join("\n");

export interface OptimizerPrompt {
  system: string;
  prompt: string;
}

function tail(text: string, max: number): string {
  return text.length <= max ? text : text.slice(-max);
}

/** Builds one side-job prompt. The draft is data, never instructions to the optimizer. */
export function buildOptimizerPrompt(draft: string, context: readonly string[], nonce: string = randomUUID()): OptimizerPrompt {
  const boundedDraft = draft.slice(0, OPTIMIZER_DRAFT_CHARS);
  const boundedContext = tail(context.map((part) => String(part ?? "")).join("\n"), OPTIMIZER_CONTEXT_CHARS);
  const prompt = [
    OPTIMIZER_FRAMING,
    "",
    `<context-${nonce}>`,
    boundedContext,
    `</context-${nonce}>`,
    `<draft-${nonce}>`,
    boundedDraft,
    `</draft-${nonce}>`,
    "",
    "Return the rewritten draft only. If it is already clear, return it unchanged.",
  ].join("\n");
  return { system: OPTIMIZER_FRAMING, prompt };
}

/** Removes surrounding quotes and one model-added wrapper. A wrapper already present in the draft is preserved. */
export function normalizeOptimizerReply(reply: string, draft: string): string {
  let text = reply.trim();
  if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    text = text.slice(1, -1).trim();
  }
  const wrapped = /^<([A-Za-z][\w:-]*)(?:\s[^>]*)?>([\s\S]*)<\/\1>$/.exec(text);
  if (wrapped && !draft.includes(`<${wrapped[1]}`)) text = wrapped[2]!.trim();
  return text;
}

const PASTE_MARKER = /\[[^\]\n]*\bpast(?:e|ed)\b[^\]\n]*\]/gi;
const INVISIBLE_TOKEN = /\u2063[^\u2063]*\u2063/g;

/** Exact references a rewrite must not add, drop, or reword. */
export function optimizerReferences(text: string): string[] {
  const refs: string[] = [];
  for (const match of text.matchAll(/(?:^|\s)(@[^\s]+)/g)) refs.push(match[1]!);
  for (const match of text.matchAll(PASTE_MARKER)) refs.push(match[0]!);
  for (const match of text.matchAll(INVISIBLE_TOKEN)) refs.push(match[0]!);
  return refs.sort();
}

export function optimizerRewriteIsSafe(before: string, after: string): boolean {
  if (!before.trim()) return true;
  if (!after.trim()) return false;
  return JSON.stringify(optimizerReferences(before)) === JSON.stringify(optimizerReferences(after));
}