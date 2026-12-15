// Versioned owner decisions kept outside rolling chat windows and summaries (Proposal 09).
// Shared between server persistence/prompt injection and Kerr UI side-chat/inspection views.

export type IntentRecordKind = "scope" | "cancellation" | "constraint";

export interface IntentRecord {
  id: string;
  threadId: string;
  /** Optional business/work-order job ID binding this decision to an exact job. */
  jobId?: string;
  /** Optional revision of the target artifact/action bound to this decision. */
  actionRevision?: number;
  version: number;
  kind: IntentRecordKind;
  /** Exact verbatim owner wording (trimmed, never paraphrased). */
  text: string;
  /** Normalized subject/action target (e.g. "export", "send") for cancellation checks. */
  target?: string;
  sourceMessageId?: string;
  at: number;
  active: boolean;
  supersededBy?: string;
  /** Proposal 12: Explicit link to the outdated instruction this correction replaced. */
  replacesId?: string;
  notifiedWorkers?: string[];
  acknowledgedBy?: string[];
  heldSteps?: string[];
}

export interface DecisionConflict {
  id: string;
  recordA: IntentRecord;
  recordB: IntentRecord;
  reason: string;
}

export interface IntentMessageLike {
  id?: string;
  role: "user" | "assistant" | "agent";
  text: string;
  at?: number;
}

