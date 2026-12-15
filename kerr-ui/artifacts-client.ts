import type { ArtifactItem } from "./artifacts";

export class ArtifactFileTooLargeError extends Error {
  constructor() { super("The file exceeds the review limit."); }
}

export async function fetchArtifacts(options: { botId?: string; type?: string; q?: string } = {}): Promise<ArtifactItem[]> {
  const params = new URLSearchParams();
  if (options.botId) params.set("botId", options.botId);
  if (options.type && options.type !== "all") params.set("type", options.type);
  if (options.q) params.set("q", options.q);
  const query = params.toString();
  const response = await fetch(`/api/kerr/artifacts${query ? `?${query}` : ""}`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.json().catch(() => null) as { items?: unknown } | null;
  if (!Array.isArray(body?.items)) return [];
  return body.items.filter((item): item is ArtifactItem => Boolean(item)
    && typeof item === "object"
    && typeof (item as ArtifactItem).id === "string"
    && typeof (item as ArtifactItem).threadId === "string"
    && typeof (item as ArtifactItem).messageId === "string"
    && typeof (item as ArtifactItem).title === "string"
    && ["image", "file", "link"].includes((item as ArtifactItem).kind));
}

/** Reads a local artifact through the message that shared it, never by path alone. */
export async function fetchArtifactFile(item: ArtifactItem, options: { maxBytes?: number; signal?: AbortSignal } = {}): Promise<Blob> {
  if (!item.path) throw new Error("This output has no local file.");
  const response = await fetch(`/api/threads/${encodeURIComponent(item.threadId)}/messages/${encodeURIComponent(item.messageId)}/file`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: item.path }),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: unknown } | null;
    throw new Error(typeof body?.error === "string" ? body.error : `HTTP ${response.status}`);
  }
  if (options.maxBytes === undefined) return response.blob();
  const type = response.headers.get("content-type") ?? "";
  const body = response.body;
  if (!body) return new Blob([], { type });
  const reader = body.getReader();
  const chunks: ArrayBuffer[] = [];
  let total = 0;
  try {
    if (Number(response.headers.get("content-length")) > options.maxBytes) {
      void reader.cancel().catch(() => undefined);
      throw new ArtifactFileTooLargeError();
    }
    for (;;) {
      const result = await reader.read();
      if (result.done) return new Blob(chunks, { type });
      total += result.value.byteLength;
      if (total > options.maxBytes) {
        void reader.cancel().catch(() => undefined);
        throw new ArtifactFileTooLargeError();
      }
      const chunk = new Uint8Array(result.value.byteLength);
      chunk.set(result.value);
      chunks.push(chunk.buffer);
    }
  } finally {
    reader.releaseLock();
  }
}
