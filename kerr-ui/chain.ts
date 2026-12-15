// Chain of command in the window: records agent handoffs MausBot runs (read from /api/team-map) so the managers on the
// path are informed, and carries "ask an agent" requests from the Code tab and their answers back.
import { createSession, lastAgentText, onTurnDone, send } from "./client";

export type ChainEntry = { id: string; at: number; from: string; to: string; hops: string[]; thread: string; kind: "handoff" | "ask" | "to-code" | "answer"; note: string };

let chainCache: { at: number; data: ChainEntry[] } | null = null;
let chainInflight: Promise<ChainEntry[]> | null = null;

export async function record(entry: { from: string; to: string; thread: string; kind: ChainEntry["kind"]; note?: string }): Promise<void> {
  chainCache = null;
  await fetch("/api/kerr/chain", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(entry) }).catch(() => undefined);
}

/** Reads recent chain hops, coalescing concurrent callers and caching for 4s across tabs. */
export function loadChain(fresh = false): Promise<ChainEntry[]> {
  if (!fresh && chainCache && Date.now() - chainCache.at < 4_000) return Promise.resolve(chainCache.data);
  if (chainInflight) return chainInflight;
  chainInflight = fetch("/api/kerr/chain")
    .then((res) => res.json().catch(() => ({})) as Promise<{ chain?: ChainEntry[] }>)
    .then((body) => {
      const data = body.chain ?? [];
      chainCache = { at: Date.now(), data };
      return data;
    })
    .finally(() => { chainInflight = null; });
  return chainInflight;
}

export type TeamEdge = { sourceBotId: string; targetBotId: string; threadId: string };
const seen = new Set<string>();
const edgeListeners = new Set<(edges: TeamEdge[]) => void>();
let latestEdges: TeamEdge[] = [];
let watching = false;

/** Subscribes to live /api/team-map edges shared from watchHandoffs() (avoids duplicate polling). */
export function subscribeTeamEdges(listener: (edges: TeamEdge[]) => void): () => void {
  edgeListeners.add(listener);
  listener(latestEdges);
  return () => { edgeListeners.delete(listener); };
}

/** Polls the live handoffs every few seconds and records each new one once. */
export function watchHandoffs(): void {
  if (watching) return;
  watching = true;
  const tick = async () => {
    try {
      const res = await fetch("/api/team-map");
      if (!res.ok) return;
      const map = await res.json() as { queued?: TeamEdge[]; running?: TeamEdge[] };
      const active = [...(map.queued ?? []), ...(map.running ?? [])];
      const changed = active.length !== latestEdges.length || active.some((e, i) => {
        const p = latestEdges[i];
        return !p || p.sourceBotId !== e.sourceBotId || p.targetBotId !== e.targetBotId || p.threadId !== e.threadId;
      });
      if (changed) {
        latestEdges = active;
        for (const fn of edgeListeners) fn(latestEdges);
      }
      for (const e of active) {
        const key = `${e.sourceBotId}|${e.targetBotId}|${e.threadId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        void record({ from: e.sourceBotId, to: e.targetBotId, thread: e.threadId, kind: "handoff" });
      }
    } catch { /* next tick */ }
  };
  const loop = () => { void tick().finally(() => setTimeout(loop, document.hidden ? 20_000 : 8_000)); };
  loop();
}

// ---------- asking an agent from a coding session ----------

type PendingAsk = { askThread: string; agent: string; coder: string; codeThread: string; agentName: string };
const KEY = "kerr.pendingAsks";
const readPending = (): PendingAsk[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? "[]") as PendingAsk[]; } catch { return []; } };
const writePending = (list: PendingAsk[]) => { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* this window only */ } };

async function deliver(ask: PendingAsk): Promise<void> {
  const { text } = await lastAgentText(ask.askThread);
  writePending(readPending().filter((p) => p.askThread !== ask.askThread));
  await record({ from: ask.agent, to: ask.coder, thread: ask.codeThread, kind: "answer", note: text.slice(0, 200) });
  await send(ask.coder, ask.codeThread, `Answer from ${ask.agentName} (through the chain of command):\n\n${text}`);
}

let listening = false;
/** Delivers answers to asks this window sent, including ones answered while it was closed. */
export function watchAsks(): void {
  if (listening) return;
  listening = true;
  onTurnDone((thread, ok) => {
    const ask = readPending().find((p) => p.askThread === thread);
    if (ask && ok) void deliver(ask).catch(() => undefined);
  });
  for (const ask of readPending()) {
    void lastAgentText(ask.askThread).then((last) => { if (last.lastIsAgent) void deliver(ask); }, () => undefined);
  }
}

/** A coding session asks another agent; the answer comes back into the session when the agent replies. */
export async function askAgent(input: { coder: string; codeThread: string; codeTitle: string; agent: string; agentName: string; question: string }): Promise<string> {
  watchAsks();
  const askThread = await createSession(input.agent, `Ask · ${input.codeTitle}`);
  writePending([...readPending(), { askThread, agent: input.agent, coder: input.coder, codeThread: input.codeThread, agentName: input.agentName }]);
  await record({ from: input.coder, to: input.agent, thread: input.codeThread, kind: "ask", note: input.question.slice(0, 200) });
  await send(input.agent, askThread, `A coder working on "${input.codeTitle}" asks you, through the chain of command:\n\n${input.question.trim()}\n\nAnswer it directly; your answer goes back into their session.`);
  return askThread;
}