const CANCELLATION_RE = /\b(?:cancel(?:led|ed|ing)?|abort(?:ed|ing)?|call\s+off|halt(?:ed)?|kill\s+the|stop\s+(?:the\s+|running\s+|sending\s+)?(?:export|send|sending|deploy|deployment|publish|publishing|job|sync|upload|email|mail|migration|build|release|transfer)|do\s+not\s+(?:export|send|publish|deploy|run\s+the\s+export|email|mail)|don['’]t\s+(?:export|send|publish|deploy|run\s+the\s+export|email|mail)|no\s+longer\s+(?:export|send|run|publish|need\s+the\s+export)|cancelar|detener)\b/i;

const RESUME_RE = /\b(?:resume|re-?enable|restart|un-?cancel|go\s+ahead\s+with)\s+(?:the\s+)?([a-z0-9_-]+(?:\s+[a-z0-9_-]+)?)\b/i;

const SCOPE_RE = /^(?:scope\s*:|limit(?:\s+scope)?\s+to\b|focus\s+only\s+on\b|work\s+only\s+on\b|use\s+revision\b|switch\s+to\s+revision\b|use\s+v\d+\b)/i;
const SCOPE_INLINE_RE = /\b(?:scope\s*:|limit(?:\s+scope)?\s+to\s+\w+|focus\s+only\s+on\s+\w+|work\s+only\s+on\s+\w+|use\s+revision\s+[a-z0-9._-]+|switch\s+to\s+revision\s+[a-z0-9._-]+)\b/i;

const CONSTRAINT_RE = /\b(?:constraint\s*:|rule\s*:|must\s+not\b|must\s+(?:keep|preserve|stay|remain|not|use|only|include|exclude|never)|never\s+\w+|do\s+not\s+\w+|don['’]t\s+\w+|keep\s+[^.!?\n]{1,60}\b(?:unchanged|intact|unsent|as[- ]is|the\s+same|private|local|stopped)|leave\s+[^.!?\n]{1,60}\b(?:unsent|unchanged|intact|untouched|as[- ]is|stopped)|only\s+(?:touch|edit|modify|change|use|read|run|send)\b|without\s+(?:changing|editing|touching|modifying|sending|publishing)\b|no\s+(?:outbound|external|automatic|auto)\s+(?:send|email|publish|deploy|merge|push)|always\s+(?:keep|preserve|verify|ask|require|include)\b|nunca\s+\w+|n[ãa]o\s+(?:envie|exporte|altere|publique|mude))\b/i;

const TARGET_EXTRACTOR_RE = /\b(?:cancel(?:led|ed|ing)?|abort(?:ed|ing)?|call\s+off|halt(?:ed)?|stop|do\s+not|don['’]t|no\s+longer|cancelar)\s+(?:the\s+|that\s+|this\s+|running\s+|pending\s+|scheduled\s+|old\s+)?([a-z0-9][a-z0-9_-]*(?:\s+(?:export|send|email|mail|deploy|deployment|publish|sync|upload|job|report|quote|transfer|build|release))?)/i;

const STOP_WORDS = new Set(["the", "that", "this", "a", "an", "my", "our", "old", "current", "pending", "running", "it", "now", "please"]);

function normalizeKey(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

export function extractTarget(text: string): string | undefined {
  const m = TARGET_EXTRACTOR_RE.exec(text);
  if (!m?.[1]) return undefined;
  const cleaned = m[1]
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word && !STOP_WORDS.has(word))
    .join(" ");
  return cleaned || undefined;
}

function splitClauses(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  return trimmed
    .split(/\r?\n+/)
    .flatMap((line) => line.split(/(?<=[.!?;])\s+/))
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Classifies whether a single owner clause declares a cancellation, scope directive, or explicit constraint. */
export function classifyOwnerClause(clause: string): { kind: IntentRecordKind; target?: string } | null {
  const clean = clause.trim();
  if (!clean || clean.length < 6) return null;
  if (CANCELLATION_RE.test(clean)) {
    return { kind: "cancellation", target: extractTarget(clean) };
  }
  if (SCOPE_RE.test(clean) || SCOPE_INLINE_RE.test(clean)) {
    return { kind: "scope" };
  }
  if (CONSTRAINT_RE.test(clean)) {
    return { kind: "constraint" };
  }
  return null;
}

function targetTokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]+/g, " ")
    .split(/\s+/)
    .filter((tok) => tok.length >= 3 && !STOP_WORDS.has(tok));
}

function targetsMatch(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const ta = targetTokens(a);
  const tb = targetTokens(b);
  if (!ta.length || !tb.length) return false;
  return ta.some((tok) => tb.includes(tok) || tb.some((other) => other.startsWith(tok) || tok.startsWith(other)));
}

/**
 * Extracts versioned scope, cancellation, and explicit constraint records verbatim from ALL
 * owner messages in chronological order, never capped by a rolling 8-message window.
 */
export function extractIntentDecisions(
  messages: readonly IntentMessageLike[],
  threadId = "",
  existing: readonly IntentRecord[] = [],
): IntentRecord[] {
  const records: IntentRecord[] = existing.map((rec) => ({ ...rec }));
  let version = records.reduce((max, rec) => Math.max(max, rec.version), 0);

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!;
    if (msg.role !== "user") continue;
    const at = typeof msg.at === "number" && Number.isFinite(msg.at) ? msg.at : i;
    const clauses = splitClauses(msg.text);

    for (const clause of clauses) {
      // Explicit owner resumption of a previously cancelled target.
      const resume = RESUME_RE.exec(clause);
      if (resume?.[1]) {
        const resumeTarget = resume[1].trim().toLowerCase();
        for (const rec of records) {
          if (rec.active && rec.kind === "cancellation" && targetsMatch(rec.target ?? rec.text, resumeTarget)) {
            rec.active = false;
            rec.supersededBy = msg.id ?? `resumed-v${version + 1}`;
          }
        }
        continue;
      }

      const classified = classifyOwnerClause(clause);
      if (!classified) continue;

      const normText = normalizeKey(clause);
      const alreadyActive = records.find(
        (rec) => rec.active && rec.kind === classified.kind && normalizeKey(rec.text) === normText,
      );
      if (alreadyActive) continue;

      version += 1;
      const id = `dec-${threadId ? `${threadId.slice(0, 12)}-` : ""}v${version}`;

      // A newer scope directive supersedes previous active scope directives while preserving history.
      if (classified.kind === "scope") {
        for (const rec of records) {
          if (rec.active && rec.kind === "scope") {
            rec.active = false;
            rec.supersededBy = id;
          }
        }
      }

      records.push({
        id,
        threadId,
        version,
        kind: classified.kind,
        text: clause.slice(0, 400),
        ...(classified.target ? { target: classified.target } : {}),
        ...(msg.id ? { sourceMessageId: msg.id } : {}),
        at,
        active: true,
      });
    }
  }

  return records;
}

/** Merges persisted records with freshly extracted message decisions without dropping older active records. */
export function mergeIntentDecisions(
  persisted: readonly IntentRecord[],
  messages: readonly IntentMessageLike[],
  threadId = "",
): IntentRecord[] {
  return extractIntentDecisions(messages, threadId, persisted);
}

/** Returns the active cancellation record if the proposed action matches a cancelled instruction. */
export function isActionCancelled(records: readonly IntentRecord[], actionText: string): IntentRecord | null {
  const clean = actionText.trim();
  if (!clean) return null;
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const rec = records[i]!;
    if (!rec.active || rec.kind !== "cancellation") continue;
    if (targetsMatch(rec.target ?? rec.text, clean)) return rec;
  }
  return null;
}

/** Proposal 12: Detects direct contradictions between two currently active owner rules so the owner can resolve them. */
export function detectDecisionConflicts(records: readonly IntentRecord[]): DecisionConflict[] {
  const active = records.filter((rec) => rec.active);
  const conflicts: DecisionConflict[] = [];
  const pairs: Array<[RegExp, RegExp, string]> = [
    [/\b(?:never|do\s+not|don['’]t|leave\s+\S+\s+unsent|no\s+outbound)\b.*\b(?:send|email|mail|publish|export)\b|\bleave\b.*\bunsent\b/i, /\b(?:always|auto(?:matically)?|must)\s+(?:send|email|publish|export)\b/i, "One rule blocks outbound send/export while another requires sending automatically."],
    [/\bkeep\b.*\b(?:unchanged|intact|as[- ]is)\b|\bdo\s+not\s+(?:edit|change|touch|rewrite)\b/i, /\b(?:rewrite|replace|overwrite|remove)\b/i, "One rule keeps text unchanged while another instructs rewriting it."],
    [/\buse\s+revision\s+([a-z0-9._-]+)\b/i, /\buse\s+revision\s+([a-z0-9._-]+)\b/i, "Two active rules specify different revisions."],
  ];

  for (let i = 0; i < active.length; i += 1) {
    for (let j = i + 1; j < active.length; j += 1) {
      const a = active[i]!;
      const b = active[j]!;
      let reason = "";
      // Revision mismatch check
      const revA = /\buse\s+revision\s+([a-z0-9._-]+)\b/i.exec(a.text)?.[1]?.toLowerCase();
      const revB = /\buse\s+revision\s+([a-z0-9._-]+)\b/i.exec(b.text)?.[1]?.toLowerCase();
      if (revA && revB && revA !== revB) {
        reason = `Conflicting revisions active: "${revA}" vs "${revB}".`;
      } else {
        for (const [negRe, posRe, msg] of pairs.slice(0, 2)) {
          if ((negRe.test(a.text) && posRe.test(b.text)) || (negRe.test(b.text) && posRe.test(a.text))) {
            reason = msg;
            break;
          }
        }
      }
      if (reason) {
        conflicts.push({ id: `conflict-${a.id}-${b.id}`, recordA: a, recordB: b, reason });
      }
    }
  }
  return conflicts;
}

/** Formats active versioned decisions verbatim for side questions, worker switches, and post-compression turns. */
export function formatIntentBlock(
  records: readonly IntentRecord[],
  heading = "Active owner decisions (verbatim, kept outside summary):",
): string {
  const active = records.filter((rec) => rec.active);
  if (active.length === 0) return "";
  const lines = active.map((rec) => {
    const tag = rec.kind === "cancellation" ? "CANCELLATION" : rec.kind === "scope" ? "SCOPE" : "CONSTRAINT";
    return `- [v${rec.version} ${tag}] ${rec.text}`;
  });
  return [heading, ...lines].join("\n");
}
