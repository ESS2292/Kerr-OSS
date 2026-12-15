export interface OptimizePromptInput {
  botId: string;
  threadId: string;
  draft: string;
  context?: readonly string[];
}

export interface OptimizePromptResult {
  optimized: string;
  changed: boolean;
}

/** One draft rewrite for review. The caller decides whether to use it; this never sends a turn. */
export async function optimizePrompt(input: OptimizePromptInput): Promise<OptimizePromptResult> {
  const response = await fetch("/api/prompt-optimize", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      botId: input.botId,
      threadId: input.threadId,
      draft: input.draft,
      context: input.context ?? [],
    }),
  });
  const body = await response.json().catch(() => null) as { optimized?: unknown; changed?: unknown; error?: unknown } | null;
  if (!response.ok) throw new Error(typeof body?.error === "string" ? body.error : `HTTP ${response.status}`);
  if (typeof body?.optimized !== "string") return { optimized: input.draft, changed: false };
  return { optimized: body.optimized, changed: body.changed === true };
}