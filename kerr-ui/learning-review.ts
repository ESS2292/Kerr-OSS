export type SkillSuggestionStatus = "pending" | "approved" | "rejected";
export type SkillDecision = "approved" | "rejected";

export interface SkillSuggestion {
  id: string;
  title: string;
  body: string;
  status: SkillSuggestionStatus;
  createdAt: number;
}

export interface SkillSuggestionInput {
  id?: string;
  title: string;
  body?: string;
  status?: SkillSuggestionStatus;
  createdAt?: number;
}

export const SKILL_SUGGESTIONS_KEY = "kerr.skillSuggestions.v1";
export const SKILL_SUGGESTIONS_STORAGE_KEY = SKILL_SUGGESTIONS_KEY;

const STATUSES: readonly SkillSuggestionStatus[] = ["pending", "approved", "rejected"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isStatus(value: unknown): value is SkillSuggestionStatus {
  return typeof value === "string" && (STATUSES as readonly string[]).includes(value);
}

function storage(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function generatedId(now: number, index: number): string {
  return `skill-${now.toString(36)}-${index.toString(36)}`;
}

function normalizeSuggestion(value: unknown, now: number, index: number): SkillSuggestion | null {
  if (typeof value === "string") {
    const [firstLine = "", ...rest] = value.trim().split(/\r?\n/);
    const title = firstLine.trim();
    if (!title) return null;
    return {
      id: generatedId(now, index),
      title,
      body: rest.join("\n").trim(),
      status: "pending",
      createdAt: now,
    };
  }
  if (!isRecord(value)) return null;

  const titleValue = typeof value.title === "string"
    ? value.title
    : typeof value.name === "string"
      ? value.name
      : "";
  const title = titleValue.trim();
  if (!title) return null;

  const bodyValue = typeof value.body === "string"
    ? value.body
    : typeof value.content === "string"
      ? value.content
      : typeof value.instructions === "string"
        ? value.instructions
        : typeof value.description === "string"
          ? value.description
          : "";
  const id = typeof value.id === "string" && value.id.trim() ? value.id.trim() : generatedId(now, index);
  const createdAt = typeof value.createdAt === "number" && Number.isFinite(value.createdAt) && value.createdAt >= 0
    ? value.createdAt
    : typeof value.createdAt === "string" && Number.isFinite(Date.parse(value.createdAt))
      ? Date.parse(value.createdAt)
      : now;

  return {
    id,
    title,
    body: bodyValue.trim(),
    status: isStatus(value.status) ? value.status : "pending",
    createdAt,
  };
}

function normalizeList(values: readonly unknown[], now: number): SkillSuggestion[] {
  const seen = new Set<string>();
  const suggestions: SkillSuggestion[] = [];
  for (const [index, value] of values.entries()) {
    const suggestion = normalizeSuggestion(value, now, index);
    if (!suggestion || seen.has(suggestion.id)) continue;
    seen.add(suggestion.id);
    suggestions.push(suggestion);
  }
  return suggestions;
}

function parseValue(value: unknown, now: number): SkillSuggestion[] {
  if (Array.isArray(value)) return normalizeList(value, now);
  if (isRecord(value) && Array.isArray(value.suggestions)) return normalizeList(value.suggestions, now);
  const suggestion = normalizeSuggestion(value, now, 0);
  return suggestion ? [suggestion] : [];
}

function tryJson(value: string): { ok: boolean; value?: unknown } {
  try {
    return { ok: true, value: JSON.parse(value) as unknown };
  } catch {
    return { ok: false };
  }
}

function parseMarkdown(text: string, now: number): SkillSuggestion[] {
  const headings = [...text.matchAll(/^#{1,3}\s+(.+?)\s*$/gm)];
  const values = headings.map((heading, index) => {
    const bodyStart = (heading.index ?? 0) + heading[0].length;
    const bodyEnd = headings[index + 1]?.index ?? text.length;
    return {
      title: heading[1],
      body: text.slice(bodyStart, bodyEnd).trim(),
    };
  });
  return normalizeList(values, now);
}

export function parseSkillSuggestions(raw: unknown, now = Date.now()): SkillSuggestion[] {
  if (typeof raw !== "string") return parseValue(raw, now);
  const text = raw.trim();
  if (!text) return [];

  const candidates = [text];
  for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }
  const arrayStart = text.indexOf("[");
  const arrayEnd = text.lastIndexOf("]");
  if (arrayStart >= 0 && arrayEnd > arrayStart) candidates.push(text.slice(arrayStart, arrayEnd + 1));
  const objectStart = text.indexOf("{");
  const objectEnd = text.lastIndexOf("}");
  if (objectStart >= 0 && objectEnd > objectStart) candidates.push(text.slice(objectStart, objectEnd + 1));

  for (const candidate of candidates) {
    const parsed = tryJson(candidate);
    if (parsed.ok) return parseValue(parsed.value, now);
  }
  return parseMarkdown(text, now);
}

export function addSkillSuggestion(
  suggestions: readonly SkillSuggestion[],
  input: SkillSuggestionInput,
  now = Date.now(),
): SkillSuggestion[] {
  const suggestion = normalizeSuggestion(input, now, 0);
  if (!suggestion) return [...suggestions];
  if (!input.id) {
    suggestion.id = `skill-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }
  return [suggestion, ...suggestions.filter((candidate) => candidate.id !== suggestion.id)];
}

export function decideSkillSuggestion(
  suggestions: readonly SkillSuggestion[],
  id: string,
  decision: SkillDecision,
): SkillSuggestion[] {
  if (!isStatus(decision)) return [...suggestions];
  return suggestions.map((suggestion) => suggestion.id === id ? { ...suggestion, status: decision } : suggestion);
}

export function pendingSkillSuggestions(suggestions: readonly SkillSuggestion[]): SkillSuggestion[] {
  return suggestions.filter((suggestion) => suggestion.status === "pending");
}

function slug(value: string): string {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "") || "skill";
}

function yamlValue(value: string): string {
  const oneLine = value.replace(/\s+/g, " ").trim();
  if (!oneLine) return '""';
  const plain = /^[A-Za-z0-9][A-Za-z0-9 _.,()/+'-]*$/.test(oneLine)
    && !oneLine.includes(": ")
    && !oneLine.includes(" #");
  return plain ? oneLine : JSON.stringify(oneLine);
}

export function skillMarkdown(suggestion: Pick<SkillSuggestion, "title" | "body">): string {
  const title = suggestion.title.trim() || "Learned skill";
  const body = suggestion.body.trim();
  return `---\nname: ${slug(title)}\ndescription: ${yamlValue(title)}\n---\n\n${body}${body ? "\n" : ""}`;
}

export function loadSkillSuggestions(): SkillSuggestion[] {
  try {
    const raw = storage()?.getItem(SKILL_SUGGESTIONS_KEY);
    if (!raw) return [];
    return parseSkillSuggestions(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

export function saveSkillSuggestions(suggestions: readonly SkillSuggestion[]): SkillSuggestion[] {
  const saved = parseSkillSuggestions([...suggestions]);
  try {
    storage()?.setItem(SKILL_SUGGESTIONS_KEY, JSON.stringify(saved));
  } catch {
    // Storage can be unavailable or full; the caller still receives the normalized list.
  }
  return saved;
}