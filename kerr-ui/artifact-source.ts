import { useSyncExternalStore } from "react";

export type ArtifactSource = { readonly threadId: string; readonly messageId: string };

let source: ArtifactSource | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function readArtifactSource(): ArtifactSource | null {
  return source;
}

export function requestArtifactSource(threadId: string, messageId: string): void {
  if (!threadId || !messageId) return;
  source = { threadId, messageId };
  for (const listener of listeners) listener();
}

export function clearArtifactSource(request: ArtifactSource): void {
  if (source !== request) return;
  source = null;
  for (const listener of listeners) listener();
}

export function useArtifactSource(threadId: string | null): ArtifactSource | null {
  const read = () => source?.threadId === threadId ? source : null;
  return useSyncExternalStore(subscribe, read, () => null);
}
