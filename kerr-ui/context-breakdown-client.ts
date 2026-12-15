import type { ContextBreakdown } from "../shared/context-breakdown";

/** The engine's own context categories for this thread. Null means it cannot report them. */
export async function fetchContextBreakdown(profileId: string, threadId: string): Promise<ContextBreakdown | null> {
  try {
    const response = await fetch(`/api/bots/${encodeURIComponent(profileId)}/context`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ threadId }),
    });
    if (!response.ok) return null;
    const body = await response.json().catch(() => null) as { breakdown?: ContextBreakdown | null } | null;
    return body?.breakdown ?? null;
  } catch {
    return null;
  }
}