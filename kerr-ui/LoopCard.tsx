import { useEffect, useState } from "react";

export interface LoopView {
  id: string;
  botId: string;
  threadId: string;
  prompt: string;
  nextAt: number;
  ticks: number;
  maxTicks: number;
  state: "active" | "paused" | "done";
  lastError?: string;
  cadence: { kind: "fixed"; intervalMs: number } | { kind: "self"; floorMs: number; ceilingMs: number; currentMs: number };
  until?: string;
}

async function loopRequest(path: string, body?: unknown): Promise<LoopView | null> {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => null) as { loop?: LoopView | null; error?: string } | null;
  if (!response.ok) throw new Error(data?.error ?? `HTTP ${response.status}`);
  return data?.loop ?? null;
}

function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function cadenceLabel(loop: LoopView): string {
  if (loop.cadence.kind === "fixed") {
    const minutes = Math.round(loop.cadence.intervalMs / 60_000);
    return minutes >= 60 && minutes % 60 === 0 ? `every ${minutes / 60}h` : `every ${minutes}m`;
  }
  return `self-paced · ${Math.round(loop.cadence.currentMs / 60_000)}m`;
}

export function LoopCard({ botId, threadId }: { botId: string; threadId: string }) {
  const [loop, setLoop] = useState<LoopView | null>(null);
  const [command, setCommand] = useState("");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let live = true;
    loopRequest(`/api/kerr/loops?threadId=${encodeURIComponent(threadId)}`)
      .then((found) => { if (live) setLoop(found); })
      .catch(() => undefined);
    const onFrame = (event: Event) => {
      const next = (event as CustomEvent<LoopView | null>).detail;
      if (next === null || next.threadId === threadId) setLoop(next);
    };
    window.addEventListener("kerr-loop", onFrame);
    return () => { live = false; window.removeEventListener("kerr-loop", onFrame); };
  }, [threadId]);

  useEffect(() => {
    if (!loop || loop.state !== "active") return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [loop]);

  const act = async (action: "pause" | "resume" | "stop") => {
    setError("");
    try {
      const next = await loopRequest("/api/kerr/loops", { action, threadId });
      setLoop(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const create = async () => {
    const text = command.trim();
    if (!text) return;
    setError("");
    try {
      const next = await loopRequest("/api/kerr/loops", { botId, threadId, command: text });
      setLoop(next);
      setCommand("");
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="loop-card-wrap">
      {loop && (
        <section className={`loop-card ${loop.state}`} aria-label="Session loop">
          <div className="loop-card-head">
            <span className="loop-dot" aria-hidden />
            <strong>{loop.state === "done" ? "Loop finished" : loop.state === "active" ? "Loop active" : "Loop paused"}</strong>
            <span className="quiet">{loop.ticks} runs · {cadenceLabel(loop)}</span>
          </div>
          <p dir="auto">{loop.prompt}</p>
          <div className="loop-card-foot">
            <span className="quiet small-text">
              {loop.state === "active" ? `next in ${countdown(loop.nextAt - now)}` : loop.state === "done" ? "Finished" : "paused"}
              {loop.until ? ` · until ${loop.until}` : ""}
              {loop.lastError ? ` · last error: ${loop.lastError}` : ""}
            </span>
            <span className="loop-actions">
              {loop.state === "done" ? (
                <button type="button" className="ghost small" onClick={() => void act("stop")}>Dismiss</button>
              ) : (
                <>
                  {loop.state === "active"
                    ? <button type="button" className="ghost small" onClick={() => void act("pause")}>Pause</button>
                    : <button type="button" className="ghost small" onClick={() => void act("resume")}>Resume</button>}
                  <button type="button" className="ghost small" onClick={() => void act("stop")}>Stop</button>
                </>
              )}
            </span>
          </div>
        </section>
      )}
      {!loop ? (
        <div className="loop-create">
          {!open ? (
            <button type="button" className="link small" onClick={() => setOpen(true)}>Loop this chat</button>
          ) : (
            <form className="loop-form" onSubmit={(event) => { event.preventDefault(); void create(); }}>
              <input
                value={command}
                onChange={(event) => setCommand(event.target.value)}
                placeholder="5m check the deploy --until it is live"
                aria-label="Loop command"
                autoFocus
              />
              <button type="submit" className="primary small" disabled={!command.trim()}>Start loop</button>
              <button type="button" className="ghost small" onClick={() => setOpen(false)}>Cancel</button>
            </form>
          )}
        </div>
      ) : null}
      {error && <p className="error small-text">{error}</p>}
    </div>
  );
}