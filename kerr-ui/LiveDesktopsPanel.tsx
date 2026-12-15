import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { Profile, Session } from "./client";
import { desktopTiles, pickDesktop } from "./live-desktops";

export interface LiveDesktopControlSnapshot {
  held: boolean;
  ownerPaused?: boolean;
  pauseReason?: string | null;
  pausedTarget?: string | null;
  discardedQueued?: number;
  grantId?: string | null;
}

export interface LiveDesktopControlService {
  getStatus(profileId: string): Promise<LiveDesktopControlSnapshot>;
  pause(profileId: string, opts?: { target?: string; reason?: string }): Promise<LiveDesktopControlSnapshot>;
  resume(profileId: string, opts?: { target?: string }): Promise<LiveDesktopControlSnapshot & { resumed?: boolean; error?: string }>;
}

export function createHttpDesktopControlService(): LiveDesktopControlService {
  const call = async (profileId: string, method: "GET" | "POST", body?: Record<string, unknown>) => {
    const res = await fetch(`/api/bots/${encodeURIComponent(profileId)}/computer/control`, {
      method,
      headers: method === "POST" ? { "content-type": "application/json" } : undefined,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = (await res.json().catch(() => ({}))) as LiveDesktopControlSnapshot & { error?: string; resumed?: boolean };
    if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : `Host control request failed (HTTP ${res.status})`);
    return data;
  };
  return {
    getStatus: (profileId) => call(profileId, "GET"),
    pause: (profileId, opts) => call(profileId, "POST", { action: "pause", ...(opts?.reason ? { reason: opts.reason } : {}) }),
    resume: (profileId) => call(profileId, "POST", { action: "resume" }),
  };
}

export interface LiveDesktopsPanelProps {
  profiles: readonly Profile[];
  sessions: readonly Session[];
  renderDesktop: (profileId: string) => ReactNode;
  /** Real host computer-control service (ComputerPanel backend). Defaults to /api/bots/:id/computer/control. */
  controlService?: LiveDesktopControlService;
  /** Optional host snapshots from the live store for immediate reconnect synchronization. */
  hostControlByBot?: Readonly<Record<string, { held?: boolean; ownerPaused?: boolean; pauseReason?: string | null }>>;
}

type PausePhase = "active" | "pausing" | "paused" | "pause-unconfirmed" | "resuming";

const STATE_LABEL: Record<string, string> = {
  running: "Running",
  "needs-you": "Needs you",
  idle: "Idle",
  failed: "Failed",
};

const tileStyle = (selected: boolean): CSSProperties => ({
  width: "100%",
  display: "grid",
  gap: 4,
  padding: "10px 12px",
  textAlign: "left",
  font: "inherit",
  fontSize: 12,
  color: "inherit",
  cursor: "pointer",
  borderRadius: 10,
  border: `1px solid ${selected ? "var(--accent, #6e8fb9)" : "var(--hair-strong, #36475a)"}`,
  background: selected ? "var(--l2, #16202c)" : "var(--l1, #0b1118)",
});

const defaultService = createHttpDesktopControlService();

/**
 * A grid of agent desktops with one live renderer open at a time.
 * Deliberate owner pauses are enforced by the host computer-control service and survive viewer closure and reconnect.
 */
export function LiveDesktopsPanel({
  profiles,
  sessions,
  renderDesktop,
  controlService = defaultService,
  hostControlByBot,
}: LiveDesktopsPanelProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [phaseByBot, setPhaseByBot] = useState<Record<string, PausePhase>>({});
  const [reasonByBot, setReasonByBot] = useState<Record<string, string>>({});
  const [errorByBot, setErrorByBot] = useState<Record<string, string | null>>({});
  const tiles = desktopTiles(profiles, sessions);
  const selected = pickDesktop(tiles, selectedId);

  const selectedProfileId = selected?.profileId ?? null;
  const hostState = selectedProfileId ? hostControlByBot?.[selectedProfileId] : undefined;
  const phase: PausePhase = selectedProfileId
    ? phaseByBot[selectedProfileId] ?? (hostState?.ownerPaused || hostState?.held ? "paused" : "active")
    : "active";
  const paused = phase === "paused";
  const pausing = phase === "pausing";
  const unconfirmed = phase === "pause-unconfirmed";
  const resuming = phase === "resuming";
  const localInputBlocked = pausing || paused || unconfirmed;

  useEffect(() => {
    if (!selectedProfileId) return;
    let alive = true;
    void controlService.getStatus(selectedProfileId).then((snap) => {
      if (!alive) return;
      setPhaseByBot((prev) => {
        if (prev[selectedProfileId] === "pausing" || prev[selectedProfileId] === "pause-unconfirmed") return prev;
        return { ...prev, [selectedProfileId]: snap.ownerPaused || snap.held ? "paused" : "active" };
      });
      if (snap.pauseReason) setReasonByBot((prev) => ({ ...prev, [selectedProfileId]: snap.pauseReason! }));
      setErrorByBot((prev) => ({ ...prev, [selectedProfileId]: null }));
    }).catch(() => {
      // Keep current known host status if initial read is unavailable.
    });
    return () => { alive = false; };
  }, [selectedProfileId, controlService]);

  const requestPause = useCallback(async (profileId: string, reason = "Owner paused desktop control") => {
    setPhaseByBot((prev) => ({ ...prev, [profileId]: "pausing" }));
    setErrorByBot((prev) => ({ ...prev, [profileId]: null }));
    try {
      const snap = await controlService.pause(profileId, { reason });
      if (snap.ownerPaused || snap.held) {
        setPhaseByBot((prev) => ({ ...prev, [profileId]: "paused" }));
        setReasonByBot((prev) => ({ ...prev, [profileId]: snap.pauseReason || reason }));
      } else {
        setPhaseByBot((prev) => ({ ...prev, [profileId]: "pause-unconfirmed" }));
        setErrorByBot((prev) => ({ ...prev, [profileId]: "Host did not confirm the pause. New local input stays blocked." }));
      }
    } catch (err) {
      setPhaseByBot((prev) => ({ ...prev, [profileId]: "pause-unconfirmed" }));
      setErrorByBot((prev) => ({
        ...prev,
        [profileId]: err instanceof Error ? err.message : "Host unreachable. Pause unconfirmed.",
      }));
    }
  }, [controlService]);

  const requestResume = useCallback(async (profileId: string) => {
    setPhaseByBot((prev) => ({ ...prev, [profileId]: "resuming" }));
    setErrorByBot((prev) => ({ ...prev, [profileId]: null }));
    try {
      const snap = await controlService.resume(profileId);
      if (snap.resumed !== false && !snap.ownerPaused && !snap.held) {
        setPhaseByBot((prev) => ({ ...prev, [profileId]: "active" }));
        setReasonByBot((prev) => ({ ...prev, [profileId]: "" }));
      } else {
        setPhaseByBot((prev) => ({ ...prev, [profileId]: "paused" }));
        setErrorByBot((prev) => ({ ...prev, [profileId]: snap.error || "Could not resume control." }));
      }
    } catch (err) {
      setPhaseByBot((prev) => ({ ...prev, [profileId]: "paused" }));
      setErrorByBot((prev) => ({ ...prev, [profileId]: err instanceof Error ? err.message : "Could not resume control." }));
    }
  }, [controlService]);

  // Registered emergency stop shortcut (Ctrl+Alt+Esc) pauses at the host input owner immediately.
  useEffect(() => {
    if (!selectedProfileId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.altKey && event.key === "Escape") {
        event.preventDefault();
        void requestPause(selectedProfileId, "Stopped via Ctrl+Alt+Esc shortcut");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedProfileId, requestPause]);

  return (
    <section aria-label="Live desktops" className="live-desktops" style={{ display: "grid", gap: 12, fontSize: 12 }}>
      <div>
        <h2 style={{ margin: 0, fontSize: 14 }}>Live agent desktops</h2>
        <p style={{ margin: "4px 0 0", fontSize: 12 }}>Watch one agent and take over safely.</p>
      </div>

      {tiles.length ? (
        <ul
          aria-label="Agents"
          style={{
            listStyle: "none",
            margin: 0,
            padding: 0,
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))",
            gap: 8,
          }}
        >
          {tiles.map((tile) => {
            const isSelected = selected?.profileId === tile.profileId;
            return (
              <li key={tile.profileId}>
                <button
                  type="button"
                  aria-pressed={isSelected}
                  aria-label={`Open ${tile.name}'s live desktop`}
                  onClick={() => setSelectedId(tile.profileId)}
                  style={tileStyle(isSelected)}
                >
                  <span>{tile.name}</span>
                  <span>{tile.section || "General"}</span>
                  <span>{tile.active ? STATE_LABEL[tile.state] ?? tile.state : "No live session"}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p style={{ margin: 0 }}>No live desktops yet.</p>
      )}

      {selected ? (
        <div
          role="region"
          aria-label={`${selected.name}'s live desktop`}
          data-control-phase={phase}
          data-local-input-blocked={localInputBlocked ? "true" : "false"}
          style={{
            display: "grid",
            gap: 8,
            padding: 12,
            borderRadius: 12,
            border: "1px solid var(--hair-strong, #36475a)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <div>
              <strong>{selected.name}</strong>
              <span className="quiet small-text">
                {" "}· Target: {selected.name} desktop · Input owner:{" "}
                {pausing ? "Pausing…" : unconfirmed ? "Pause unconfirmed (input blocked)" : paused ? "You (agent paused)" : selected.name}
                {" "}· Stop: Ctrl+Alt+Esc
              </span>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              {paused ? (
                <button
                  type="button"
                  disabled={resuming}
                  onClick={() => void requestResume(selected.profileId)}
                >
                  {resuming ? "Resuming…" : "Resume agent control"}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={pausing}
                  onClick={() => void requestPause(selected.profileId)}
                >
                  {pausing ? "Pausing…" : unconfirmed ? "Retry pause" : "Take over (pause)"}
                </button>
              )}
              <button
                type="button"
                aria-label={`Close ${selected.name}'s live desktop`}
                onClick={() => setSelectedId(null)}
              >
                Close
              </button>
            </div>
          </div>
          {pausing && (
            <p className="campaign-stall-banner" role="status">
              Pausing agent input at the host… New local input is blocked until confirmed.
            </p>
          )}
          {unconfirmed && (
            <p className="campaign-stall-banner" role="alert">
              Pause unconfirmed — host unreachable ({errorByBot[selected.profileId] || "no acknowledgement"}). New local input remains blocked.
            </p>
          )}
          {paused && (
            <p className="campaign-stall-banner" role="status">
              Desktop control paused at host ({reasonByBot[selected.profileId] || "owner takeover"}). Survives viewer close and reconnect until you resume.
            </p>
          )}
          {!unconfirmed && errorByBot[selected.profileId] && (
            <p className="campaign-stall-banner" role="alert">{errorByBot[selected.profileId]}</p>
          )}
          <div key={selected.profileId} style={localInputBlocked ? { pointerEvents: "none", opacity: 0.72 } : undefined}>
            {renderDesktop(selected.profileId)}
          </div>
        </div>
      ) : null}
    </section>
  );
}
