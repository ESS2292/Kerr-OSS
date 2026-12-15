// The Kerr shell's only door to the harness server. Every read and write goes through the routes listed in
// docs/kerr/api-inventory.md; the shell keeps drafts, selection and caches, the server owns everything else.
import { useCallback, useSyncExternalStore } from "react";
import type { CatalogModel, Selection } from "./switch-preview";
import { approvalModeFor, isApprovalMode, type ApprovalMode } from "../shared/approval-mode";
import { onTrimMemory, reportSseDelta, reportWarmThreads } from "./perf-health";
import { readCouncil } from "./council-session";

export interface Profile {
  id: string;
  name: string;
  engine: string;
  model: string;
  approvalMode: string;
  chief: boolean;
  /** The department (MausBot section); empty means General. */
  section: string;
  title: string;
  /** What the agent is for, as MausBot keeps it. */
  description: string;
  /** How the agent looks: MausBot's mascot fields, drawn by its own avatar. */
  look: AgentLook;
  /** The agent's main thread, where its own model lives. */
  mainThread: string;
  /** The latest line of its main conversation, for the roster. */
  preview: string;
}

export interface AgentLook {
  name?: string;
  color: "green" | "blue" | "purple" | "orange" | "pink" | "red" | "yellow" | "teal" | "chrome";
  avatarUrl?: string | null;
  mascotBody?: string | null;
  mascotFaceColor?: string | null;
  mascotBodyColor?: string | null;
  mascotMaterial?: string | null;
}

export type SessionState = "running" | "needs-you" | "idle" | "failed";

export interface Session {
  threadId: string;
  approvalMode?: ApprovalMode;
  profileId: string;
  title: string;
  state: SessionState;
  unread: boolean;
  updatedAt: number;
  cwd: string | null;
  /** The model this session runs on (its own pick, or its profile's). */
  model: Selection | null;
  /** Context the session used on its last turn, when the engine reported it. */
  contextTokens: number | null;
  /** The model's context window on the last turn, when reported. */
  contextWindow: number | null;
}

export interface ToolCall {
  id: string;
  title: string;
  summary: string;
  input: string;
  done: boolean;
  ok?: boolean;
  /** The person or a policy refused the call, so it never ran. */
  denied?: boolean;
}

export type Row =
  | { kind: "user" | "agent"; id: string; at: number; text: string }
  | { kind: "tool"; id: string; at: number; tool: ToolCall }
  | { kind: "turn"; id: string; at: number; ok: boolean; cost?: number }
  | { kind: "ask"; id: string; at: number; requestId: string; tool: string; summary: string; question: boolean; choices: string[]; allowSession: boolean; resolved?: string };

export interface Usage {
  input: number;
  output: number;
  cost: number;
}

interface State {
  connected: boolean;
  loaded: boolean;
  error: string | null;
  profiles: Profile[];
  sessions: Session[];
  rows: Record<string, Row[]>;
  live: Record<string, string>;
  usage: Record<string, Usage>;
  attention: number;
}

const ROSTER_CACHE_KEY = "kerr.rosterCache.v1";

function loadCachedRoster(): Pick<State, "profiles" | "sessions" | "loaded" | "attention"> {
  try {
    if (typeof localStorage === "undefined") return { profiles: [], sessions: [], loaded: false, attention: 0 };
    const raw = JSON.parse(localStorage.getItem(ROSTER_CACHE_KEY) ?? "null") as { profiles?: Profile[]; sessions?: Session[] } | null;
    if (!raw || !Array.isArray(raw.profiles) || !Array.isArray(raw.sessions) || (!raw.profiles.length && !raw.sessions.length)) {
      return { profiles: [], sessions: [], loaded: false, attention: 0 };
    }
    const sessions = raw.sessions.slice(0, 40);
    return {
      profiles: raw.profiles,
      sessions,
      loaded: true,
      attention: sessions.filter((s) => s.state === "needs-you").length,
    };
  } catch {
    return { profiles: [], sessions: [], loaded: false, attention: 0 };
  }
}

let rosterSaveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleRosterCacheSave(profiles: Profile[], sessions: Session[]): void {
  if (typeof localStorage === "undefined") return;
  if (rosterSaveTimer !== null) return;
  rosterSaveTimer = setTimeout(() => {
    rosterSaveTimer = null;
    try {
      localStorage.setItem(ROSTER_CACHE_KEY, JSON.stringify({ profiles, sessions: sessions.slice(0, 40) }));
    } catch { /* quota or storage unavailable */ }
  }, 800);
}

const initialRoster = loadCachedRoster();
let state: State = {
  connected: false,
  loaded: initialRoster.loaded,
  error: null,
  profiles: initialRoster.profiles,
  sessions: initialRoster.sessions,
  rows: {},
  live: {},
  usage: {},
  attention: initialRoster.attention,
};
const listeners = new Set<() => void>();
let notifyQueued = false;

const liveListeners = new Map<string, Set<() => void>>();

function notifyLive(threadId: string): void {
  const set = liveListeners.get(threadId);
  if (set) for (const listener of set) listener();
}

function subscribeStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function notify(): void {
  notifyQueued = false;
  for (const listener of listeners) listener();
}

/** Several writes in one task (a turn ending appends a row, resets live text and marks the session) reach React once. */
function set(next: Partial<State>): void {
  state = { ...state, ...next };
  if (notifyQueued) return;
  notifyQueued = true;
  queueMicrotask(notify);
}

export function useKerr<T>(pick: (s: State) => T): T {
  return useSyncExternalStore(subscribeStore, () => pick(state));
}

/** Thread-scoped streaming text subscription: 60Hz token chunks notify only this thread's bubble, never global listeners. */
export function useKerrLive(threadId: string | null | undefined): string {
  const subscribe = useCallback((listener: () => void) => {
    if (!threadId) return () => undefined;
    let set = liveListeners.get(threadId);
    if (!set) { set = new Set(); liveListeners.set(threadId, set); }
    set.add(listener);
    return () => {
      set!.delete(listener);
      if (set!.size === 0) liveListeners.delete(threadId);
    };
  }, [threadId]);
  return useSyncExternalStore(subscribe, () => (threadId ? state.live[threadId] ?? "" : ""));
}

const DEFAULT_API_TIMEOUT_MS = 20_000;
const RETRYABLE_STATUS = new Set([502, 503, 504]);

async function api<T>(path: string, init?: RequestInit, timeoutMs = DEFAULT_API_TIMEOUT_MS): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const canRetry = method === "GET";
  for (let attempt = 0; ; attempt++) {
    const ctrl = new AbortController();
    let timedOut = false;
    const outer = init?.signal;
    const onOuterAbort = () => ctrl.abort(outer?.reason);
    if (outer) {
      if (outer.aborted) ctrl.abort(outer.reason);
      else outer.addEventListener("abort", onOuterAbort, { once: true });
    }
    const timer = timeoutMs > 0
      ? setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs)
      : undefined;
    try {
      const res = await fetch(path, {
        ...init,
        signal: ctrl.signal,
        headers: { "content-type": "application/json", ...init?.headers },
      });
      if (canRetry && attempt === 0 && RETRYABLE_STATUS.has(res.status)) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(typeof body?.error === "string" ? body.error : `${res.status} ${res.statusText}`) as Error & { status?: number };
        err.status = res.status;
        throw err;
      }
      return body as T;
    } catch (err) {
      if (timedOut) throw new Error(`Request timed out (${Math.round(timeoutMs / 1000)}s): ${path}`);
      throw err;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (outer) outer.removeEventListener("abort", onOuterAbort);
    }
  }
}

