// Agent cursors: the file each working agent is editing right now and where in it, read from the tool call it just
// started. The file view draws a named, coloured marker at those lines, like a teammate's cursor.
import { useSyncExternalStore } from "react";
import { onToolStep, rosterNow, type Session } from "./client";
import { toolFilePath } from "./file-paths";

export type Cursor = { threadId: string; profileId: string; path: string; input: string; title: string; at: number };
let cursors: Record<string, Cursor> = {};
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };
let started = false;

const EDITING = /edit|write|patch|replace|create|multiedit/i;

function start(): void {
  if (started) return;
  started = true;
  onToolStep((step) => {
    const session = rosterNow().sessions.find((s) => s.threadId === step.threadId);
    if (!session?.cwd) return;
    const path = EDITING.test(step.title) ? toolFilePath(step.input, session.cwd) : null;
    if (!path) { if (cursors[step.threadId]) { const { [step.threadId]: _x, ...rest } = cursors; cursors = rest; emit(); } return; }
    cursors = { ...cursors, [step.threadId]: { threadId: step.threadId, profileId: session.profileId, path, input: step.input, title: step.title, at: Date.now() } };
    emit();
  });
}

/** Cursors in this file from sessions working in this folder that are still running. */
export function cursorsIn(all: Record<string, Cursor>, sessions: readonly Session[], cwd: string, path: string): Cursor[] {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  const key = (p: string | null) => (p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return Object.values(all).filter((c) => {
    const s = sessions.find((x) => x.threadId === c.threadId);
    return s && s.state === "running" && key(s.cwd) === key(cwd) && norm(c.path) === norm(path);
  });
}

export function useCursors(): Record<string, Cursor> {
  return useSyncExternalStore((l) => { start(); listeners.add(l); return () => listeners.delete(l); }, () => cursors);
}
