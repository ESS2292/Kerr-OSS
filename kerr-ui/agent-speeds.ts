import { useEffect, useState } from "react";
import type { AgentSpeed } from "./brain-smart";

type Speeds = Record<string, AgentSpeed>;
let cached: Speeds | null = null;
const listeners = new Set<(speeds: Speeds) => void>();
let timer: number | null = null;

async function load(): Promise<void> {
  try {
    const body = await fetch("/api/kerr/speed").then((r) => r.json()) as { speeds?: Speeds };
    cached = body.speeds ?? {};
    for (const listener of listeners) listener(cached);
  } catch { /* routing falls back to the Chief */ }
}

/** Each agent's recent reply times, refreshed every minute while anything shows them. */
export function useAgentSpeeds(): Speeds | null {
  const [speeds, setSpeeds] = useState<Speeds | null>(cached);
  useEffect(() => {
    listeners.add(setSpeeds);
    if (timer === null) {
      void load();
      timer = window.setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    }
    return () => {
      listeners.delete(setSpeeds);
      if (!listeners.size && timer !== null) { window.clearInterval(timer); timer = null; }
    };
  }, []);
  return speeds;
}

export const agentSpeedsNow = (): Speeds | null => cached;
