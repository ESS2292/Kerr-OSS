export const CATCH_UP_MS = 12 * 60 * 60_000;

export function isRoutineCatchUpEligible(latest: number, now: number): boolean {
  return now - latest <= CATCH_UP_MS;
}