interface ServerTask {
  threadId: string; cwd?: string; title?: string; busy?: boolean; activity?: string; unread?: boolean; updatedAt?: number; waitingForTeammates?: boolean;
  approvalMode?: ApprovalMode;
  autoApprove?: boolean;
  modelSelection?: { instanceId?: string; model?: string; effort?: string };
  archivedAt?: number;
  usage?: { context?: { tokens?: number; window?: number } };
}
type ServerBot = { id: string; name: string; hidden?: boolean; chiefOfStaff?: boolean; section?: string; title?: string; description?: string; approvalMode?: string; modelSelection?: { instanceId?: string; model?: string }; tasks?: ServerTask[]; threadId?: string; mainThreadId?: string; messages?: { id?: string; role?: string; kind?: string; text?: string }[] } & Partial<Omit<AgentLook, "name">>
interface ServerMessage { id: string; at: number; role: string; kind: string; text?: string }

function sessionState(task: ServerTask): SessionState {
  if (task.activity === "waiting" || task.activity === "asking") return "needs-you";
  if (task.busy || (task.activity && task.activity !== "idle")) return "running";
  return "idle";
}

/** Messages per bot the roster needs: enough to find the latest text line for its preview. */
const ROSTER_MESSAGES = 30;

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false;
    return true;
  }
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const ka = Object.keys(ra);
  const kb = Object.keys(rb);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(rb, k) || !sameValue(ra[k], rb[k])) return false;
  }
  return true;
}

/** Keeps the previous object for every item that did not change, and the previous list when none did, so React skips them. */
export function shareUnchanged<T>(previous: readonly T[], next: T[], keyOf: (item: T) => string): T[] {
  const before = new Map(previous.map((item) => [keyOf(item), item]));
  let same = previous.length === next.length;
  const out = next.map((item, index) => {
    const old = before.get(keyOf(item));
    if (old !== undefined && sameValue(old, item)) {
      if (previous[index] !== old) same = false;
      return old;
    }
    same = false;
    return item;
  });
  return same ? (previous as T[]) : out;
}

let refreshing: Promise<void> | null = null;
let refreshAgain: Promise<void> | null = null;

/** One roster read at a time; a call made while one runs gets a single follow-up read that starts after it. */
export function refresh(): Promise<void> {
  if (!refreshing) {
    refreshing = loadRoster().finally(() => { refreshing = null; });
    return refreshing;
  }
  refreshAgain ??= refreshing.then(() => { refreshAgain = null; return refresh(); });
  return refreshAgain;
}

const previewText = (text: string) => text.replace(/\s+/g, " ").slice(0, 140);

/** Which thread each agent's roster preview comes from, and the message it shows, so pushed messages keep it current. */
const previewFrom = new Map<string, { threadId: string; messageId: string | null }>();

function toProfile(bot: ServerBot, previous?: Profile): Profile {
  const latest = bot.messages ? [...bot.messages].reverse().find((m) => (m.kind ?? "text") === "text" && m.text?.trim()) : undefined;
  if (bot.threadId && (bot.messages || previewFrom.get(bot.id)?.threadId !== bot.threadId)) {
    previewFrom.set(bot.id, { threadId: bot.threadId, messageId: latest?.id ?? null });
  }
  return {
    id: bot.id,
    name: bot.name,
    engine: bot.modelSelection?.instanceId ?? "engine",
    model: bot.modelSelection?.model ?? "",
    approvalMode: bot.approvalMode ?? "ask",
    chief: Boolean(bot.chiefOfStaff),
    section: bot.section ?? "",
    title: bot.title ?? "",
    description: bot.description ?? "",
    look: { name: bot.name, color: bot.color ?? "green", avatarUrl: bot.avatarUrl ?? null, mascotBody: bot.mascotBody ?? null, mascotFaceColor: bot.mascotFaceColor ?? null, mascotBodyColor: bot.mascotBodyColor ?? null, mascotMaterial: bot.mascotMaterial ?? null },
    mainThread: bot.mainThreadId ?? bot.threadId ?? bot.tasks?.[0]?.threadId ?? previous?.mainThread ?? "",
    preview: bot.messages ? (latest?.text ? previewText(latest.text) : "") : previous?.preview ?? "",
  };
}

function toSessions(bot: ServerBot): Session[] {
  // Archived sessions are hidden, as in Claude Code's sidebar.
  return (bot.tasks ?? []).filter((task) => !task.archivedAt).map((task) => ({
    threadId: task.threadId,
    approvalMode: task.approvalMode ?? (task.autoApprove !== undefined ? approvalModeFor(task) : isApprovalMode(bot.approvalMode) ? bot.approvalMode : undefined),
    profileId: bot.id,
    title: task.title && task.title !== "New thread" ? task.title : "Untitled session",
    state: sessionState(task),
    unread: Boolean(task.unread),
    updatedAt: task.updatedAt ?? 0,
    cwd: task.cwd ?? null,
    model: selectionOf(task.modelSelection) ?? selectionOf(bot.modelSelection),
    contextTokens: typeof task.usage?.context?.tokens === "number" ? task.usage.context.tokens : null,
    contextWindow: typeof task.usage?.context?.window === "number" ? task.usage.context.window : null,
  }));
}

const bySessionOrder = (a: Session, b: Session) => urgency(a) - urgency(b) || b.updatedAt - a.updatedAt;

function setRoster(profiles: Profile[], sessions: Session[]): void {
  const previousByThread = new Map(state.sessions.map((s) => [s.threadId, s]));
  const merged = sessions.map((s) => {
    const prev = previousByThread.get(s.threadId);
    // Preserve a recorded failed state across periodic roster refreshes until a newer turn actually advances updatedAt.
    if (prev && prev.state === "failed" && s.state === "idle" && s.updatedAt <= prev.updatedAt) {
      return { ...s, state: "failed" as const };
    }
    return s;
  });
  merged.sort(bySessionOrder);
  const nextProfiles = shareUnchanged(state.profiles, profiles, (p) => p.id);
  const nextSessions = shareUnchanged(state.sessions, merged, (x) => x.threadId);
  scheduleRosterCacheSave(nextProfiles, nextSessions);
  set({
    profiles: nextProfiles,
    sessions: nextSessions,
    loaded: true,
    error: null,
    attention: merged.filter((s) => s.state === "needs-you").length,
  });
}

async function loadRoster(): Promise<void> {
  try {
    const { bots } = await api<{ bots: ServerBot[] }>(`/api/bots?messages=${ROSTER_MESSAGES}`);
    const visible = bots.filter((bot) => !bot.hidden);
    const before = new Map(state.profiles.map((p) => [p.id, p]));
    setRoster(visible.map((bot) => toProfile(bot, before.get(bot.id))), visible.flatMap(toSessions));
  } catch (error) {
    set({ loaded: true, error: error instanceof Error ? error.message : String(error) });
  }
}

