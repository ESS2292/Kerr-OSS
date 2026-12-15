export type MemorySuggestionStatus = "pending" | "approved" | "rejected";

export interface MemorySuggestion {
  id: string;
  title: string;
  body: string;
  status: MemorySuggestionStatus;
  createdAt: number;
}

export function parseSuggestions(raw: string): MemorySuggestion[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s): s is MemorySuggestion => {
      if (!s || typeof s !== "object") return false;
      const item = s as Partial<MemorySuggestion>;
      return typeof item.id === "string"
        && typeof item.title === "string"
        && typeof item.body === "string"
        && (item.status === "pending" || item.status === "approved" || item.status === "rejected")
        && typeof item.createdAt === "number";
    });
  } catch {
    return [];
  }
}

export function addSuggestion(
  list: MemorySuggestion[],
  input: { id: string; title: string; body: string; createdAt: number },
): MemorySuggestion[] {
  const title = input.title.trim();
  const body = input.body.trim();
  if (!title || !body) return list;
  const suggestion: MemorySuggestion = { id: input.id, title, body, status: "pending", createdAt: input.createdAt };
  return [suggestion, ...list.filter((s) => s.id !== suggestion.id)];
}

export function decideSuggestion(
  list: MemorySuggestion[],
  id: string,
  status: "approved" | "rejected",
): MemorySuggestion[] {
  return list.map((s) => (s.id === id && s.status === "pending" ? { ...s, status } : s));
}

export function pendingSuggestions(list: MemorySuggestion[]): MemorySuggestion[] {
  return list.filter((s) => s.status === "pending").sort((a, b) => b.createdAt - a.createdAt);
}
export interface MemorySaveInput {
  title: string;
  body: string;
}

export interface MemorySaveResult {
  ok: boolean;
  path?: string;
  error?: string;
}

/** Saves one pending suggestion only after an explicit approval, and records approval only after the save succeeds. */
export async function approveSuggestion(
  list: MemorySuggestion[],
  id: string,
  save: (input: MemorySaveInput) => Promise<MemorySaveResult>,
): Promise<{ suggestions: MemorySuggestion[]; saved: boolean; error?: string }> {
  const target = list.find((s) => s.id === id && s.status === "pending");
  if (!target) return { suggestions: list, saved: false, error: "That suggestion is no longer waiting for approval." };
  try {
    const result = await save({ title: target.title, body: target.body });
    if (!result.ok) return { suggestions: list, saved: false, error: result.error ?? "Could not save team memory." };
    return { suggestions: decideSuggestion(list, id, "approved"), saved: true };
  } catch (error) {
    return { suggestions: list, saved: false, error: error instanceof Error ? error.message : String(error) };
  }
}
