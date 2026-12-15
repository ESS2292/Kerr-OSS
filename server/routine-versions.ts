import type { RoutineCheck } from "../shared/routines.ts";
import { cloneSchedule, loadSchedule, type RoutineSchedule } from "./routine-schedules.ts";
import type { Routine } from "./routines.ts";

export type RoutineDefinition = {
  name: string;
  prompt: string;
  schedule: RoutineSchedule;
  checks?: RoutineCheck[];
  deliver?: Routine["deliver"];
};

type RoutineScope = Pick<Routine, "botId" | "groupId" | "sourceThreadId" | "resultsThreadId">;
export type RoutineDefinitionVersion = RoutineScope & {
  number: number;
  at: number;
  definition: RoutineDefinition;
};

const MAX_VERSIONS = 20;

export function routineDefinition(routine: Routine): RoutineDefinition {
  return {
    name: routine.name, prompt: routine.prompt, schedule: cloneSchedule(routine.schedule),
    ...(routine.checks?.length ? { checks: [...routine.checks] } : {}),
    ...(routine.deliver ? { deliver: routine.deliver } : {}),
  };
}

export function recordRoutineVersion(
  versions: readonly RoutineDefinitionVersion[], routine: Routine, at = routine.updatedAt,
): RoutineDefinitionVersion[] {
  const scope: RoutineScope = {
    botId: routine.botId, groupId: routine.groupId, sourceThreadId: routine.sourceThreadId, resultsThreadId: routine.resultsThreadId,
  };
  const definition = routineDefinition(routine);
  const latest = versions[0];
  if (latest && latest.botId === scope.botId && latest.groupId === scope.groupId
    && latest.sourceThreadId === scope.sourceThreadId && latest.resultsThreadId === scope.resultsThreadId
    && JSON.stringify(latest.definition) === JSON.stringify(definition)) return [...versions];
  return [{ ...scope, number: (latest?.number ?? 0) + 1, at, definition }, ...versions].slice(0, MAX_VERSIONS);
}

export function loadRoutineVersions(value: unknown, routines: readonly Routine[], now: number): Map<string, RoutineDefinitionVersion[]> {
  const history = new Map<string, RoutineDefinitionVersion[]>();
  if (value === null || typeof value !== "object" || Array.isArray(value)) return history;
  const entries = value as Record<string, unknown>;
  for (const routine of routines) {
    const saved = Object.hasOwn(entries, routine.id) ? entries[routine.id] : undefined;
    if (!Array.isArray(saved)) continue;
    const versions = saved.slice(0, MAX_VERSIONS).flatMap((item: unknown): RoutineDefinitionVersion[] => {
      if (!item || typeof item !== "object") return [];
      const version = item as Partial<RoutineDefinitionVersion>;
      const definition = version.definition;
      if (!Number.isSafeInteger(version.number) || version.number! < 1 || typeof version.at !== "number"
        || !Number.isFinite(version.at) || typeof version.botId !== "string"
        || [version.groupId, version.sourceThreadId, version.resultsThreadId].some((id) => typeof id !== "string" && id !== undefined)
        || !definition || typeof definition.name !== "string" || typeof definition.prompt !== "string") return [];
      const schedule = loadSchedule(definition.schedule, now);
      if (!schedule) return [];
      return [{ ...version, definition: { ...definition, schedule } } as RoutineDefinitionVersion];
    });
    if (versions.length) history.set(routine.id, versions);
  }
  return history;
}