/** A pushed agent: the whole agent, or with `partial` only the session that changed. */
function applyBotFrame(bot: ServerBot, partial: boolean): void {
  const known = state.profiles.find((p) => p.id === bot.id);
  if (bot.hidden) {
    if (known) removeBot(bot.id);
    return;
  }
  if (!known && partial) void refresh();
  const profile = toProfile(bot, known);
  const profiles = known ? state.profiles.map((p) => (p.id === bot.id ? profile : p)) : [...state.profiles, profile];
  const pushed = toSessions(bot);
  let sessions: Session[];
  if (partial) {
    const changed = new Set((bot.tasks ?? []).map((task) => task.threadId));
    sessions = [...state.sessions.filter((x) => !changed.has(x.threadId)), ...pushed];
  } else {
    sessions = [...state.sessions.filter((x) => x.profileId !== bot.id), ...pushed];
  }
  setRoster(profiles, sessions);
}

function removeBot(botId: string): void {
  previewFrom.delete(botId);
  setRoster(state.profiles.filter((p) => p.id !== botId), state.sessions.filter((x) => x.profileId !== botId));
}

function reorderBots(botIds: string[]): void {
  const at = new Map(botIds.map((id, index) => [id, index]));
  const profiles = [...state.profiles].sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity));
  if (profiles.every((p, i) => p === state.profiles[i])) return;
  set({ profiles });
}

/** A message pushed into an agent's preview thread becomes its roster preview. */
function notePreview(threadId: string, message: ServerMessage, patch: boolean): void {
  if (message.kind !== "text" || !message.text?.trim()) return;
  for (const [botId, from] of previewFrom) {
    if (from.threadId !== threadId || (patch && from.messageId !== message.id)) continue;
    from.messageId = message.id;
    const preview = previewText(message.text);
    if (state.profiles.find((p) => p.id === botId)?.preview !== preview) {
      set({ profiles: state.profiles.map((p) => (p.id === botId ? { ...p, preview } : p)) });
    }
  }
}

function selectionOf(raw?: { instanceId?: string; model?: string; effort?: string }): Selection | null {
  return raw?.instanceId && raw.model ? { instanceId: raw.instanceId, model: raw.model, ...(raw.effort ? { effort: raw.effort } : {}) } : null;
}

interface ServerInstance {
  instanceId: string;
  driverKind?: string;
  serverKind?: string;
  displayName?: string;
  enabled?: boolean;
  access?: "subscription" | "api" | "custom";
  snapshot?: { state?: string; authenticated?: boolean };
  capabilities?: { effortLevels?: string[] };
  models?: { options?: Array<{ id: string; label?: string; custom?: boolean; loaded?: boolean; contextWindow?: number; local?: { tools?: boolean }; effortLevels?: string[] }> };
}

const MODELS_CACHE_MS = 30_000;
let modelsCache: { at: number; items: CatalogModel[]; signIn: { instanceId: string; engine: string }[] } | null = null;
export function cachedModels(): readonly CatalogModel[] {
  return modelsCache && Date.now() - modelsCache.at < MODELS_CACHE_MS ? modelsCache.items : [];
}
export function cachedSignInProviders(): readonly { instanceId: string; engine: string }[] {
  return modelsCache?.signIn ?? [];
}
let modelsInflight: Promise<CatalogModel[]> | null = null;

export function invalidateModelsCache(): void {
  modelsCache = null;
}

/** Every model every engine offers, flattened for the switcher. Cached for 30 s with in-flight deduplication so
 * switching sessions or opening /model never fires duplicate /api/instances requests. */
export async function loadModels(opts?: { force?: boolean }): Promise<CatalogModel[]> {
  if (!opts?.force && modelsCache && Date.now() - modelsCache.at < MODELS_CACHE_MS) {
    return modelsCache.items;
  }
  if (!opts?.force && modelsInflight) return modelsInflight;
  const run = api<{ instances: ServerInstance[] }>("/api/instances").then(({ instances }) => {
    const items = instances
      .filter((instance) => instance.enabled !== false)
      .flatMap((instance) => (instance.models?.options ?? []).filter((option) => option.id.trim()).map((option) => ({
        instanceId: instance.instanceId,
        engine: instance.displayName ?? instance.instanceId,
        model: option.id,
        label: option.label || option.id,
        local: !/[:/-]cloud(?:$|:)/i.test(option.id) && (option.id.includes("::") || instance.serverKind === "ollama" || instance.serverKind === "lmstudio" || Boolean(option.local)),
        ...(option.contextWindow ? { contextWindow: option.contextWindow } : {}),
        ...(option.loaded !== undefined ? { loaded: option.loaded } : {}),
        ...(option.local?.tools !== undefined ? { tools: option.local.tools } : {}),
        ...(instance.access ? { access: instance.access } : {}),
        ...(instance.driverKind ? { driverKind: instance.driverKind } : {}),
        ...(instance.serverKind ? { serverKind: instance.serverKind } : {}),
        effortLevels: option.effortLevels ?? instance.capabilities?.effortLevels ?? [],
        signedIn: instance.snapshot?.authenticated !== false,
        available: instance.snapshot?.state === "available",
      })));
    const signIn = instances
      .filter(instance => instance.enabled !== false && instance.snapshot?.authenticated === false)
      .map(instance => ({ instanceId: instance.instanceId, engine: instance.displayName ?? instance.instanceId }));
    modelsCache = { at: Date.now(), items, signIn };
    return items;
  }).finally(() => {
    if (modelsInflight === run) modelsInflight = null;
  });
  modelsInflight = run;
  return run;
}

/** Switches one session's model optimistically. Inside the same engine the conversation carries over (ACP set_config_option). */
export async function switchModel(profileId: string, threadId: string, selection: Selection): Promise<void> {
  const prev = state.sessions.find((s) => s.threadId === threadId)?.model ?? null;
  if (state.sessions.some((s) => s.threadId === threadId)) {
    set({ sessions: state.sessions.map((s) => (s.threadId === threadId ? { ...s, model: selection } : s)) });
  }
  try {
    await api(`/api/bots/${encodeURIComponent(profileId)}/tasks/${encodeURIComponent(threadId)}`, {
      method: "PATCH",
      body: JSON.stringify({ modelSelection: selection }),
    });
    if (!state.connected) void refresh();
  } catch (err) {
    if (state.sessions.some((s) => s.threadId === threadId)) {
      set({ sessions: state.sessions.map((s) => (s.threadId === threadId ? { ...s, model: prev } : s)) });
    }
    throw err;
  }
}

const urgency = (s: Session) => ({ "needs-you": 0, failed: 1, running: 2, idle: 3 })[s.state];

function rowFromMessage(message: ServerMessage): Row | null {
  if (message.kind !== "text" || !message.text) return null;
  return { kind: message.role === "user" ? "user" : "agent", id: message.id, at: message.at, text: message.text };
}

/** Maximum warm transcripts kept in RAM; cold idle threads are evicted LRU and reload transparently on open. */
export const MAX_WARM_THREADS = 10;
const rowOrder: string[] = [];
let pinnedThreadId: string | null = null;

