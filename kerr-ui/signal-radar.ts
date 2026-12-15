import type { Signal } from "./signals-client";

export type { Signal } from "./signals-client";
export type Freshness = "fresh" | "recent" | "older" | "unknown";

export interface RadarPoint extends Signal {
  x: number;
  y: number;
  radius: number;
  angle: number;
  ageHours: number;
  freshness: Freshness;
  r: number;
}

const INNER_RADIUS = 12;
const OUTER_RADIUS = 44;
const GOLDEN_ANGLE = 137.50776405003785;

export function freshness(hours: number): Freshness {
  if (!Number.isFinite(hours) || hours < 0) return "unknown";
  if (hours <= 6) return "fresh";
  if (hours <= 24) return "recent";
  return "older";
}

function publishedAge(value: string, now: number): number {
  const age = (now - Date.parse(value)) / 3_600_000;
  return Number.isFinite(age) && age >= 0 ? age : Infinity;
}

export function layoutSignals(signals: readonly Signal[], now: number | Date): RadarPoint[] {
  const nowMs = now instanceof Date ? now.getTime() : now;
  const ordered = [...signals].sort((a, b) =>
    publishedAge(a.publishedAt, nowMs) - publishedAge(b.publishedAt, nowMs)
      || a.id.localeCompare(b.id)
      || a.url.localeCompare(b.url));
  const last = Math.max(1, ordered.length - 1);
  return ordered.map((signal, index) => {
    const ageHours = publishedAge(signal.publishedAt, nowMs);
    const radius = ordered.length === 1
      ? INNER_RADIUS
      : INNER_RADIUS + ((OUTER_RADIUS - INNER_RADIUS) * index) / last;
    const angle = (index * GOLDEN_ANGLE) % 360;
    const radians = (angle * Math.PI) / 180;
    const level = freshness(ageHours);
    return {
      ...signal,
      x: 50 + Math.cos(radians) * radius,
      y: 50 + Math.sin(radians) * radius,
      radius,
      angle,
      ageHours,
      freshness: level,
      r: level === "fresh" ? 3 : level === "recent" ? 2.5 : 2,
    };
  });
}
