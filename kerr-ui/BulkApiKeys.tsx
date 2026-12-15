// Paste a whole list of API keys at once ("OpenAI: sk-…" per line, or bare keys). Kerr works out each provider from
// the key's prefix or its label, shows the match for a last look, then connects every key and checks it. Every
// connection made here is a pay-per-token API key, never a subscription, and is named that way.
import { useState } from "react";
import { API_PROVIDERS, checkApiConnection, parseKeyList, rememberConnectionReceipt, saveApiConnection, type ApiProvider, type ParsedKey } from "./api-keys";
import { loadModels } from "./client";

type RowState = { state: "waiting" | "saving" | "done" | "failed"; note?: string };

const mask = (key: string) => key.length <= 10 ? "••••" : `${key.slice(0, 4)}…${key.slice(-4)}`;

export function BulkApiKeys({ onDone }: { onDone: () => void }) {
  const [text, setText] = useState("");
  const [rows, setRows] = useState<ParsedKey[] | null>(null);
  const [states, setStates] = useState<RowState[]>([]);
  const [busy, setBusy] = useState(false);
  const read = () => { const parsed = parseKeyList(text); setRows(parsed); setStates(parsed.map(() => ({ state: "waiting" }))); setText(""); };
  const choose = (index: number, provider: ApiProvider | null) => setRows((list) => list && list.map((r, i) => (i === index ? { ...r, provider } : r)));
  const connectAll = async () => {
    if (!rows) return;
    setBusy(true);
    for (const [index, row] of rows.entries()) {
      if (!row.provider) continue;
      setStates((s) => s.map((x, i) => (i === index ? { state: "saving" } : x)));
      try {
        const connection = await saveApiConnection(row.provider, row.key);
        const status = await checkApiConnection(connection).catch(() => null);
        if (status) rememberConnectionReceipt(connection.instanceId, { ...status, instanceId: connection.instanceId, name: row.provider.name });
        const note = !status ? "Saved; not checked" : status.verification === "rejected" ? "Saved, but the provider rejected the key" : status.models ? `${status.models} models` : "Saved";
        setStates((s) => s.map((x, i) => (i === index ? { state: status?.verification === "rejected" ? "failed" : "done", note } : x)));
      } catch (e) {
        setStates((s) => s.map((x, i) => (i === index ? { state: "failed", note: e instanceof Error ? e.message : "Could not save" } : x)));
      }
    }
    setRows((list) => list && list.map((r) => ({ ...r, key: "" })));
    void loadModels({ force: true }).catch(() => undefined);
    setBusy(false);
  };
  const finished = states.length > 0 && states.every((s, i) => s.state !== "waiting" || !rows?.[i]?.provider);

  if (!rows) {
    return (
      <div className="bulk-keys">
        <p className="quiet">Paste one key per line, like <code>OpenAI: sk-…</code>. Kerr works out each provider and labels every connection as an API key.</p>
        <textarea className="mono bulk-keys-input" value={text} onChange={(e) => setText(e.target.value)} rows={8} spellCheck={false} autoComplete="off" aria-label="API keys, one per line" placeholder={"OpenAI: sk-…\nGrok: xai-…\nNVIDIA: nvapi-…"} />
        <div className="sheet-actions"><button type="button" className="primary" disabled={!text.trim()} onClick={read}>Read keys</button></div>
      </div>
    );
  }
  return (
    <div className="bulk-keys">
      {rows.length === 0 ? <p>No keys found in that text.</p> : (
        <ul className="bulk-keys-list">
          {rows.map((row, i) => (
            <li key={i} className={`bulk-row ${states[i]?.state ?? "waiting"}`}>
              <span className="bulk-label"><strong>{row.label}</strong><small className="mono">{row.key ? mask(row.key) : "key cleared"}</small></span>
              <select value={row.provider?.id ?? ""} disabled={busy || states[i]?.state !== "waiting"} onChange={(e) => choose(i, API_PROVIDERS.find((p) => p.id === e.target.value) ?? null)} aria-label={`Provider for ${row.label}`}>
                <option value="">Skip this key</option>
                {API_PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <em className="access pay-per-use">API key</em>
              <span className="bulk-state">{states[i]?.state === "saving" ? "Connecting…" : states[i]?.note ?? (row.provider ? "Ready" : "Pick a provider")}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="quiet">Keys are stored on this PC in Kerr's settings and sent only to their provider. Pay-per-token models run only if Engines and billing allows API keys.</p>
      <div className="sheet-actions">
        {finished ? <button type="button" className="primary" onClick={onDone}>Done</button> : (
          <>
            <button type="button" className="ghost" disabled={busy} onClick={() => { setRows(null); setStates([]); }}>Back</button>
            <button type="button" className="primary" disabled={busy || !rows.some((r) => r.provider)} onClick={() => void connectAll()}>{busy ? "Connecting…" : `Connect ${rows.filter((r) => r.provider).length} keys`}</button>
          </>
        )}
      </div>
    </div>
  );
}