/** Immediately evict all non-protected warm threads from RAM (called on background/tray trim or manual trim). */
export function trimWarmThreads(): void {
  const keys = Object.keys(state.rows);
  if (!keys.length) return;
  const protectedIds = new Set<string>();
  if (pinnedThreadId) protectedIds.add(pinnedThreadId);
  for (const s of state.sessions) {
    if (s.state === "running" || s.state === "needs-you") protectedIds.add(s.threadId);
  }
  for (const [tid, text] of Object.entries(state.live)) {
    if (text) protectedIds.add(tid);
  }
  let changed = false;
  const next: Record<string, Row[]> = {};
  for (const tid of keys) {
    if (protectedIds.has(tid)) {
      next[tid] = state.rows[tid]!;
    } else {
      changed = true;
    }
  }
  if (!changed) return;
  for (let i = rowOrder.length - 1; i >= 0; i--) {
    if (!(rowOrder[i]! in next)) rowOrder.splice(i, 1);
  }
  reportWarmThreads(Object.keys(next).length);
  set({ rows: next });
}

onTrimMemory(trimWarmThreads);

/** Keeps the currently viewed session pinned in the warm transcript cache so LRU pruning never evicts it. */
export function setActiveThread(threadId: string | null): void {
  pinnedThreadId = threadId;
  if (threadId && state.rows[threadId]) touchThread(threadId);
}

const PRESENCE_OPEN_COOLDOWN_MS = 45_000;
const PRESENCE_TYPING_COOLDOWN_MS = 15_000;
const lastPresenceOpen = new Map<string, number>();
const lastPresenceTyping = new Map<string, number>();

/** Tells the server a person has this conversation open (or is typing in it) so the server keeps its warm CLI engine
 * alive for 10 minutes instead of 30 seconds and pre-spawns it while typing. Zero tokens, best-effort, debounced. */
export function reportThreadPresence(threadId: string, typing = false): void {
  if (!threadId || typeof fetch !== "function") return;
  const now = Date.now();
  if (typing) {
    if (now - (lastPresenceTyping.get(threadId) ?? 0) < PRESENCE_TYPING_COOLDOWN_MS) return;
    lastPresenceTyping.delete(threadId);
    lastPresenceTyping.set(threadId, now);
    if (lastPresenceTyping.size > 60) lastPresenceTyping.delete(lastPresenceTyping.keys().next().value!);
  } else {
    if (now - (lastPresenceOpen.get(threadId) ?? 0) < PRESENCE_OPEN_COOLDOWN_MS) return;
  }
  lastPresenceOpen.delete(threadId);
  lastPresenceOpen.set(threadId, now);
  if (lastPresenceOpen.size > 60) lastPresenceOpen.delete(lastPresenceOpen.keys().next().value!);
  void fetch("/api/presence/active", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source: "desktop", threadId, typing }),
  }).catch(() => undefined);
}

function touchThread(threadId: string): void {
  const idx = rowOrder.indexOf(threadId);
  if (idx !== -1) rowOrder.splice(idx, 1);
  rowOrder.push(threadId);
}

function pruneWarmRows(rowsMap: Record<string, Row[]>): Record<string, Row[]> {
  const keys = Object.keys(rowsMap);
  if (keys.length <= MAX_WARM_THREADS) return rowsMap;
  const protectedIds = new Set<string>();
  if (pinnedThreadId) protectedIds.add(pinnedThreadId);
  for (const s of state.sessions) {
    if (s.state === "running" || s.state === "needs-you") protectedIds.add(s.threadId);
  }
  for (const [tid, text] of Object.entries(state.live)) {
    if (text) protectedIds.add(tid);
  }
  let next: Record<string, Row[]> | null = null;
  let remaining = keys.length;
  for (let i = 0; i < rowOrder.length && remaining > MAX_WARM_THREADS; ) {
    const tid = rowOrder[i]!;
    if (!(tid in rowsMap)) {
      rowOrder.splice(i, 1);
      continue;
    }
    if (protectedIds.has(tid)) {
      i++;
      continue;
    }
    if (!next) next = { ...rowsMap };
    delete next[tid];
    rowOrder.splice(i, 1);
    remaining--;
  }
  const result = next ?? rowsMap;
  reportWarmThreads(Object.keys(result).length);
  return result;
}

const inflightThread = new Map<string, Promise<void>>();

export async function openSession(threadId: string): Promise<void> {
  if (state.rows[threadId]) {
    touchThread(threadId);
    return;
  }
  await refreshThread(threadId);
}

/** Re-reads one thread even when it is already warm, deduplicated in-flight so hover-prefetch + click fires one GET. */
export async function refreshThread(threadId: string): Promise<void> {
  const running = inflightThread.get(threadId);
  if (running) return running;
  const req = (async () => {
    const { messages } = await api<{ messages: ServerMessage[] }>(`/api/threads/${encodeURIComponent(threadId)}/messages`);
    const rows = messages.map(rowFromMessage).filter((row): row is Row => row !== null);
    touchThread(threadId);
    const existing = ((state.rows[threadId] as Row[] | undefined) ?? []).filter((r) => !(r.kind === "user" && r.id.startsWith("opt-") && rows.some((inc) => inc.kind === "user" && inc.text === r.text)));
    set({ rows: pruneWarmRows({ ...state.rows, [threadId]: mergeRows(existing, rows) }) });
  })().finally(() => {
    if (inflightThread.get(threadId) === req) inflightThread.delete(threadId);
  });
  inflightThread.set(threadId, req);
  return req;
}

export function mergeRows(current: Row[], incoming: Row[]): Row[] {
  if (incoming.length === 1) {
    const row = incoming[0]!;
    if (current.some((r) => r.id === row.id)) return current;
    let at = current.length;
    while (at > 0 && current[at - 1]!.at > row.at) at--;
    return [...current.slice(0, at), row, ...current.slice(at)];
  }
  const seen = new Set(current.map((row) => row.id));
  const added = incoming.filter((row) => !seen.has(row.id));
  return added.length ? [...current, ...added].sort((a, b) => a.at - b.at) : current;
}

function append(threadId: string, row: Row): void {
  touchThread(threadId);
  let current = state.rows[threadId] ?? [];
  if (row.kind === "user" && !row.id.startsWith("opt-")) {
    // Replace matching optimistic echo row when the authoritative server message arrives via SSE.
    const idx = current.findIndex((r) => r.kind === "user" && r.id.startsWith("opt-") && r.text === row.text);
    if (idx !== -1) current = [...current.slice(0, idx), ...current.slice(idx + 1)];
  }
  set({ rows: pruneWarmRows({ ...state.rows, [threadId]: mergeRows(current, [row]) }) });
}

function patchTool(threadId: string, id: string, patch: Partial<ToolCall>): void {
  touchThread(threadId);
  const rows = (state.rows[threadId] ?? []).map((row) => (row.kind === "tool" && row.id === id ? { ...row, tool: { ...row.tool, ...patch } } : row));
  set({ rows: { ...state.rows, [threadId]: rows } });
}

