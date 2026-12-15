// An agent's conversation inside Kerr's Agents tab: MausBot's working chat (transcript, composer, approval and question
// cards, attachments, voice) for the picked agent, under Kerr's layout and styles.
import { useEffect, useRef, useState } from "react";
import { ChatView } from "@/components/ChatView";
import { HandoffExchangeHost } from "@/components/HandoffExchange";
import { ThreadRefsProvider } from "@/components/ThreadRefs";
import { ComputerPanel } from "@/components/lazy-screens";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { useStoreRef } from "@/state/store-ref";
import { loadThroughMessage } from "@/lib/focus-message";
import { nextNavigationGeneration, type ThreadSelectionTarget } from "@/lib/composer-binding";
import { clearArtifactSource, readArtifactSource, useArtifactSource } from "./artifact-source";
import { Skeleton } from "./EmptyState";
import { toast } from "./Toasts";
import { TurnTelemetryBar } from "./TurnTelemetryBar";

export function AgentChat({
  agentId,
  threadId,
  target = null,
  threadRequestKey = 0,
}: {
  agentId: string;
  /** A session of this agent to show instead of its current one. */
  threadId?: string | null;
  /** Explicit selection metadata (project, job, agent, thread, monotonic navigation generation). */
  target?: ThreadSelectionTarget | null;
  /** Monotonic counter incremented on explicit navigation requests (e.g. Open source) so even a repeat click re-verifies the target thread. */
  threadRequestKey?: number;
}) {
  const dispatch = useStoreDispatch();
  const store = useStoreRef();
  const bot = useStoreSelector((s) => s.bots.find((b) => b.id === agentId) ?? null);
  const selected = useStoreSelector((s) => s.selectedId === agentId && s.activeView === "chat");
  const hydrated = useStoreSelector((s) => Boolean(s.hydrated));
  const switchFailure = useStoreSelector((s) => s.switchFailures?.[agentId] ?? null);
  const requestedStore = useStoreSelector((s) => s.requestedThreads?.[agentId] ?? null);
  const known = Boolean(bot);
  const showing = bot?.threadId;
  const requestedThread = target?.threadId ?? threadId ?? null;
  const [retryBump, setRetryBump] = useState(0);
  const baseGeneration = target?.generation ?? threadRequestKey;
  const effectiveGeneration = retryBump > 0 ? Math.max(baseGeneration, retryBump) : baseGeneration;
  const lastDispatchedKey = useRef<string | null>(null);
  const generation = useStoreSelector((s) => (showing ? s.transcriptGeneration[showing] ?? 0 : 0));
  const targetReady = Boolean(
    hydrated &&
    bot &&
    selected &&
    !bot.awaitingThreadSnapshot &&
    !bot.switchingTo &&
    (!requestedThread || bot.threadId === requestedThread),
  );
  const artifactSource = useArtifactSource(targetReady && showing ? showing : null);
  // The chat header's computer button opens the agent's computer, browser and phone panel beside the chat.
  const computer = useStoreSelector((s) => s.computerOpen);

  useEffect(() => {
    lastDispatchedKey.current = null;
  }, [agentId, requestedThread, effectiveGeneration]);

  useEffect(() => {
    if (!known) return;
    if (requestedThread) {
      if (showing === requestedThread && !bot?.switchingTo && !bot?.awaitingThreadSnapshot) {
        lastDispatchedKey.current = null;
        if (!selected) dispatch({ type: "select", id: agentId });
        return;
      }
      const failedForThis =
        switchFailure &&
        switchFailure.threadId === requestedThread &&
        switchFailure.generation >= effectiveGeneration;
      if (failedForThis) return;
      const dispatchKey = `${agentId}:${requestedThread}:${effectiveGeneration}`;
      if (!bot?.awaitingThreadSnapshot && bot?.switchingTo !== requestedThread && lastDispatchedKey.current !== dispatchKey) {
        lastDispatchedKey.current = dispatchKey;
        const navGen = effectiveGeneration > 0 ? effectiveGeneration : nextNavigationGeneration();
        dispatch({ type: "switchTask", botId: agentId, threadId: requestedThread, generation: navGen });
      }
      return;
    }
    if (!selected) dispatch({ type: "select", id: agentId });
  }, [agentId, known, selected, showing, requestedThread, effectiveGeneration, bot?.awaitingThreadSnapshot, bot?.switchingTo, switchFailure, dispatch]);

  useEffect(() => {
    if (!artifactSource) return;
    const owner = store.state().bots.find((candidate) => candidate.id === agentId && candidate.threadId === artifactSource.threadId);
    if (!owner) return;
    const controller = new AbortController();
    const id = artifactSource.messageId;
    let found = owner.messages.some((message) => message.id === id);
    void loadThroughMessage(
      owner,
      id,
      generation,
      (action) => {
        if (action.type === "olderMessages") found ||= action.messages.some((message) => message.id === id);
        dispatch(action);
      },
      controller.signal,
    ).then(
      () => {
        if (controller.signal.aborted || readArtifactSource() !== artifactSource) return;
        if (found) dispatch({ type: "focusMessage", threadId: artifactSource.threadId, messageId: id });
        else toast("The source message isn’t available in this chat.", { tone: "error" });
        clearArtifactSource(artifactSource);
      },
      () => {
        if (controller.signal.aborted || readArtifactSource() !== artifactSource) return;
        toast("Couldn’t load the source message.", { tone: "error" });
        clearArtifactSource(artifactSource);
      },
    );
    return () => controller.abort();
  }, [agentId, artifactSource, dispatch, generation, store]);

  if (!bot || !hydrated) {
    return <div className="agent-chat loading"><Skeleton label="Loading the conversation" lines={5} /></div>;
  }
  const hasMissingFailure = Boolean(
    requestedThread &&
    bot.threadId !== requestedThread &&
    switchFailure &&
    switchFailure.threadId === requestedThread &&
    switchFailure.generation >= effectiveGeneration,
  );
  if (hasMissingFailure && requestedThread) {
    return (
      <div className="agent-chat loading" role="alert" data-switch-failed={requestedThread}>
        <p>{switchFailure?.reason || "Couldn't open the requested conversation."}</p>
        <button
          type="button"
          className="ghost small"
          onClick={() => {
            lastDispatchedKey.current = null;
            setRetryBump(nextNavigationGeneration());
          }}
        >
          Retry
        </button>
      </div>
    );
  }
  // Never show a different thread's composer while switching or resolving an explicitly requested thread.
  if (!targetReady) {
    return (
      <div className="agent-chat loading" data-switching-thread={requestedThread ?? bot.switchingTo ?? bot.threadId}>
        <Skeleton label="Opening conversation" lines={5} />
      </div>
    );
  }
  const resolvedTarget: ThreadSelectionTarget = {
    generation: Math.max(effectiveGeneration, requestedStore?.generation ?? 0),
    agentId: bot.id,
    threadId: requestedThread ?? bot.threadId,
    project: target?.project ?? (bot as { cwd?: string }).cwd ?? null,
    jobId: target?.jobId ?? null,
    at: target?.at,
  };
  const lastUsage = [...(bot.messages ?? [])].reverse().find((m) => (m as { usage?: unknown }).usage) as
    | { usage?: { inputTokens?: number; cachedInputTokens?: number; outputTokens?: number } }
    | undefined;
  return (
    <div className={`agent-chat${computer ? " with-computer" : ""}`} data-bound-thread={resolvedTarget.threadId}>
      <ThreadRefsProvider>
        <div className="agent-chat-column">
          <HandoffExchangeHost bot={bot}>
            <ChatView key={`${bot.id}:${bot.threadId}`} bot={bot} expectedTarget={resolvedTarget} />
          </HandoffExchangeHost>
          <TurnTelemetryBar
            botId={bot.id}
            threadId={bot.threadId}
            cwd={(bot as { cwd?: string }).cwd}
            busy={Boolean(bot.busy)}
            messageCount={bot.messages?.length ?? 0}
            lastUsage={lastUsage?.usage ?? null}
          />
        </div>
        {computer && <div className="agent-computer"><ComputerPanel key={`computer:${bot.id}`} bot={bot} /></div>}
      </ThreadRefsProvider>
    </div>
  );
}
