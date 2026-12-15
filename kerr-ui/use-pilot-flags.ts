import { useEffect, useState } from "react";

export const PILOT_FLAGS_EVENT = "kerr:pilot-flags-changed";

export type PilotFlagsMap = Record<string, boolean>;

export function notifyPilotFlagsChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PILOT_FLAGS_EVENT));
}

export function usePilotFlags(): { flags: PilotFlagsMap; loaded: boolean } {
  const [flags, setFlags] = useState<PilotFlagsMap>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => {
      void fetch("/api/kerr/pilot/flags")
        .then((res) => (res.ok ? res.json() : null))
        .then((body: { flags?: PilotFlagsMap } | null) => {
          if (!alive) return;
          if (body?.flags && typeof body.flags === "object") setFlags(body.flags);
          setLoaded(true);
        })
        .catch(() => {
          if (alive) setLoaded(true);
        });
    };
    load();
    window.addEventListener(PILOT_FLAGS_EVENT, load);
    return () => {
      alive = false;
      window.removeEventListener(PILOT_FLAGS_EVENT, load);
    };
  }, []);

  return { flags, loaded };
}
