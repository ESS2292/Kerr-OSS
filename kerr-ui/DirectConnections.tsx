// Settings › AI, top of the page: Ollama on this PC and Z.ai's GLM Coding Plan, each reached by Kerr directly over HTTP
// (Emilio, 2026-12-01: "not using hermes as a go between"). Find it, connect it, prove it with one timed answer.
import { useCallback, useEffect, useState } from "react";
import { SMALL_CONTEXT, ZAI, connectOllama, connectZai, ctxLabel, loadDirect, size, testDirect, widenContext, type Direct, type TestResult } from "./direct-client";

const errorText = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure));

function Light({ on, warn }: { on: boolean; warn?: boolean }) {
  return <span className={`direct-light${on ? " on" : ""}${warn ? " warn" : ""}`} aria-hidden />;
}

function TestLine({ result }: { result?: TestResult | "running" }) {
  if (!result) return null;
  if (result === "running") return <span className="quiet">Asking</span>;
  return result.ok
    ? <span className="direct-ok">Answered in {(result.ms / 1000).toFixed(1)} s</span>
    : <span className="error">{result.error}</span>;
}

function OllamaCard({ data, reload }: { data: Direct["ollama"]; reload: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestResult | "running">>({});
  const { status, instanceId } = data;
  const ready = status.state === "ready";
  const run = async (key: string, work: () => Promise<unknown>) => {
    setBusy(key); setError(null);
    try { await work(); reload(); } catch (failure) { setError(errorText(failure)); } finally { setBusy(null); }
  };
  const test = async (model: string) => {
    if (!instanceId) return;
    setTests((t) => ({ ...t, [model]: "running" }));
    const out = await testDirect(instanceId, model).catch((failure) => ({ ok: false, ms: 0, error: errorText(failure) }));
    setTests((t) => ({ ...t, [model]: out }));
  };
  return (
    <section className="direct-card" aria-label="Ollama">
      <header>
        <Light on={ready && Boolean(instanceId)} warn={ready && !instanceId} />
        <div>
          <h3>Ollama</h3>
          <p className="quiet">
            {status.state === "ready" ? `Running on this PC${status.version ? `, version ${status.version}` : ""}, ${status.models.length} model${status.models.length === 1 ? "" : "s"}.`
              : status.state === "no-models" ? "Running, but no models are downloaded yet. Run: ollama pull qwen3:8b"
                : "Not running. Start Ollama (Start menu, Ollama) and press Check again."}
          </p>
        </div>
        <div className="direct-actions">
          <button onClick={reload} disabled={busy !== null}>Check again</button>
          {ready && !instanceId && <button className="primary" disabled={busy !== null} onClick={() => run("connect", () => connectOllama(status.url))}>{busy === "connect" ? "Connecting" : "Connect directly"}</button>}
        </div>
      </header>
      <p className="quiet">{instanceId
        ? "Connected: Kerr sends prompts straight to Ollama at " + status.url + ". Chats' Local seat uses this connection."
        : "Kerr will talk to Ollama over HTTP at " + status.url + " with no agent program in between. Nothing is downloaded or paid for."}</p>
      {error && <p className="error">{error}</p>}
      {ready && (
        <ul className="direct-models">
          {status.models.map((m) => {
            const c = data.contexts[m.name];
            const small = c && c.ctx < SMALL_CONTEXT;
            const widened = `${m.name.replace(/:latest$/, "")}-16k`;
            const hasWide = status.models.some((o) => o.name === widened || o.name === `${widened}:latest`);
            return (
              <li key={m.name}>
                <div className="direct-model">
                  <strong>{m.name}</strong>
                  <span className="quiet">{[m.parameters, m.quantization, size(m.bytes)].filter(Boolean).join(" · ")}</span>
                  {m.tools && <span className="direct-tag">tools</span>}
                  {m.vision && <span className="direct-tag">vision</span>}
                  {data.loaded.includes(m.name) && <span className="direct-tag live">loaded</span>}
                  {c && <span className={`direct-tag${small ? " warn" : ""}`} title={c.max ? `Can take up to ${ctxLabel(c.max)}` : undefined}>{ctxLabel(c.ctx)} context</span>}
                </div>
                <div className="direct-actions">
                  {small && !m.name.endsWith("-16k") && !hasWide && (
                    <button disabled={busy !== null} title="Makes a copy with a 16k window; the original stays as it is" onClick={() => run(m.name, () => widenContext(m.name))}>
                      {busy === m.name ? "Making" : "Give it 16k"}
                    </button>
                  )}
                  {instanceId && <button disabled={tests[m.name] === "running"} onClick={() => test(m.name)}>Test</button>}
                  <TestLine result={tests[m.name]} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function ZaiCard({ data, reload }: { data: Direct["zai"]; reload: () => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestResult | "running">>({});
  const connected = Boolean(data.instanceId);
  return (
    <section className="direct-card" aria-label="Z.ai">
      <header>
        <Light on={connected} />
        <div>
          <h3>Z.ai GLM Coding Plan</h3>
          <p className="quiet">{connected ? "Connected through your Coding Plan subscription. Kerr calls Z.ai's coding endpoint directly." : "Uses your GLM Coding Plan subscription, not pay-per-token credit."}</p>
        </div>
      </header>
      {connected ? (
        <ul className="direct-models">
          {(data.models ?? []).map((m) => (
            <li key={m}>
              <div className="direct-model"><strong>{m}</strong><span className="direct-tag">subscription</span></div>
              <div className="direct-actions">
                <button disabled={tests[m] === "running"} onClick={async () => {
                  setTests((t) => ({ ...t, [m]: "running" }));
                  const out = await testDirect(data.instanceId!, m).catch((failure) => ({ ok: false, ms: 0, error: errorText(failure) }));
                  setTests((t) => ({ ...t, [m]: out }));
                }}>Test</button>
                <TestLine result={tests[m]} />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <form className="direct-form" onSubmit={async (e) => {
          e.preventDefault();
          if (!key.trim()) return;
          setBusy(true); setError(null);
          try { await connectZai(key); setKey(""); reload(); } catch (failure) { setError(errorText(failure)); } finally { setBusy(false); }
        }}>
          <ol>
            <li>Have a GLM Coding Plan (<a href={ZAI.subscribe} target="_blank" rel="noreferrer">z.ai/subscribe</a>).</li>
            <li>Open <a href={ZAI.keys} target="_blank" rel="noreferrer">API Keys</a> and copy a key from Personal Coding Plan (not a standard API key, which bills per token).</li>
            <li>Paste it here. Kerr stores it in its own vault on this PC.</li>
          </ol>
          <div className="row">
            <input type="password" autoComplete="off" placeholder="Coding Plan API key" value={key} onChange={(e) => setKey(e.target.value)} aria-label="Z.ai Coding Plan API key" />
            <button className="primary" disabled={busy || !key.trim()}>{busy ? "Connecting" : "Connect"}</button>
          </div>
        </form>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}

/** The two direct connections, above MausBot's own AI settings. */
export function DirectConnections() {
  const [data, setData] = useState<Direct | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => { loadDirect().then((d) => { setData(d); setError(null); }, (failure) => setError(errorText(failure))); }, []);
  useEffect(reload, [reload]);
  return (
    <div className="direct-connections" data-kerr-direct>
      <h3 className="direct-title">Direct connections</h3>
      {error && <p className="error">{error}</p>}
      {!data && !error && <p className="quiet">Looking for Ollama</p>}
      {data && <OllamaCard data={data.ollama} reload={reload} />}
      {data && <ZaiCard data={data.zai} reload={reload} />}
    </div>
  );
}
