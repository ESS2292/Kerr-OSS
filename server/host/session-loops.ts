import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";
import { startDueTimer, type DueTimer } from "../due-timer.ts";

export type LoopState = "active" | "paused" | "done";

export type LoopCadence =
  | { kind: "fixed"; intervalMs: number }
  | { kind: "self"; floorMs: number; ceilingMs: number; currentMs: number };

export interface SessionLoop {
  id: string;
  botId: string;
  threadId: string;
  prompt: string;
  cadence: LoopCadence;
  nextAt: number;
  ticks: number;
  /** 0 means no cap, used with forever. */
  maxTicks: number;
  forever: boolean;
  until?: string;
  state: LoopState;
  createdAt: number;
  lastDigest?: string;
  lastError?: string;
}

export interface LoopCommand {
  prompt: string;
  intervalMs: number | null;
  times?: number;
  forever: boolean;
  later: boolean;
  until?: string;
}

const UNIT_MS: Record<string, number> = { s: 1_000, sec: 1_000, m: 60_000, min: 60_000, h: 3_600_000, d: 86_400_000 };

/** Parses `5m`, `90sec`, `1.5h`, `1h30m`, or `1d`. */
export function parseInterval(value: string): number | null {
  const text = value.trim().toLowerCase();
  if (/^\d+(?:\.\d+)?[a-z]+$/.test(text)) {
    const match = /^(\d+(?:\.\d+)?)([a-z]+)$/.exec(text)!;
    const unit = UNIT_MS[match[2]!];
    return unit ? Math.round(Number(match[1]) * unit) : null;
  }
  const parts = [...text.matchAll(/(\d+(?:\.\d+)?)(h|m|s)/g)];
  if (!parts.length || parts.map((part) => part[0]).join("") !== text) return null;
  return parts.reduce((total, part) => total + Number(part[1]) * UNIT_MS[part[2]!]!, 0);
}

export function parseLoopCommand(input: string): LoopCommand | null {
  const text = input.trim();
  if (!text) return null;
  let rest = text;
  let times: number | undefined;
  let forever = false;
  let later = false;
  let until: string | undefined;
  const untilMatch = /\s+--until\s+([\s\S]+)$/i.exec(rest);
  if (untilMatch) {
    until = untilMatch[1]!.trim();
    rest = rest.slice(0, untilMatch.index).trim();
  }
  const kept: string[] = [];
  const tokens = rest.split(/\s+/).filter(Boolean);
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const timesInline = /^--times=(\d+)$/i.exec(token);
    if (timesInline) { times = Number(timesInline[1]); continue; }
    if (token === "--times") {
      const next = tokens[index + 1];
      if (next && /^\d+$/.test(next)) { times = Number(next); index += 1; continue; }
      return null;
    }
    if (token === "--forever") { forever = true; continue; }
    if (token === "--later") { later = true; continue; }
    kept.push(token);
  }
  rest = kept.join(" ").trim();
  const first = rest.split(/\s+/)[0] ?? "";
  const interval = parseInterval(first);
  const prompt = interval !== null ? rest.slice(first.length).trim() : rest;
  if (!prompt) return null;
  if (times !== undefined && (!Number.isInteger(times) || times < 1)) return null;
  return {
    prompt,
    intervalMs: interval,
    ...(times !== undefined ? { times } : {}),
    forever,
    later,
    ...(until ? { until } : {}),
  };
}

export function loopDigest(text: string): string {
  return text
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, "<time>")
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, "<clock>")
    .trim();
}

/** The next delay. Fixed cadence ignores output; self-paced doubles while the digest is unchanged. */
export function nextLoopDelay(loop: SessionLoop, previousDigest: string, output: string, _now: number): number {
  if (loop.cadence.kind === "fixed") return loop.cadence.intervalMs;
  const digest = loopDigest(output);
  if (digest !== previousDigest) return loop.cadence.floorMs;
  return Math.min(loop.cadence.ceilingMs, Math.max(loop.cadence.floorMs, loop.cadence.currentMs * 2));
}

export interface SessionLoopStore {
  get(threadId: string): SessionLoop | null;
  list(): SessionLoop[];
  upsert(loop: SessionLoop): SessionLoop;
  remove(threadId: string): void;
  update(threadId: string, patch: Partial<SessionLoop>): SessionLoop | null;
}

export function createSessionLoopStore(dataDir: string): SessionLoopStore {
  const file = join(dataDir, "session-loops.json");
  let loops: Record<string, SessionLoop> = {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) loops = parsed as Record<string, SessionLoop>;
  } catch { /* first run */ }
  const save = () => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileAtomic(file, `${JSON.stringify(loops, null, 2)}\n`, { mode: 0o600 });
  };
  return {
    get: (threadId) => loops[threadId] ?? null,
    list: () => Object.values(loops),
    upsert(loop) {
      loops[loop.threadId] = loop;
      save();
      return loop;
    },
    remove(threadId) {
      delete loops[threadId];
      save();
    },
    update(threadId, patch) {
      const current = loops[threadId];
      if (!current) return null;
      const next = { ...current, ...patch };
      loops[threadId] = next;
      save();
      return next;
    },
  };
}

