// Bottom terminal panel for a Code session (Codex app layout), running in the session's folder. Long-polls the server
// for new output; Up and Down walk the command history; Ctrl+L clears the view; the shell closes with the panel.
import { useEffect, useMemo, useRef, useState } from "react";
import { devUrls } from "./preview";

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json" } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(typeof body?.error === "string" ? body.error : `${res.status}`), { status: res.status });
  return body as T;
}

export function TerminalPanel({ cwd, onClose, onUrls, onPreview }: { cwd: string; onClose: () => void; onUrls?: (urls: string[]) => void; onPreview?: (url: string) => void }) {
  const [id, setId] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [alive, setAlive] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [line, setLine] = useState("");
  const history = useRef<string[]>([]);
  const cursor = useRef(-1);
  const since = useRef(0);
  const screen = useRef<HTMLPreElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let mine: string | null = null;
    let stopped = false;
    const reading = new AbortController();
    const poll = async () => {
      while (!stopped && mine) {
        try {
          const out = await call<{ output: string; next: number; alive: boolean; truncated: boolean }>(`/api/kerr/terminal/${mine}?since=${since.current}&wait=25000`, { signal: reading.signal });
          if (stopped) return;
          since.current = out.next;
          if (out.output) setText((t) => (t + out.output).slice(-200_000));
          setAlive(out.alive);
          if (!out.alive) return;
        } catch (e) {
          if (!stopped) setError((e as Error).message);
          return;
        }
      }
    };
    call<{ id: string }>("/api/kerr/terminal", { method: "POST", body: JSON.stringify({ cwd }) }).then(
      (r) => {
        // Closed before the shell started (or React ran this effect twice): drop that shell, keep the state untouched.
        if (stopped) { void call(`/api/kerr/terminal/${r.id}`, { method: "DELETE" }).catch(() => undefined); return; }
        mine = r.id;
        since.current = 0;
        setId(r.id);
        setAlive(true);
        void poll();
      },
      (e: Error) => setError(e.message),
    );
    return () => {
      stopped = true;
      reading.abort();
      if (mine) void call(`/api/kerr/terminal/${mine}`, { method: "DELETE" }).catch(() => undefined);
    };
  }, [cwd]);

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      screen.current?.scrollTo({ top: screen.current.scrollHeight });
    });
    return () => cancelAnimationFrame(id);
  }, [text]);
  const urls = useMemo(() => devUrls(text), [text]);
  const latest = urls[urls.length - 1];
  const urlKey = urls.join(" ");
  useEffect(() => { onUrls?.(urlKey ? urlKey.split(" ") : []); }, [urlKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { input.current?.focus(); }, [id]);

  const run = async () => {
    if (!id || !line.trim()) return;
    history.current = [line, ...history.current.filter((h) => h !== line)].slice(0, 100);
    cursor.current = -1;
    const command = line;
    setLine("");
    try {
      await call(`/api/kerr/terminal/${id}/input`, { method: "POST", body: JSON.stringify({ text: command }) });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const folder = cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
  const [copied, setCopied] = useState(false);

  return (
    <section className="terminal" aria-label="Terminal">
      <div className="terminal-bar">
        <span className="terminal-title">
          <i className={`terminal-dot${alive && id ? " live" : ""}`} aria-hidden />
          <strong className="mono">Shell</strong>
          <span className="terminal-cwd mono" title={cwd}>{folder}</span>
        </span>
        {!alive && <span className="terminal-exited">Exited</span>}
        <div className="terminal-actions">
          {latest && onPreview && (
            <button className="terminal-preview-pill" onClick={() => onPreview(latest)}>
              Preview {latest.replace(/^https?:\/\//, "")} ↗
            </button>
          )}
          <button
            className="ghost small"
            disabled={!text}
            onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); }); }}
          >
            {copied ? "Copied ✓" : "Copy"}
          </button>
          <button className="ghost small" onClick={() => setText("")}>Clear</button>
          <button className="ghost small" onClick={onClose} title="Close terminal (Ctrl+`)">Close</button>
        </div>
      </div>
      <pre ref={screen} onClick={() => input.current?.focus()}>{text || (id ? "" : "Starting shell")}</pre>
      {error && <p className="error small-text">{error}</p>}
      <form onSubmit={(e) => { e.preventDefault(); void run(); }} className="terminal-input">
        <span className="terminal-prompt mono" aria-hidden>$</span>
        <input
          ref={input}
          value={line}
          disabled={!id || !alive}
          spellCheck={false}
          placeholder="Type a shell command…"
          aria-label="Command"
          onChange={(e) => setLine(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              const next = Math.max(-1, Math.min(history.current.length - 1, cursor.current + (e.key === "ArrowUp" ? 1 : -1)));
              cursor.current = next;
              setLine(next === -1 ? "" : history.current[next]!);
            } else if (e.key === "l" && e.ctrlKey) {
              e.preventDefault();
              setText("");
            }
          }}
        />
        <span className="terminal-hints" aria-hidden><kbd>↑↓</kbd><kbd>Ctrl L</kbd></span>
      </form>
    </section>
  );
}
