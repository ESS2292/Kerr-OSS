// The one-step API key dialog: choose a provider, paste the key, Connect. Kerr saves it to that provider's engine,
// reads its models and says how many it found. API-key models are billed per token, so the dialog says whether
// Kerr's billing setting lets them run, and changing that stays a separate, deliberate switch.
import { useEffect, useState } from "react";
import { useDialog } from "./use-dialog";
import { API_KEY_SETTINGS_TRIGGER, API_PROVIDERS, checkApiConnection, looksLikeKey, rememberConnectionReceipt, saveApiConnection, type ApiProvider, type ConnectionStatus, type SavedConnection } from "./api-keys";
import { ConnectionReceipt } from "./ConnectionReceipt";
import { loadSettings, type Billing } from "./org-client";
import { loadModels } from "./client";
import { BulkApiKeys } from "./BulkApiKeys";

const OTHER: ApiProvider = { id: "other", name: "Other", models: "Any OpenAI-compatible address", target: { kind: "endpoint", url: "" } };

export function AddApiKey({ onClose, initial, opener }: { onClose: () => void; initial?: string; opener?: HTMLElement | null }) {
  const [provider, setProvider] = useState<ApiProvider>(() => API_PROVIDERS.find((p) => p.id === initial) ?? API_PROVIDERS[0]!);
  const [key, setKey] = useState("");
  const [custom, setCustom] = useState({ name: "", url: "" });
  const [busy, setBusy] = useState<"saving" | "checking" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedConnection | null>(null);
  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const [replace, setReplace] = useState(false);
  const [billing, setBilling] = useState<Billing>();
  const [bulk, setBulk] = useState(false);
  const close = () => {
    if (busy === "saving") return;
    onClose();
    window.requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      const target = opener?.isConnected ? opener : document.getElementById(API_KEY_SETTINGS_TRIGGER);
      target?.focus({ preventScroll: true });
    });
  };
  useDialog(close, true, opener);
  useEffect(() => { loadSettings().then((s) => setBilling(s.billing), () => undefined); }, []);
  const isOther = provider.id === "other";
  const ready = looksLikeKey(key) && (!isOther || (custom.name.trim() && /^https?:\/\/\S+$/.test(custom.url.trim())));
  const name = isOther ? custom.name.trim() : provider.name;
  const form = !saved || replace;
  const check = async (connection: SavedConnection) => {
    setBusy("checking");
    setError(null);
    try {
      const result = await checkApiConnection(connection);
      setStatus(result);
      rememberConnectionReceipt(connection.instanceId, { ...result, instanceId: connection.instanceId, name });
      void loadModels({ force: true }).catch(() => undefined);
    } catch {
      setError("The key is saved. Kerr could not check this connection.");
    } finally {
      setBusy(null);
    }
  };

  const connect = async () => {
    setBusy("saving"); setError(null);
    try {
      const connection = await saveApiConnection(provider, key, isOther ? custom : undefined, saved ?? undefined);
      rememberConnectionReceipt(connection.instanceId, null);
      setKey("");
      setSaved(connection);
      setReplace(false);
      setStatus(null);
      await check(connection);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(null);
    }
  };

  return (
    <div className="scrim api-key-scrim" onMouseDown={close}>
      <div className="palette sheet api-key-sheet" role="dialog" aria-modal="true" aria-label="Add an API key" onMouseDown={(e) => e.stopPropagation()}>
        <div className="api-key-head">
          <h2>{bulk ? "Add several API keys" : "Add an API key"}</h2>
          {form && !replace && <button type="button" className="ghost small" disabled={!!busy} onClick={() => setBulk((b) => !b)}>{bulk ? "One key" : "Paste several keys"}</button>}
        </div>
        {bulk && form && !replace ? <BulkApiKeys onDone={close} /> : form ? (
          <form className="api-key-flow" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) void connect(); }}>
            <div className="api-key-scroll">
              {replace ? <p>Replace the saved key for {name}.</p> : <p className="quiet">Your subscriptions stay first. Model pickers mark pay-per-token models as <em className="access pay-per-use">API key</em>.</p>}
              {!replace && <div className="api-provider-grid" role="group" aria-label="Provider">
              {[...API_PROVIDERS, OTHER].map((p) => (
                <button key={p.id} type="button" aria-pressed={provider.id === p.id} className={`api-provider${provider.id === p.id ? " on" : ""}`} disabled={!!busy} onClick={() => { setProvider(p); setKey(""); setError(null); }}>
                  <strong>{p.name}</strong><small>{p.models}</small>
                </button>
              ))}
              </div>}
            {isOther && !replace && (
              <div className="api-key-custom">
                <label>Name<input value={custom.name} disabled={!!busy} onChange={(e) => setCustom({ ...custom, name: e.target.value })} placeholder="e.g. My gateway" /></label>
                <label>Base URL<input className="mono" value={custom.url} disabled={!!busy} onChange={(e) => setCustom({ ...custom, url: e.target.value })} placeholder="https://api.example.com/v1" /></label>
              </div>
            )}
            <label className="api-key-field">{provider.name} API key
              <input autoFocus={replace} type="password" autoComplete="off" spellCheck={false} className="mono" value={key} disabled={!!busy} onChange={(e) => setKey(e.target.value)} placeholder="Paste your key" aria-describedby="api-key-note" />
            </label>
            <p id="api-key-note" className="quiet">Stored on this PC in Kerr's settings and sent only to {isOther ? "the address above" : provider.name}.{provider.keyPage ? <> <a href={provider.keyPage} target="_blank" rel="noreferrer">Get a {provider.name} key</a></> : null}</p>
            {error && <p className="error" role="alert">{error}</p>}
            </div>
            <div className="sheet-actions">
              <button type="button" className="ghost" disabled={busy === "saving"} onClick={() => { if (replace) { setReplace(false); setKey(""); setError(null); } else close(); }}>Cancel</button>
              <button className="primary" disabled={!ready || !!busy}>{busy === "saving" ? "Saving…" : replace ? "Save new key" : "Connect"}</button>
            </div>
          </form>
        ) : (
          <div className="api-key-flow">
            <div className="api-key-scroll">
              <div role="status">
                <p><strong>{name} key saved.</strong></p>
                {busy === "checking" ? <p>Checking provider access and models…</p>
                  : saved && status ? <p><ConnectionReceipt receipt={{ ...status, instanceId: saved.instanceId, name }} billing={billing} /></p>
                  : <p>Provider access is unconfirmed.</p>}
              </div>
              {billing === "subscriptions-only" && status?.access === "api" && <p className="api-key-billing">Pay-per-token models are blocked by your current setting in Engines and billing.</p>}
              {error && <p className="error" role="alert">{error}</p>}
            </div>
            <div className="sheet-actions">
              <button type="button" className="ghost" disabled={!!busy} onClick={() => saved && void check(saved)}>Check again</button>
              <button type="button" className="ghost" disabled={!!busy} onClick={() => { setReplace(true); setError(null); }}>Replace key</button>
              <button type="button" className="primary" onClick={close}>Done</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
