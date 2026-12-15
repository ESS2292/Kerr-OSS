export type ArtifactKind = "image" | "file" | "link";

export interface ArtifactItem {
  id: string;
  botId: string;
  threadId: string;
  messageId: string;
  at: number;
  kind: ArtifactKind;
  title: string;
  path?: string;
  url?: string;
  reference?: true;
}

export const ARTIFACT_DISMISSALS_KEY = "kerr.artifactDismissals.v1";

export function artifactDismissals(): Set<string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(ARTIFACT_DISMISSALS_KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export function dismissArtifact(id: string): Set<string> {
  const next = artifactDismissals();
  next.add(id);
  try { localStorage.setItem(ARTIFACT_DISMISSALS_KEY, JSON.stringify([...next])); } catch { /* storage unavailable */ }
  return next;
}

export function visibleArtifacts(
  items: readonly ArtifactItem[],
  options: { type: ArtifactKind | "all"; query: string; dismissed: ReadonlySet<string> },
): ArtifactItem[] {
  const query = options.query.trim().toLowerCase();
  return items.filter((item) => {
    if (options.dismissed.has(item.id)) return false;
    if (options.type !== "all" && item.kind !== options.type) return false;
    if (!query) return true;
    return `${item.title} ${item.path ?? ""} ${item.url ?? ""}`.toLowerCase().includes(query);
  });
}