export interface SessionLoopDeps {
  store: SessionLoopStore;
  alive(botId: string, threadId: string): boolean;
  busy(botId: string, threadId: string): boolean;
  /** True while a goal owns automatic turns for this thread. */
  goalActive(threadId: string): boolean;
  /** Runs one wake; resolves with the assistant's final text. */
  start(loop: SessionLoop): Promise<string>;
  /** Optional judge for --until. True means the condition is met. Receives the loop so it can use its bot. */
  until?(loop: SessionLoop, condition: string, output: string): Promise<boolean>;
  onChange?(loop: SessionLoop | null): void;
  now?(): number;
  log?(text: string): void;
}

export interface SessionLoops {
  create(input: { botId: string; threadId: string; command: LoopCommand; at?: number }): SessionLoop;
  pause(threadId: string): SessionLoop | null;
  resume(threadId: string): SessionLoop | null;
  stop(threadId: string): boolean;
  get(threadId: string): SessionLoop | null;
  poke(): void;
  close(): void;
}

export function createSessionLoops(deps: SessionLoopDeps): SessionLoops {
  const now = deps.now ?? Date.now;
  let timer: DueTimer | null = null;
  let running = false;

  const emit = (loop: SessionLoop | null) => { try { deps.onChange?.(loop); } catch { /* ignore */ } };

  const nextAt = (): number | null => {
    const times = deps.store.list().filter((loop) => loop.state === "active").map((loop) => loop.nextAt);
    return times.length ? Math.min(...times) : null;
  };

  async function tick(): Promise<void> {
    if (running) return;
    running = true;
    try {
      const at = now();
      for (const loop of deps.store.list()) {
        if (loop.state !== "active" || loop.nextAt > at) continue;
        if (!deps.alive(loop.botId, loop.threadId)) {
          deps.store.remove(loop.threadId);
          emit(null);
          continue;
        }
        if (deps.goalActive(loop.threadId) || deps.busy(loop.botId, loop.threadId)) {
          deps.store.update(loop.threadId, { nextAt: at + 15_000 });
          continue;
        }
        const started = now();
        let output = "";
        try {
          output = await deps.start(loop);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          deps.store.update(loop.threadId, { nextAt: started + 60_000, lastError: message.slice(0, 300) });
          continue;
        }
        const current = deps.store.get(loop.threadId);
        if (!current || current.state !== "active") continue;
        const ticks = current.ticks + 1;
        const complete = /(?:^|\n)LOOP_COMPLETE\s*$/.test(output.trim());
        let conditionMet = false;
        if (current.until && deps.until) {
          try { conditionMet = await deps.until(current, current.until, output); } catch { conditionMet = false; }
        }
        const capped = current.maxTicks > 0 && ticks >= current.maxTicks;
        if (complete || conditionMet || capped) {
          const done: SessionLoop = { ...current, ticks, state: "done", lastDigest: loopDigest(output) };
          deps.store.upsert(done);
          emit(done);
          continue;
        }
        const delay = nextLoopDelay(current, current.lastDigest ?? "", output, started);
        const cadence: LoopCadence = current.cadence.kind === "self"
          ? { ...current.cadence, currentMs: delay }
          : current.cadence;
        const next: SessionLoop = {
          ...current,
          ticks,
          cadence,
          nextAt: started + delay,
          lastDigest: loopDigest(output),
          lastError: undefined,
        };
        deps.store.upsert(next);
        emit(next);
      }
    } finally {
      running = false;
    }
  }

  const ensureTimer = () => {
    if (timer) return;
    timer = startDueTimer({ next: () => nextAt(), run: tick, now, onError: (error) => deps.log?.(`session loop: ${String(error)}`) });
  };

  return {
    create(input) {
      const at = input.at ?? now();
      const cadence: LoopCadence = input.command.intervalMs !== null
        ? { kind: "fixed", intervalMs: input.command.intervalMs }
        : { kind: "self", floorMs: 60_000, ceilingMs: 900_000, currentMs: 60_000 };
      const existing = deps.store.get(input.threadId);
      const loop: SessionLoop = {
        id: existing?.id ?? `loop-${at.toString(36)}-${randomUUID().slice(0, 8)}`,
        botId: input.botId,
        threadId: input.threadId,
        prompt: input.command.prompt,
        cadence,
        nextAt: input.command.later && input.command.intervalMs !== null ? at + input.command.intervalMs : at,
        ticks: 0,
        maxTicks: input.command.forever ? 0 : input.command.times ?? 100,
        forever: input.command.forever,
        ...(input.command.until ? { until: input.command.until } : {}),
        state: "active",
        createdAt: at,
      };
      deps.store.upsert(loop);
      ensureTimer();
      timer?.poke();
      emit(loop);
      return loop;
    },
    pause(threadId) {
      const loop = deps.store.update(threadId, { state: "paused" });
      if (loop) emit(loop);
      return loop;
    },
    resume(threadId) {
      const loop = deps.store.update(threadId, { state: "active", nextAt: now() });
      if (loop) { ensureTimer(); timer?.poke(); emit(loop); }
      return loop;
    },
    stop(threadId) {
      const existed = Boolean(deps.store.get(threadId));
      deps.store.remove(threadId);
      if (existed) emit(null);
      return existed;
    },
    get: (threadId) => deps.store.get(threadId),
    poke: () => timer?.poke(),
    close: () => { timer?.stop(); timer = null; },
  };
}