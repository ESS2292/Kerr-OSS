// Before and after shots of a session's app preview: Kerr takes "before" when a turn starts with the preview open and
// "after" a moment after it ends, so the review card can show the change as a slider. Shots are pictures of part of
// Kerr's own window (electron/kerr-windows.mjs), kept in memory for this run only.
import { useSyncExternalStore } from "react";

export type Shots = { before?: string; after?: string; url?: string };
let shots: Record<string, Shots> = {};
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

export const canShoot = () => typeof window !== "undefined" && Boolean(window.ogb?.kerrWin?.capture);

/** Pictures what the preview frame shows now. */
export async function shootPreview(threadId: string, which: "before" | "after"): Promise<boolean> {
  const frame = document.querySelector<HTMLIFrameElement>(".preview-frame");
  const capture = window.ogb?.kerrWin?.capture;
  if (!frame || !capture) return false;
  const r = frame.getBoundingClientRect();
  if (r.width < 40 || r.height < 40) return false;
  const image = await capture({ x: r.left, y: r.top, width: r.width, height: r.height }).catch(() => null);
  if (!image) return false;
  const prior = which === "before" ? {} : shots[threadId] ?? {};
  shots = { ...shots, [threadId]: { ...prior, [which]: image, url: frame.src } };
  emit();
  return true;
}

export function clearShots(threadId: string): void {
  const { [threadId]: _gone, ...rest } = shots;
  shots = rest;
  emit();
}

export function useShots(threadId: string): Shots | undefined {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => shots[threadId]);
}
