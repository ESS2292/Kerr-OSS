// Thin client for Kerr's native RoutineManager HTTP API (/api/routines, /api/routine-runs).
import type { RoutineCheck, RoutineDelivery, RoutineIntervalWindow } from "../shared/routines";

export type RoutineSchedule =
  | { type: "once"; at: number }
  | { type: "daily"; time: string; weekdays: number[] }
  | { type: "cron"; expression: string; timezone?: string; timeZone?: string }
  | { type: "interval"; everyMinutes: number; anchorAt: number; weekdays?: number[]; window?: RoutineIntervalWindow; endsAt?: number }
  | { type: "limit_reset"; provider?: string };

export interface RoutineItem {
  id: string;
  name: string;
  prompt: string;
  botId: string;
  enabled: boolean;
  schedule: RoutineSchedule;
  nextRunAt: number | null;
  failureStreak?: number;
  weekRuns?: { ok: number; total: number };
  warning?: string;
  resultsThreadId?: string;
  lastReportedThreadId?: string;
  updatedAt?: number;
  checks?: RoutineCheck[];
  deliver?: RoutineDelivery;
}

export type RoutineDefinition = Pick<RoutineItem, "name" | "prompt" | "schedule" | "checks" | "deliver">;
export type RoutineVersion = { number: number; at: number; definition: RoutineDefinition };
export type RoutineVersions = { versions: RoutineVersion[]; expectedRevision: number };

export interface RoutineRunItem {
  id: string;
  routineId: string;
  botId: string;
  status: string;
  startedAt?: number;
  finishedAt?: number;
  createdAt?: number;
  threadId?: string;
  error?: string;
}

export interface RoutinesPayload {
  routines: RoutineItem[];
  runs: RoutineRunItem[];
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body?.error === "string" ? body.error : `HTTP ${res.status}`);
  return body as T;
}

export function loadRoutines(windowMs = 7 * 24 * 60 * 60_000): Promise<RoutinesPayload> {
  const since = Date.now() - windowMs;
  return req<RoutinesPayload>(`/api/routines?since=${since}`).then((r) => ({
    routines: Array.isArray(r.routines) ? r.routines : [],
    runs: Array.isArray(r.runs) ? r.runs : [],
  }));
}

export function createRoutine(input: {
  name: string;
  prompt: string;
  botId: string;
  schedule: RoutineSchedule;
  enabled?: boolean;
  packId?: string;
}): Promise<{ routine: RoutineItem }> {
  return req<{ routine: RoutineItem }>("/api/routines", {
    method: "POST",
    body: JSON.stringify({
      name: input.name,
      prompt: input.prompt,
      botId: input.botId,
      target: "bot",
      runOn: "maus",
      enabled: input.enabled !== false,
      schedule: input.schedule,
      ...(input.packId ? { packId: input.packId } : {}),
      durationMinutes: 15,
    }),
  });
}

export function toggleRoutine(id: string, enabled: boolean): Promise<{ routine: RoutineItem }> {
  return req<{ routine: RoutineItem }>(`/api/routines/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ enabled }),
  });
}

export function loadRoutineVersions(id: string, signal?: AbortSignal): Promise<RoutineVersions> {
  return req<RoutineVersions>(`/api/routines/${encodeURIComponent(id)}/versions`, { signal });
}

export function updateRoutineDefinition(
  id: string,
  expectedRevision: number,
  current: RoutineDefinition,
  draft: RoutineDefinition,
): Promise<{ routine: RoutineItem }> {
  const patch: Record<string, unknown> = { expectedRevision };
  if (current.name !== draft.name) patch.name = draft.name;
  if (current.prompt !== draft.prompt) patch.prompt = draft.prompt;
  if (JSON.stringify(current.schedule) !== JSON.stringify(draft.schedule)) {
    const schedule = draft.schedule;
    patch.schedule = schedule.type === "interval"
      ? { ...schedule, weekdays: schedule.weekdays ?? null, window: schedule.window ?? null, endsAt: schedule.endsAt ?? null }
      : schedule;
  }
  if (JSON.stringify(current.checks ?? []) !== JSON.stringify(draft.checks ?? [])) patch.checks = draft.checks ?? null;
  if (current.deliver !== draft.deliver) patch.deliver = draft.deliver ?? null;
  if (Object.keys(patch).length === 1) return Promise.reject(new Error("The draft hasn’t changed."));
  return req<{ routine: RoutineItem }>(`/api/routines/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function runRoutineNow(id: string): Promise<{ run: RoutineRunItem }> {
  return req<{ run: RoutineRunItem }>(`/api/routines/${encodeURIComponent(id)}/run`, {
    method: "POST",
    body: "{}",
  });
}

export function cancelRoutineRun(runId: string): Promise<{ run: RoutineRunItem }> {
  return req<{ run: RoutineRunItem }>(`/api/routine-runs/${encodeURIComponent(runId)}/cancel`, {
    method: "POST",
    body: "{}",
  });
}

export function deleteRoutine(id: string): Promise<{ ok: boolean }> {
  return req<{ ok: boolean }>(`/api/routines/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function describeSchedule(s: RoutineSchedule): string {
  switch (s.type) {
    case "daily": {
      const days = s.weekdays ?? [];
      const dayLabel = days.length === 7 ? "Daily"
        : days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d)) ? "Weekdays"
          : `${days.length}d/wk`;
      return `${dayLabel} · ${s.time}`;
    }
    case "interval":
      return s.everyMinutes >= 60 && s.everyMinutes % 60 === 0
        ? `Every ${s.everyMinutes / 60}h`
        : `Every ${s.everyMinutes}m`;
    case "cron":
      return `Cron ${s.expression}`;
    case "once":
      return `Once · ${new Date(s.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`;
    case "limit_reset":
      return "On quota reset";
    default:
      return "Scheduled";
  }
}

export function formatNextRun(nextRunAt: number | null, now = Date.now()): string {
  if (!nextRunAt) return "Paused";
  const diff = nextRunAt - now;
  if (diff <= 0) return "Due now";
  const mins = Math.round(diff / 60_000);
  if (mins < 60) return `in ${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `in ${hrs}h ${mins % 60}m`;
  const days = Math.floor(hrs / 24);
  return `in ${days}d`;
}