function markSession(threadId: string, next: SessionState): void {
  if (state.sessions.find((s) => s.threadId === threadId)?.state === next) return;
  set({ sessions: state.sessions.map((s) => (s.threadId === threadId ? { ...s, state: next } : s)) });
}

const PENDING_OPS_KEY = "kerr.pendingOps.v1";
export interface PendingClientOperation {
  operationId: string;
  profileId: string;
  threadId?: string;
  sendId: string;
  text?: string;
  status: "creating" | "sending" | "uncertain" | "confirmed";
  updatedAt: number;
}
function readPendingOps(): Record<string, PendingClientOperation> {
  try { return JSON.parse(localStorage.getItem(PENDING_OPS_KEY) ?? "{}") as Record<string, PendingClientOperation>; } catch { return {}; }
}
function writePendingOps(ops: Record<string, PendingClientOperation>): void {
  try { localStorage.setItem(PENDING_OPS_KEY, JSON.stringify(ops)); } catch { /* storage unavailable */ }
}
export function persistPendingOperation(op: PendingClientOperation): PendingClientOperation {
  const ops = readPendingOps();
  ops[op.operationId] = { ...op, updatedAt: Date.now() };
  writePendingOps(ops);
  return ops[op.operationId]!;
}
export function clearPendingOperation(operationId: string): void {
  const ops = readPendingOps();
  if (ops[operationId]) { delete ops[operationId]; writePendingOps(ops); }
}
export function listUnresolvedOperations(): PendingClientOperation[] {
  return Object.values(readPendingOps()).filter((op) => op.status !== "confirmed");
}
export function makeOperationSendId(prefix = "kop"): string {
  const raw = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID().replace(/-/g, "")
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 18)}`;
  return `${prefix}_${raw}`.slice(0, 64);
}

/** Reconciles an uncertain send by checking whether the destination thread already accepted `sendId`. */
export async function reconcileSendOperation(
  profileId: string,
  threadId: string,
  sendId: string,
): Promise<{ accepted: boolean; receiptId?: string; threadId?: string }> {
  const bot = await api<{ messages?: Array<{ id?: string; sendId?: string }>; queued?: Array<{ id?: string; sendId?: string }> }>(
    `/api/bots/${encodeURIComponent(profileId)}/tasks/${encodeURIComponent(threadId)}?messages=50&seen=0`,
    { method: "POST", body: "{}" },
  ).catch(() => null);
  if (!bot) return { accepted: false };
  const msg = (bot.messages ?? []).find((m) => m.sendId === sendId);
  if (msg?.id) return { accepted: true, receiptId: msg.id, threadId };
  const q = (bot.queued ?? []).find((item) => item.sendId === sendId);
  if (q?.id) return { accepted: true, receiptId: q.id, threadId };
  return { accepted: false };
}

/** A session runs in `cwd` (a repo folder) when given; the server validates the folder and needs the admin scope. */
export async function createSession(
  profileId: string,
  title: string,
  cwd?: string,
  opts?: { sendId?: string; operationId?: string },
): Promise<string> {
  const opId = opts?.operationId ?? makeOperationSendId("taskop");
  const existingOp = readPendingOps()[opId];
  if (existingOp?.threadId && existingOp.profileId === profileId) {
    return existingOp.threadId;
  }
  const creationSendId = opts?.sendId ?? existingOp?.sendId ?? makeOperationSendId("crt");
  persistPendingOperation({ operationId: opId, profileId, sendId: creationSendId, status: "creating", updatedAt: Date.now() });
  const body: Record<string, unknown> = { title, select: false, sendId: creationSendId };
  if (cwd) body.cwd = cwd;
  const { task } = await api<{ task: ServerTask }>(`/api/bots/${encodeURIComponent(profileId)}/tasks`, { method: "POST", body: JSON.stringify(body) });
  persistPendingOperation({ operationId: opId, profileId, threadId: task.threadId, sendId: creationSendId, status: "confirmed", updatedAt: Date.now() });
  clearPendingOperation(opId);
  // Insert the session optimistically so callers can immediately open/send without waiting for a full /api/bots round-trip.
  if (!state.sessions.some((s) => s.threadId === task.threadId)) {
    const profile = state.profiles.find((p) => p.id === profileId);
    const optimistic: Session = {
      threadId: task.threadId,
      profileId,
      approvalMode: task.approvalMode,
      title: (task.title && task.title !== "New thread" ? task.title : title) || "Untitled session",
      state: "idle",
      unread: false,
      updatedAt: task.updatedAt ?? Date.now(),
      cwd: task.cwd ?? cwd ?? null,
      model: profile?.model ? { instanceId: profile.engine, model: profile.model } : null,
      contextTokens: null,
      contextWindow: null,
    };
    setRoster(state.profiles, [optimistic, ...state.sessions]);
  }
  reportThreadPresence(task.threadId, false);
  if (!state.connected) void refresh();
  return task.threadId;
}

const ASK_AHEAD_KEY = "kerr.askAhead";
const askAhead = new Map<string, Promise<string | null>>();
const readAhead = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(ASK_AHEAD_KEY) ?? "{}") as Record<string, string>; } catch { return {}; } };
const writeAhead = (profileId: string, threadId: string | null) => {
  const all = readAhead();
  if (threadId) all[profileId] = threadId; else delete all[profileId];
  try { localStorage.setItem(ASK_AHEAD_KEY, JSON.stringify(all)); } catch { /* this session only */ }
};

/** A blank conversation with `profileId`, made while a person is still typing an ask to it so the server starts its
 * engine before the send. One per agent, reused until an ask takes it. */
export function warmAskAhead(profileId: string): void {
  const pending = askAhead.get(profileId);
  if (pending) { void pending.then((id) => { if (id) reportThreadPresence(id, true); }); return; }
  const stored = readAhead()[profileId];
  const reusable = stored && state.sessions.some((s) => s.threadId === stored && s.profileId === profileId && s.state === "idle"
    && (s.title === "New thread" || s.title === "Untitled session") && !state.rows[stored]?.length);
  const made = reusable ? Promise.resolve(stored) : createSession(profileId, "New thread").catch(() => null);
  askAhead.set(profileId, made);
  void made.then((id) => {
    if (!id) { askAhead.delete(profileId); return; }
    writeAhead(profileId, id);
    reportThreadPresence(id, true);
  });
}

/** The conversation made ahead for `profileId`, handed over once. */
export async function takeAskAhead(profileId: string): Promise<string | null> {
  const made = askAhead.get(profileId);
  askAhead.delete(profileId);
  writeAhead(profileId, null);
  return made ? await made : null;
}

/** The composer's `!command`, run once in the session folder. */
export async function runInFolder(cwd: string, command: string): Promise<{ code: number | null; output: string; timedOut: boolean }> {
  return api("/api/kerr/run", { method: "POST", body: JSON.stringify({ cwd, command }) }, 120_000);
}

let optMessageSeq = 0;

export async function send(profileId: string, threadId: string, text: string, opts?: { specMode?: boolean; sendId?: string }): Promise<void> {
  const optId = `opt-${++optMessageSeq}-${Date.now()}`;
  const prevState = state.sessions.find((s) => s.threadId === threadId)?.state;
  const trimmed = text.trim();
  if (trimmed) {
    append(threadId, { kind: "user", id: optId, at: Date.now(), text });
  }
  if (prevState && prevState !== "running") markSession(threadId, "running");
  try {
    const council = readCouncil(threadId);
    if (council) {
      const result = await api<{ messages: ServerMessage[] }>("/api/kerr/council", {
        method: "POST",
        body: JSON.stringify({ preset: council, prompt: text, threadId, profileId }),
      });
      for (const message of result.messages) {
        const row = rowFromMessage(message);
        if (row) append(threadId, row);
      }
      markSession(threadId, "idle");
      return;
    }
    await api(`/api/bots/${encodeURIComponent(profileId)}/messages`, {
      method: "POST",
      body: JSON.stringify({
        text,
        threadId,
        ...(opts?.specMode ? { specMode: true } : {}),
        ...(opts?.sendId ? { sendId: opts.sendId } : {}),
      }),
    });
  } catch (err) {
    // Roll back the optimistic user row and running badge if the server rejected the send.
    const rows = state.rows[threadId];
    if (rows?.some((r) => r.id === optId)) {
      set({ rows: { ...state.rows, [threadId]: rows.filter((r) => r.id !== optId) } });
    }
    if (prevState && prevState !== "running" && state.sessions.find((s) => s.threadId === threadId)?.state === "running") {
      markSession(threadId, prevState);
    }
    throw err;
  }
}

/** Sends a message with an idempotency `sendId` and returns the server's accepted receipt id. */
export async function sendWithReceipt(
  profileId: string,
  threadId: string,
  text: string,
  sendId: string,
): Promise<{ receiptId: string; threadId: string; queued?: boolean }> {
  const optId = `opt-${++optMessageSeq}-${Date.now()}`;
  const prevState = state.sessions.find((s) => s.threadId === threadId)?.state;
  if (text.trim()) append(threadId, { kind: "user", id: optId, at: Date.now(), text });
  if (prevState && prevState !== "running") markSession(threadId, "running");
  try {
    const receipt = await api<{ ok?: boolean; threadId?: string; message?: { id?: string }; queued?: boolean; queueId?: string }>(
      `/api/bots/${encodeURIComponent(profileId)}/messages`,
      {
        method: "POST",
        body: JSON.stringify({ text, threadId, sendId }),
      },
    );
    return {
      receiptId: receipt.message?.id ?? receipt.queueId ?? sendId,
      threadId: receipt.threadId ?? threadId,
      ...(receipt.queued ? { queued: true } : {}),
    };
  } catch (err) {
    const rows = state.rows[threadId];
    if (rows?.some((r) => r.id === optId)) {
      set({ rows: { ...state.rows, [threadId]: rows.filter((r) => r.id !== optId) } });
    }
    if (prevState && prevState !== "running" && state.sessions.find((s) => s.threadId === threadId)?.state === "running") {
      markSession(threadId, prevState);
    }
    throw err;
  }
}

/** Starts a bounded goal run on a one-to-one agent thread with server-enforced limits. */
export async function sendGoal(
  profileId: string,
  threadId: string,
  text: string,
  limits?: { maxTurns?: number; budgetUsd?: number },
): Promise<void> {
  const optId = `opt-${++optMessageSeq}-${Date.now()}`;
  const prevState = state.sessions.find((s) => s.threadId === threadId)?.state;
  if (text.trim()) append(threadId, { kind: "user", id: optId, at: Date.now(), text });
  if (prevState && prevState !== "running") markSession(threadId, "running");
  try {
    await api(`/api/bots/${encodeURIComponent(profileId)}/messages`, {
      method: "POST",
      body: JSON.stringify({
        text,
        threadId,
        mode: "goal",
        ...(limits?.maxTurns !== undefined ? { maxTurns: limits.maxTurns } : {}),
        ...(limits?.budgetUsd !== undefined && limits.budgetUsd > 0 ? { budgetUsd: limits.budgetUsd } : {}),
      }),
    });
  } catch (err) {
    const rows = state.rows[threadId];
    if (rows?.some((r) => r.id === optId)) {
      set({ rows: { ...state.rows, [threadId]: rows.filter((r) => r.id !== optId) } });
    }
    if (prevState && prevState !== "running" && state.sessions.find((s) => s.threadId === threadId)?.state === "running") {
      markSession(threadId, prevState);
    }
    throw err;
  }
}

interface RuntimeEvent {
  type: string;
  threadId: string;
  itemId?: string;
  itemType?: string;
  title?: string;
  summary?: string;
  input?: string;
  delta?: string;
  ok?: boolean;
  cost?: number;
  input_tokens?: number;
  output?: number;
  createdAt?: string;
  turnId?: string;
  requestId?: string;
  requestType?: string;
  tool?: string;
  choices?: string[];
  allowSession?: boolean;
  behavior?: string;
  source?: string;
  contextTokens?: number;
  contextWindow?: number;
}

const pendingText = new Map<string, string>();
let textFrame = false;
const nextFrame = (run: () => void) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(run) : setTimeout(run, 16));

/** Streamed text lands once per frame instead of once per token; continuation frames notify only that thread's bubble. */
function flushText(): void {
  textFrame = false;
  if (!pendingText.size) return;
  const live = { ...state.live };
  const touched: string[] = [];
  let anyStarted = false;
  for (const [threadId, text] of pendingText) {
    if (!live[threadId]) anyStarted = true;
    live[threadId] = (live[threadId] ?? "") + text;
    touched.push(threadId);
  }
  pendingText.clear();
  state = { ...state, live };
  for (const threadId of touched) notifyLive(threadId);
  if (anyStarted && !notifyQueued) {
    notifyQueued = true;
    queueMicrotask(notify);
  }
}

function queueText(threadId: string, delta: string): void {
  if (!delta) return;
  const isFirst = !state.live[threadId] && !pendingText.has(threadId);
  pendingText.set(threadId, (pendingText.get(threadId) ?? "") + delta);
  if (isFirst) { flushText(); return; }
  if (textFrame) return;
  textFrame = true;
  nextFrame(flushText);
}

function onRuntime(event: RuntimeEvent): void {
  const { threadId } = event;
  if (event.type === "content.delta") { queueText(threadId, event.delta ?? ""); return; }
  flushText();
  const at = event.createdAt ? Date.parse(event.createdAt) : Date.now();
  switch (event.type) {
    case "turn.started":
      markSession(threadId, "running");
      break;
    case "item.started":
      if (event.itemType === "tool" && event.itemId) {
        append(threadId, { kind: "tool", id: event.itemId, at, tool: { id: event.itemId, title: event.title ?? "Tool", summary: event.summary ?? "", input: event.input ?? "", done: false } });
        for (const listener of stepListeners) listener({ threadId, title: event.title ?? "Tool", summary: event.summary ?? "", input: event.input ?? "" });
      }
      break;
    case "item.completed":
      if (event.itemId && event.itemType !== "assistant_text") patchTool(threadId, event.itemId, { done: true, ok: event.ok !== false });
      break;
    case "request.opened":
      if (event.requestId) {
        append(threadId, { kind: "ask", id: `ask-${event.requestId}`, at, requestId: event.requestId, tool: event.tool ?? "Tool", summary: event.summary ?? "", question: event.requestType === "question", choices: event.choices ?? [], allowSession: Boolean(event.allowSession) });
        markSession(threadId, "needs-you");
        if (event.requestType !== "question") for (const listener of askListeners) listener({ threadId, requestId: event.requestId, tool: event.tool ?? "Tool", summary: event.summary ?? "" });
      }
      break;
    case "request.resolved":
      if (event.requestId) {
        const label = event.behavior === "deny" ? "Denied" : event.behavior === "answer" ? "Answered" : "Allowed";
        const by = event.source && event.source !== "user" ? ` (${event.source})` : "";
        set({ rows: { ...state.rows, [threadId]: (state.rows[threadId] ?? []).map((row) => (row.kind === "ask" && row.requestId === event.requestId ? { ...row, resolved: label + by } : row)) } });
        if (state.sessions.find((s) => s.threadId === threadId)?.state === "needs-you") markSession(threadId, "running");
      }
      break;
    case "thread.token-usage.updated": {
      const prior = state.usage[threadId] ?? { input: 0, output: 0, cost: 0 };
      set({
        ...(typeof event.contextTokens === "number"
          ? { sessions: state.sessions.map((s) => (s.threadId === threadId ? { ...s, contextTokens: event.contextTokens!, contextWindow: event.contextWindow ?? s.contextWindow } : s)) }
          : {}),
        usage: { ...state.usage, [threadId]: { ...prior, input: Number((event as { input?: number }).input ?? prior.input), output: event.output ?? prior.output } },
      });
      break;
    }
    case "turn.completed": {
      const prior = state.usage[threadId] ?? { input: 0, output: 0, cost: 0 };
      append(threadId, { kind: "turn", id: `turn-${event.turnId ?? at}`, at, ok: event.ok !== false, cost: event.cost });
      set({ live: { ...state.live, [threadId]: "" }, usage: { ...state.usage, [threadId]: { ...prior, cost: prior.cost + (event.cost ?? 0) } } });
      notifyLive(threadId);
      markSession(threadId, event.ok === false ? "failed" : "idle");
      for (const listener of turnListeners) listener(threadId, event.ok !== false);
      break;
    }
  }
}

const turnListeners = new Set<(threadId: string, ok: boolean) => void>();
export type StepEvent = { threadId: string; title: string; summary: string; input: string };
const stepListeners = new Set<(step: StepEvent) => void>();
/** Called the moment an agent starts a tool call, in any session: the Brain fires on it, agent cursors follow it. */
export function onToolStep(listener: (step: StepEvent) => void): () => void {
  stepListeners.add(listener);
  return () => { stepListeners.delete(listener); };
}
export type AskEvent = { threadId: string; requestId: string; tool: string; summary: string };
const askListeners = new Set<(ask: AskEvent) => void>();
/** Called when an agent asks permission for an action (not for questions); delegated approvals listen. */
export function onAsk(listener: (ask: AskEvent) => void): () => void {
  askListeners.add(listener);
  return () => { askListeners.delete(listener); };
}
/** The agent profile a thread belongs to, as last refreshed. */
export const profileOfThread = (threadId: string) => state.sessions.find((s) => s.threadId === threadId)?.profileId ?? null;
/** Called when any thread's turn ends; the crew driver listens. Returns the unsubscribe. */
export function onTurnDone(listener: (threadId: string, ok: boolean) => void): () => void {
  turnListeners.add(listener);
  return () => { turnListeners.delete(listener); };
}

/** The last thing the agent said in a thread, read from the server (not from what this window happened to receive). */
export async function lastAgentText(threadId: string): Promise<{ text: string; lastIsAgent: boolean }> {
  const { messages } = await api<{ messages: ServerMessage[] }>(`/api/threads/${encodeURIComponent(threadId)}/messages`);
  const texts = messages.filter((m) => m.kind === "text" && m.text);
  const last = texts[texts.length - 1];
  const agent = [...texts].reverse().find((m) => m.role !== "user");
  return { text: agent?.text ?? "", lastIsAgent: Boolean(last && last.role !== "user") };
}

const turnCounts = new WeakMap<Row[], number>();
/** Finished turns in a transcript, counted once per transcript version. */
export function turnCount(rows: Row[] | undefined): number {
  if (!rows) return 0;
  let n = turnCounts.get(rows);
  if (n === undefined) {
    n = 0;
    for (const row of rows) if (row.kind === "turn") n++;
    turnCounts.set(rows, n);
  }
  return n;
}

/** Whether a thread is running a turn now, as last refreshed. */
/** The roster as it stands now, outside React. */
export const rosterNow = (): Pick<State, "profiles" | "sessions" | "attention"> => ({ profiles: state.profiles, sessions: state.sessions, attention: state.attention });

/** Kerr's background work (ops-driver.ts) reads a session and its rows without a component. */
export const rowsOf = (threadId: string): Row[] | undefined => state.rows[threadId];
export const sessionOf = (threadId: string): Session | undefined => state.sessions.find((s) => s.threadId === threadId);
export const threadRunning = (threadId: string) => state.sessions.find((s) => s.threadId === threadId)?.state === "running";

/** Pushed frames keep the roster current; a full read now and then catches anything a frame cannot say. */
const RECONCILE_MS = 15_000;
let reconcileTimer: ReturnType<typeof setTimeout> | undefined;
function reconcileLater(): void {
  reconcileTimer ??= setTimeout(() => {
    reconcileTimer = undefined;
    if (typeof document !== "undefined" && document.hidden) return;
    void refresh();
  }, RECONCILE_MS);
}

type Frame = { kind?: string; threadId?: string; message?: ServerMessage; event?: RuntimeEvent; bot?: ServerBot; tasksPartial?: boolean; botId?: string; botIds?: string[]; loop?: unknown };

export function connect(): () => void {
  void refresh();
  let opened = false;
  let closed = false;
  let source: EventSource | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryAttempt = 0;
  const SSE_URL = "/api/events?frames=thread&screens=off";
  const BACKOFF_MS = [2_000, 4_000, 8_000, 15_000, 30_000];

  const clearRetry = () => {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
  };

  const scheduleReconnect = () => {
    if (closed || retryTimer !== undefined) return;
    const wait = BACKOFF_MS[Math.min(retryAttempt, BACKOFF_MS.length - 1)]!;
    retryAttempt++;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (closed || state.connected) return;
      // Only rebuild the EventSource if it stopped trying (CLOSED) or stayed disconnected across a backoff window.
      if (!source || source.readyState === 2) openStream();
      else void refresh();
    }, wait);
  };

  const handleMessage = (event: MessageEvent) => {
    let frame: Frame;
    try {
      frame = JSON.parse(event.data);
    } catch {
      return;
    }
    if (frame.kind === "message" && frame.threadId && frame.message) {
      const row = rowFromMessage(frame.message);
      if (row?.kind === "agent") {
        // Clear pending/live stream atomically with the saved assistant row so no double-bubble flash or scroll jump occurs.
        pendingText.delete(frame.threadId);
        append(frame.threadId, row);
        if (state.live[frame.threadId]) {
          set({ live: { ...state.live, [frame.threadId]: "" } });
          notifyLive(frame.threadId);
        }
      } else {
        flushText();
        if (row) append(frame.threadId, row);
      }
      notePreview(frame.threadId, frame.message, false);
    } else if (frame.kind === "message.patch" && frame.threadId && frame.message) {
      notePreview(frame.threadId, frame.message, true);
    } else if (frame.kind === "runtime" && frame.event) {
      onRuntime(frame.event);
    } else if (frame.kind === "bot" && frame.bot) {
      applyBotFrame(frame.bot, frame.tasksPartial === true);
      reconcileLater();
    } else if (frame.kind === "bot.deleted" && frame.botId) {
      removeBot(frame.botId);
    } else if (frame.kind === "bots.order" && frame.botIds) {
      reorderBots(frame.botIds);
    } else if (frame.kind === "notify") {      reconcileLater();
    } else if (frame.kind === "loop") {
      window.dispatchEvent(new CustomEvent("kerr-loop", { detail: frame.loop ?? null }));
    }
  };

  const openStream = () => {
    if (closed) return;
    clearRetry();
    if (source) {
      source.onopen = null;
      source.onerror = null;
      source.onmessage = null;
      source.close();
    }
    // frames=thread: a change to one session arrives as that session alone. screens=off: Kerr draws no live screens.
    const next = new EventSource(SSE_URL);
    if (!source) reportSseDelta(1);
    source = next;
    next.onopen = () => {
      retryAttempt = 0;
      clearRetry();
      set({ connected: true });
      if (opened) void refresh();
      opened = true;
    };
    next.onerror = () => {
      set({ connected: false });
      scheduleReconnect();
    };
    next.onmessage = handleMessage;
  };

  const recoverNow = () => {
    if (closed || state.connected) return;
    retryAttempt = 0;
    clearRetry();
    if (!source || source.readyState === 2) openStream();
    else void refresh();
  };

  openStream();
  if (typeof window !== "undefined") {
    window.addEventListener("online", recoverNow);
    window.addEventListener("focus", recoverNow);
  }
  return () => {
    closed = true;
    clearRetry();
    if (reconcileTimer !== undefined) { clearTimeout(reconcileTimer); reconcileTimer = undefined; }
    if (typeof window !== "undefined") {
      window.removeEventListener("online", recoverNow);
      window.removeEventListener("focus", recoverNow);
    }
    if (source) {
      source.onopen = null;
      source.onerror = null;
      source.onmessage = null;
      source.close();
      source = null;
      reportSseDelta(-1);
    }
  };
}

/** Esc: stops the turn running in this session. */
export async function interrupt(profileId: string, threadId: string): Promise<void> {
  await api(`/api/bots/${encodeURIComponent(profileId)}/interrupt`, { method: "POST", body: JSON.stringify({ threadId }) });
}

/** /compact: the engine summarizes the conversation so far to free context. */
export async function compact(profileId: string, threadId: string): Promise<void> {
  await api(`/api/bots/${encodeURIComponent(profileId)}/compact`, { method: "POST", body: JSON.stringify({ threadId }) }, 90_000);
}

export async function setSessionApproval(profileId: string, threadId: string, approvalMode: "ask" | "edits"): Promise<void> {
  const { task, bot } = await api<{ task: ServerTask; bot: ServerBot }>(`/api/bots/${encodeURIComponent(profileId)}/tasks/${encodeURIComponent(threadId)}`, { method: "PATCH", body: JSON.stringify({ approvalMode }) });
  const confirmed = bot?.tasks?.find(t => t.threadId === threadId)?.approvalMode ?? task?.approvalMode;
  if (bot?.id !== profileId || task?.threadId !== threadId || confirmed !== approvalMode) {
    if (!state.connected) void refresh();
    throw new Error("Kerr could not confirm this session’s permission. Check the current mode before trying again.");
  }
  set({ sessions: state.sessions.map(s => s.profileId === profileId && s.threadId === threadId ? { ...s, approvalMode: confirmed } : s) });
}

const MAX_FILE_CACHE = 32;
const fileCache = new Map<string, Promise<string[]>>();
/** Files for @ completion, cached per folder for this app session (failed reads are not sticky). */
export function projectFiles(path: string, fresh = false): Promise<string[]> {
  if (fresh || !fileCache.has(path)) {
    const req = api<{ files: string[] }>(`/api/kerr/projects/files?path=${encodeURIComponent(path)}`)
      .then((r) => r.files)
      .catch(() => {
        if (fileCache.get(path) === req) fileCache.delete(path);
        return [];
      });
    fileCache.delete(path);
    fileCache.set(path, req);
    while (fileCache.size > MAX_FILE_CACHE) {
      const oldest = fileCache.keys().next().value;
      if (oldest === undefined) break;
      fileCache.delete(oldest);
    }
  }
  return fileCache.get(path)!;
}

/** Answers an inline permission prompt or question optimistically, rolling back cleanly if the server refuses. */
export async function respond(profileId: string, threadId: string, requestId: string, behavior: "allow" | "deny" | "answer", options: { always?: boolean; message?: string } = {}): Promise<void> {
  const prevRows = state.rows[threadId];
  const prevSession = state.sessions.find((s) => s.threadId === threadId);
  const label = behavior === "deny" ? "Denied" : behavior === "answer" ? "Answered" : "Allowed";
  if (prevRows) {
    set({
      rows: {
        ...state.rows,
        [threadId]: prevRows.map((row) => (row.kind === "ask" && row.requestId === requestId ? { ...row, resolved: label } : row)),
      },
    });
  }
  if (prevSession?.state === "needs-you") markSession(threadId, "running");
  try {
    await api(`/api/bots/${encodeURIComponent(profileId)}/respond`, { method: "POST", body: JSON.stringify({ threadId, requestId, behavior, ...options }) });
  } catch (error) {
    if (prevRows) set({ rows: { ...state.rows, [threadId]: prevRows } });
    if (prevSession?.state === "needs-you") markSession(threadId, "needs-you");
    throw error;
  }
}

export type Todo = { content: string; status: "pending" | "in_progress" | "completed" };
const todoCache = new WeakMap<readonly Row[], Todo[] | null>();
/** The latest to-do list an engine wrote (Claude's TodoWrite, Codex's update_plan), memoized per transcript version. */
export function latestTodos(rows: readonly Row[]): Todo[] | null {
  if (todoCache.has(rows)) return todoCache.get(rows)!;
  let result: Todo[] | null = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row.kind !== "tool" || !/todo|plan/i.test(row.tool.title)) continue;
    try {
      const raw = JSON.parse(row.tool.input) as { todos?: unknown; plan?: unknown };
      const list = (Array.isArray(raw.todos) ? raw.todos : Array.isArray(raw.plan) ? raw.plan : []) as Array<{ content?: string; step?: string; status?: string }>;
      const todos = list.map((t) => ({ content: String(t.content ?? t.step ?? ""), status: (t.status === "completed" || t.status === "in_progress" ? t.status : "pending") as Todo["status"] })).filter((t) => t.content);
      if (todos.length) { result = todos; break; }
    } catch { /* a cut-off preview: try an older call */ }
  }
  todoCache.set(rows, result);
  return result;
}
