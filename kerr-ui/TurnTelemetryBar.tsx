// Subtle Luxury Noir telemetry + checkpoint rollback bar for the active agent conversation.
// Displays the latest turn's TTFT, total latency, queue time, engine, optional cache-hit %, and a 1-click
// inline-confirmed folder checkpoint revert when workspace checkpoints exist for the thread.
import { useEffect, useState } from "react";
import { toast } from "./Toasts";
import { SwarmTreeCard, useThreadHandoffs } from "./SwarmTreeCard";

interface TurnSpeedEntry {
  turnId: string;
  startedAt: number;
  endedAt: number;
  engine: string;
  ok: boolean;
  ttftMs: number | null;
  totalMs: number;
  queueMs: number | null;
  setupMs: number | null;
}

interface Checkpoint {
  hash: string;
  at: number;
}

interface VerifyOutcome {
  ok: boolean;
  status?: "passed" | "failed" | "skipped";
  command: string;
  durationMs: number;
  errorCount: number;
  errors: string[];
  skipped?: string;
}

function fmtMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "";
  return ms >= 1000 ? `${(ms / 1000).toFixed(ms >= 10_000 ? 1 : 2)}s` : `${Math.round(ms)}ms`;
}

export function TurnTelemetryBar({
  botId,
  threadId,
  cwd,
  busy,
  messageCount,
  lastUsage,
}: {
  botId: string;
  threadId?: string | null;
  cwd?: string | null;
  busy: boolean;
  messageCount: number;
  lastUsage?: { inputTokens?: number; cachedInputTokens?: number; outputTokens?: number } | null;
}) {
  const [turns, setTurns] = useState<TurnSpeedEntry[]>([]);
  const latest = turns.at(-1) ?? null;
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [reverting, setReverting] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifyRes, setVerifyRes] = useState<VerifyOutcome | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [showSwarm, setShowSwarm] = useState(false);
  const handoffs = useThreadHandoffs(botId, threadId, busy, messageCount);

  useEffect(() => {
    setConfirming(false);
    setVerifyRes(null);
    setShowErrors(false);
    setShowSwarm(false);
  }, [threadId, cwd]);

  const latestCheckpointHash = checkpoints[0]?.hash ?? "";
  useEffect(() => {
    setVerifyRes(null);
    setShowErrors(false);
  }, [messageCount, latestCheckpointHash]);

  useEffect(() => {
    if (!threadId || busy) return;
    const ctrl = new AbortController();
    fetch(`/api/kerr/speed/thread?thread=${encodeURIComponent(threadId)}`, { signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { turns?: TurnSpeedEntry[] } | null) => {
        setTurns(Array.isArray(data?.turns) ? data.turns.slice(-12) : []);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [threadId, busy, messageCount]);

  useEffect(() => {
    if (!threadId || !cwd || busy || messageCount === 0) {
      if (!threadId || !cwd) setCheckpoints([]);
      return;
    }
    const ctrl = new AbortController();
    const q = new URLSearchParams({ bot: botId, thread: threadId, cwd });
    fetch(`/api/kerr/changes?${q}`, { signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { checkpoints?: Checkpoint[] } | null) => {
        setCheckpoints(Array.isArray(data?.checkpoints) ? data.checkpoints : []);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [botId, threadId, cwd, busy, messageCount]);

  const cachePct =
    lastUsage?.inputTokens && lastUsage.inputTokens > 0 && typeof lastUsage.cachedInputTokens === "number"
      ? Math.round((lastUsage.cachedInputTokens / lastUsage.inputTokens) * 100)
      : null;

  if (!latest && checkpoints.length === 0 && !cwd && handoffs.length === 0) return null;

  const target = checkpoints[0];

  const handleVerify = async () => {
    if (!cwd || verifying) return;
    setVerifying(true);
    try {
      const res = await fetch("/api/kerr/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cwd }),
      });
      const data = (await res.json().catch(() => ({}))) as VerifyOutcome & { error?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setVerifyRes(data);
      setShowErrors(!data.ok && data.errors.length > 0);
      if (data.skipped) toast(data.skipped);
      else if (data.ok) toast(`Verified: ${data.command} passed in ${fmtMs(data.durationMs)}.`);
      else toast(`Verify failed: ${data.errorCount} error${data.errorCount === 1 ? "" : "s"}.`, { tone: "error" });
    } catch (e) {
      toast(`Verify error: ${e instanceof Error ? e.message : String(e)}`, { tone: "error" });
    } finally {
      setVerifying(false);
    }
  };

  const handleRevert = async () => {
    if (!target || !cwd || reverting) return;
    setReverting(true);
    try {
      const res = await fetch("/api/kerr/changes/restore", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bot: botId, cwd, hash: target.hash }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(typeof err?.error === "string" ? err.error : `HTTP ${res.status}`);
      }
      setConfirming(false);
      setVerifyRes(null);
      setShowErrors(false);
      toast(`Reverted folder to checkpoint ${target.hash.slice(0, 7)}.`);
    } catch (e) {
      toast(`Revert failed: ${e instanceof Error ? e.message : String(e)}`, { tone: "error" });
    } finally {
      setReverting(false);
    }
  };

  return (
    <div className="turn-telemetry-wrap">
      {showSwarm && <SwarmTreeCard packets={handoffs} onClose={() => setShowSwarm(false)} />}
      {showErrors && verifyRes && !verifyRes.ok && verifyRes.errors.length > 0 && (
        <div className="tt-verify-errors mono" role="region" aria-label="Verification errors">
          <div className="tt-verify-head">
            <span className="error">{verifyRes.command} failed ({verifyRes.errorCount})</span>
            <button type="button" className="tt-revert-btn" onClick={() => setShowErrors(false)}>Close</button>
          </div>
          <pre>{verifyRes.errors.join("\n")}</pre>
        </div>
      )}
      <div className="turn-telemetry-bar" data-testid="turn-telemetry-bar">
        <div className="turn-telemetry-metrics mono">
          {latest && (
            <>
              <span className={`tt-dot ${latest.ok ? "ok" : "err"}`} />
              {latest.ttftMs != null && <span className="tt-pill">TTFT <b>{fmtMs(latest.ttftMs)}</b></span>}
              <span className="tt-pill">Total <b>{fmtMs(latest.totalMs)}</b></span>
              {latest.queueMs != null && latest.queueMs >= 100 && (
                <span className="tt-pill quiet">Queue {fmtMs(latest.queueMs)}</span>
              )}
              {cachePct != null && <span className="tt-pill">Cache <b>{cachePct}%</b></span>}
              {turns.length >= 2 && (() => {
                const maxMs = Math.max(1, ...turns.map((t) => t.totalMs || t.ttftMs || 1));
                return (
                  <svg className="tt-sparkline" data-testid="latency-sparkline" width={turns.length * 7} height={14} viewBox={`0 0 ${turns.length * 7} 14`} aria-label="Turn latency trend">
                    {turns.map((t, i) => {
                      const totalH = Math.max(2, Math.round(((t.totalMs || 1) / maxMs) * 12));
                      const ttftH = t.ttftMs != null ? Math.max(2, Math.round((t.ttftMs / maxMs) * 12)) : totalH;
                      return (
                        <g key={t.turnId || i}>
                          <title>{`Turn ${i + 1}: TTFT ${fmtMs(t.ttftMs)} / Total ${fmtMs(t.totalMs)}`}</title>
                          <rect x={i * 7} y={14 - totalH} width={5} height={totalH} rx={1} fill="var(--line)" />
                          <rect x={i * 7} y={14 - ttftH} width={5} height={ttftH} rx={1} fill={t.ok ? "var(--ok)" : "var(--red)"} opacity={0.85} />
                        </g>
                      );
                    })}
                  </svg>
                );
              })()}
              <span className="tt-engine quiet">{latest.engine}</span>
            </>
          )}
        </div>
        <div className="turn-telemetry-actions">
          {handoffs.length > 0 && (
            <button
              type="button"
              className={`tt-revert-btn${showSwarm ? " ok" : ""}`}
              data-testid="swarm-tree-toggle"
              onClick={() => setShowSwarm((prev) => !prev)}
            >
              Swarm ({handoffs.length})
            </button>
          )}
          {cwd && (
            <button
              type="button"
              className={`tt-revert-btn${verifyRes ? (verifyRes.status === "skipped" || verifyRes.skipped ? "" : verifyRes.ok ? " ok" : " danger") : ""}`}
              data-testid="verify-cwd-btn"
              disabled={verifying || busy}
              onClick={handleVerify}
              title={`Run deterministic typecheck/lint in ${cwd}`}
            >
              {verifying
                ? "Verifying..."
                : verifyRes
                  ? verifyRes.status === "skipped" || verifyRes.skipped
                    ? "Skipped (no verifier)"
                    : verifyRes.ok
                      ? `✓ ${verifyRes.command} (${fmtMs(verifyRes.durationMs)})`
                      : `✗ ${verifyRes.command} (${verifyRes.errorCount} error${verifyRes.errorCount === 1 ? "" : "s"})`
                  : "Verify"}
            </button>
          )}
          {target && (
            !confirming ? (
              <button
                type="button"
                className="tt-revert-btn"
                onClick={() => setConfirming(true)}
                title={`Revert folder to checkpoint ${target.hash.slice(0, 7)}`}
              >
                Revert checkpoint ({checkpoints.length})
              </button>
            ) : (
              <span className="tt-confirm">
                <span className="quiet">Restore {target.hash.slice(0, 7)}?</span>
                <button type="button" className="tt-revert-btn danger" disabled={reverting} onClick={handleRevert}>
                  {reverting ? "Reverting..." : "Confirm"}
                </button>
                <button type="button" className="tt-revert-btn" disabled={reverting} onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </span>
            )
          )}
        </div>
      </div>
    </div>
  );
}
