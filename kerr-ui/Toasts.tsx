// Toasts, bottom centre: a line of news with at most one button, gone after a few seconds. undoable() is how Kerr
// avoids "Are you sure?": the action shows as done at once and only commits when the toast closes without Undo.
// Hovering pauses the countdown, and active Undo toasts are never evicted by normal toasts.
import { useEffect, useState } from "react";

export type Toast = { id: number; text: string; action?: { label: string; run: () => void }; ms: number; tone?: "error"; sticky?: boolean };
type Entry = Toast & { remaining: number; startedAt: number; timer: ReturnType<typeof setTimeout> | null; onExpire?: () => void };

let entries: Entry[] = [];
let next = 1;
const listeners = new Set<(list: Toast[]) => void>();
const emit = () => {
  const snapshot: Toast[] = entries.map(({ id, text, action, ms, tone, sticky }) => ({ id, text, action, ms, tone, sticky }));
  for (const l of listeners) l(snapshot);
};

function schedule(entry: Entry): void {
  if (entry.timer) clearTimeout(entry.timer);
  entry.startedAt = Date.now();
  entry.timer = setTimeout(() => {
    const fn = entry.onExpire;
    entry.onExpire = undefined;
    dismiss(entry.id);
    fn?.();
  }, Math.max(0, entry.remaining));
}

function pauseToast(id: number): void {
  const entry = entries.find((e) => e.id === id);
  if (!entry || !entry.timer) return;
  clearTimeout(entry.timer);
  entry.timer = null;
  entry.remaining = Math.max(250, entry.remaining - (Date.now() - entry.startedAt));
}

function resumeToast(id: number): void {
  const entry = entries.find((e) => e.id === id);
  if (!entry || entry.timer) return;
  schedule(entry);
}

function addEntry(entry: Entry): void {
  // Keep at most 3 visible toasts, but never evict an active sticky (undoable) toast.
  while (entries.length >= 3) {
    const dropIdx = entries.findIndex((e) => !e.sticky);
    if (dropIdx === -1) break;
    const [dropped] = entries.splice(dropIdx, 1);
    if (dropped?.timer) clearTimeout(dropped.timer);
  }
  entries = [...entries, entry];
  schedule(entry);
  emit();
}

export function toast(text: string, options: { action?: Toast["action"]; ms?: number; tone?: "error" } = {}): number {
  const id = next++;
  const ms = options.ms ?? 5000;
  addEntry({ id, text, action: options.action, ms, tone: options.tone, remaining: ms, startedAt: Date.now(), timer: null });
  return id;
}

export function dismiss(id: number): void {
  const entry = entries.find((e) => e.id === id);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  const onExpire = entry.onExpire;
  entry.onExpire = undefined;
  entries = entries.filter((e) => e.id !== id);
  emit();
  // Dismissing an undoable toast manually commits it right away (the user chose not to Undo).
  onExpire?.();
}

/** Shows `text` with Undo for `ms`. `commit` runs when the toast closes without Undo; `undo` runs instead if Undo is pressed. */
export function undoable(text: string, { commit, undo, ms = 6000 }: { commit?: () => void | Promise<void>; undo: () => void | Promise<void>; ms?: number }): void {
  let settled = false;
  const id = next++;
  const runCommit = () => {
    if (settled) return;
    settled = true;
    if (commit) void Promise.resolve(commit()).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "error" }));
  };
  const runUndo = () => {
    if (settled) return;
    settled = true;
    const entry = entries.find((e) => e.id === id);
    if (entry) entry.onExpire = undefined;
    dismiss(id);
    void Promise.resolve(undo()).catch((e: unknown) => toast(`Could not undo: ${e instanceof Error ? e.message : String(e)}`, { tone: "error" }));
  };
  addEntry({
    id,
    text,
    ms,
    sticky: true,
    action: { label: "Undo", run: runUndo },
    remaining: ms,
    startedAt: Date.now(),
    timer: null,
    onExpire: runCommit,
  });
}

export function Toasts() {
  const [list, setList] = useState<Toast[]>(() => entries.map(({ id, text, action, ms, tone, sticky }) => ({ id, text, action, ms, tone, sticky })));
  useEffect(() => { listeners.add(setList); return () => { listeners.delete(setList); }; }, []);
  if (!list.length) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast${t.tone === "error" ? " error" : ""}${t.sticky ? " undoable" : ""}`} onMouseEnter={() => pauseToast(t.id)} onMouseLeave={() => resumeToast(t.id)}>
          <span>{t.text}</span>
          {t.action && <button className={t.sticky ? "primary small toast-undo-btn" : "link"} onClick={() => { t.action!.run(); dismiss(t.id); }}>{t.action.label}</button>}
          <button className="toast-x" aria-label="Dismiss" onClick={() => dismiss(t.id)}>×</button>
          {(t.sticky || t.action) && <i className="toast-drain" style={{ animationDuration: `${t.ms}ms` }} aria-hidden />}
        </div>
      ))}
    </div>
  );
}
