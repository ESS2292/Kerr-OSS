import { useEffect, useState } from "react";

interface Provider { id: string; env: string }
interface PoolKey {
  id: string;
  label: string;
  priority: number;
  status: "healthy" | "cooldown" | "disabled";
  cooldownUntil?: number;
  requestCount: number;
  lastFailure?: string;
}
interface Pool { id: string; provider: string; strategy: string; keys: PoolKey[] }

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof body?.error === "string" ? body.error : `HTTP ${response.status}`);
  return body as T;
}

export function CredentialPoolPanel() {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [pools, setPools] = useState<Pool[]>([]);
  const [warning, setWarning] = useState("");
  const [provider, setProvider] = useState("openrouter");
  const [label, setLabel] = useState("");
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () => {
    req<{ providers: Provider[]; pools: Pool[]; warning: string }>("/api/kerr/credential-pools")
      .then((body) => { setProviders(body.providers); setPools(body.pools); setWarning(body.warning); })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };
  useEffect(load, []);

  const add = async () => {
    if (!label.trim() || !key.trim()) return;
    setBusy(true);
    setError("");
    try {
      await req("/api/kerr/credential-pools", { method: "POST", body: JSON.stringify({ action: "add", providerId: provider, label: label.trim(), value: key.trim() }) });
      setLabel("");
      setKey("");
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const action = async (payload: Record<string, unknown>) => {
    setError("");
    try {
      await req("/api/kerr/credential-pools", { method: "POST", body: JSON.stringify(payload) });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section className="credential-pools" aria-label="Credential pools">
      <div className="pool-intro">
        <h3>API-key credential pools</h3>
        <p className="quiet small-text">Only API-key engines. CLI OAuth logins are never pooled. Keys are stored in the Vault.</p>
      </div>
      {warning && <p className="pool-warning">{warning}</p>}
      <div className="pool-add">
        <select aria-label="Provider" value={provider} onChange={(event) => setProvider(event.target.value)}>
          {providers.map((entry) => <option key={entry.id} value={entry.id}>{entry.id}</option>)}
        </select>
        <input aria-label="Key label" placeholder="Label" value={label} onChange={(event) => setLabel(event.target.value)} />
        <input aria-label="API key" type="password" placeholder="API key" value={key} onChange={(event) => setKey(event.target.value)} autoComplete="off" />
        <button type="button" className="primary small" disabled={busy || !label.trim() || !key.trim()} onClick={() => void add()}>Add key</button>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="pool-list">
        {pools.map((pool) => (
          <article key={pool.id} className="pool-card">
            <header>
              <strong>{pool.provider}</strong>
              <select
                aria-label={`${pool.provider} rotation strategy`}
                value={pool.strategy}
                onChange={(event) => void action({ action: "configure", providerId: pool.provider, strategy: event.target.value })}
              >
                <option value="fill_first">fill first</option>
                <option value="round_robin">round robin</option>
                <option value="least_used">least used</option>
                <option value="random">random</option>
              </select>
            </header>
            {pool.keys.length === 0 && <p className="quiet small-text">No keys in this pool.</p>}
            <ul>
              {pool.keys.map((entry) => (
                <li key={entry.id}>
                  <span className={`pool-status ${entry.status}`}>{entry.status}</span>
                  <span>{entry.label}</span>
                  <span className="quiet small-text">{entry.requestCount} uses{entry.lastFailure ? ` · ${entry.lastFailure}` : ""}</span>
                  {entry.status === "disabled" && (
                    <button type="button" className="link small" onClick={() => void action({ action: "enable", providerId: pool.provider, keyId: entry.id })}>Enable</button>
                  )}
                  <button type="button" className="link small" onClick={() => void action({ action: "remove", providerId: pool.provider, keyId: entry.id })}>Remove</button>
                </li>
              ))}
            </ul>
          </article>
        ))}
        {pools.length === 0 && <p className="quiet">No pools yet. Add an API key to start one.</p>}
      </div>
    </section>
  );
}