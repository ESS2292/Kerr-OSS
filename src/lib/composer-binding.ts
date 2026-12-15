import { isNewChatThread } from "../state/new-chat";

export interface ThreadSelectionTarget {
  generation: number;
  agentId: string;
  threadId: string;
  project?: string | null;
  jobId?: string | null;
  at?: number;
}

export interface RequestedThreadState {
  threadId: string;
  generation: number;
}

export interface SwitchFailureState {
  threadId: string;
  generation: number;
  reason: string;
}

let navGenerationCounter = 0;

export function nextNavigationGeneration(): number {
  navGenerationCounter += 1;
  return navGenerationCounter;
}

export interface BindingBotLike {
  id: string;
  threadId: string;
  switchingTo?: string;
  awaitingThreadSnapshot?: boolean;
}

export interface BindingStateLike {
  selectedId: string;
  activeView: string;
  hydrated?: true;
  bots: readonly BindingBotLike[];
  requestedThreads?: Readonly<Record<string, RequestedThreadState>>;
  switchFailures?: Readonly<Record<string, SwitchFailureState>>;
}

export interface BindingCheckResult {
  ok: boolean;
  reason?: string;
}

export function checkComposerBinding(params: {
  expectedTarget?: ThreadSelectionTarget | null;
  bot?: BindingBotLike | null;
  selectedId?: string;
  activeView?: string;
  requested?: RequestedThreadState | null;
}): BindingCheckResult {
  const { expectedTarget, bot, selectedId, activeView, requested } = params;
  if (!bot) return { ok: false, reason: "Conversation is not loaded yet." };
  if (bot.awaitingThreadSnapshot) return { ok: false, reason: "Conversation snapshot is still loading." };
  if (bot.switchingTo) return { ok: false, reason: `Switching conversation to ${bot.switchingTo}.` };
  if (requested && requested.threadId !== bot.threadId) {
    return { ok: false, reason: `Requested thread ${requested.threadId} does not match loaded thread ${bot.threadId}.` };
  }
  if (!expectedTarget) return { ok: true };
  if (bot.id !== expectedTarget.agentId) {
    return { ok: false, reason: `Loaded agent ${bot.id} does not match selected agent ${expectedTarget.agentId}.` };
  }
  if (selectedId !== undefined && selectedId !== expectedTarget.agentId) {
    return { ok: false, reason: `Selected agent ${selectedId || "(none)"} does not match target ${expectedTarget.agentId}.` };
  }
  if (activeView !== undefined && activeView !== "chat") {
    return { ok: false, reason: `Active view ${activeView} is not chat.` };
  }
  if (bot.threadId !== expectedTarget.threadId) {
    return { ok: false, reason: `Loaded thread ${bot.threadId} does not match requested thread ${expectedTarget.threadId}.` };
  }
  if (requested && requested.generation > expectedTarget.generation) {
    return { ok: false, reason: "A newer navigation superseded this composer selection." };
  }
  return { ok: true };
}

export function verifySendBeforeDispatch(params: {
  state: BindingStateLike;
  botId: string;
  threadId?: string;
  expectedBotId?: string;
  expectedThreadId?: string;
  expectedNavGen?: number;
}): BindingCheckResult {
  const { state, botId, threadId, expectedBotId, expectedThreadId, expectedNavGen } = params;
  if (!expectedBotId && !expectedThreadId && expectedNavGen === undefined) {
    const bot = state.bots.find((candidate) => candidate.id === botId);
    if (bot?.switchingTo && threadId && bot.switchingTo !== threadId && !isNewChatThread(threadId)) {
      return { ok: false, reason: `Conversation is switching to ${bot.switchingTo}.` };
    }
    if (bot?.awaitingThreadSnapshot) {
      return { ok: false, reason: "Conversation snapshot is still loading." };
    }
    return { ok: true };
  }
  const bot = state.bots.find((candidate) => candidate.id === botId);
  if (!bot) return { ok: false, reason: "Target agent is not loaded." };
  if (expectedBotId && (bot.id !== expectedBotId || state.selectedId !== expectedBotId || state.activeView !== "chat")) {
    return { ok: false, reason: "Selected agent changed before send." };
  }
  if (bot.awaitingThreadSnapshot) return { ok: false, reason: "Conversation snapshot is still loading." };
  if (bot.switchingTo) return { ok: false, reason: "Conversation is still switching." };
  const targetThread = expectedThreadId ?? threadId;
  if (targetThread && !isNewChatThread(targetThread)) {
    if (bot.threadId !== targetThread) {
      return { ok: false, reason: `Loaded thread ${bot.threadId} does not match requested thread ${targetThread}.` };
    }
    const requested = state.requestedThreads?.[botId];
    if (requested && requested.threadId !== targetThread) {
      return { ok: false, reason: `Requested thread ${requested.threadId} replaced ${targetThread}.` };
    }
    if (requested && expectedNavGen !== undefined && requested.generation > expectedNavGen) {
      return { ok: false, reason: "Navigation generation changed before send." };
    }
  }
  return { ok: true };
}

export function clearSubmittedDraftOnAccept(
  draftId: string,
  submittedRevision: number,
  currentRevision: number,
  onClearLocal: () => void,
  clearStoredDraft: (id: string) => void,
): void {
  if (currentRevision !== submittedRevision) return;
  clearStoredDraft(draftId);
  onClearLocal();
}

export function isConfirmingDispatch(dispatch: unknown): boolean {
  return Boolean(dispatch && typeof dispatch === "function" && (dispatch as { confirmsSend?: boolean }).confirmsSend === true);
}
