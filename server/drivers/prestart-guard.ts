/** Tracks an in-flight engine pre-start so a turn whose launch contract changed cancels it instead of waiting twice. */
export interface SpareLaunch<K = string> {
  key: K | undefined;
  readonly keyReady: Promise<K | undefined>;
  cancelled: boolean;
  setKey(key: K): void;
  onCancel(fn: () => void): void;
  cancel(): void;
  finish(): void;
}

export function createSpareLaunch<K = string>(): SpareLaunch<K> {
  let resolveKey!: (key: K | undefined) => void;
  let keyResolved = false;
  const keyReady = new Promise<K | undefined>((resolve) => { resolveKey = resolve; });
  const cancelHandlers = new Set<() => void>();
  const entry: SpareLaunch<K> = {
    key: undefined,
    keyReady,
    cancelled: false,
    setKey(key: K) {
      entry.key = key;
      if (!keyResolved) { keyResolved = true; resolveKey(key); }
    },
    onCancel(fn: () => void) {
      if (entry.cancelled) fn();
      else cancelHandlers.add(fn);
    },
    cancel() {
      if (entry.cancelled) return;
      entry.cancelled = true;
      if (!keyResolved) { keyResolved = true; resolveKey(undefined); }
      for (const fn of Array.from(cancelHandlers)) fn();
      cancelHandlers.clear();
    },
    finish() {
      if (!keyResolved) { keyResolved = true; resolveKey(undefined); }
      cancelHandlers.clear();
    },
  };
  return entry;
}

/** Waits for an in-flight pre-start only if its launch key matches; otherwise cancels it immediately and returns. */
export async function awaitMatchingSpare<K>(
  launching: { guard: SpareLaunch<K>; promise: Promise<unknown> } | undefined,
  matches: (key: K) => boolean,
  onMismatch?: () => void,
  opts?: { skipWait?: boolean },
): Promise<void> {
  if (!launching) return;
  if (opts?.skipWait) {
    launching.guard.cancel();
    onMismatch?.();
    return;
  }
  const key = launching.guard.key ?? await launching.guard.keyReady;
  if (key !== undefined && matches(key)) {
    await launching.promise.catch(() => false);
  } else {
    launching.guard.cancel();
    onMismatch?.();
  }
}
