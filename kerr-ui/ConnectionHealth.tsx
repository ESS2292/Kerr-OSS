import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { connectionReceipts, watchConnectionReceipts } from "./api-keys";
import { connectionStatus, integrationRows, modelRows, type ConnectionHealthRow, type ConnectionHealthStatus, type ConnectionRepair } from "./connection-health";
import type { GithubSignInStatus } from "../shared/github-sign-in";
import "./connection-health.css";

const LABEL: Record<ConnectionHealthStatus, string> = {
  ready: "Connected", "needs-attention": "Needs attention", unknown: "Unknown", stale: "Stale",
};
const REPAIR: Record<ConnectionRepair, string> = { ai: "Open AI settings", apps: "Manage connection", github: "Open GitHub settings" };
const SOURCES = ["models", "apps", "github"] as const;
type Source = typeof SOURCES[number];
type Reading = { rows: ConnectionHealthRow[]; failed: boolean; incomplete?: boolean };
const NO_ROWS: Reading = { rows: [], failed: false };

async function readJson<T>(path: string, signal: AbortSignal, fresh?: boolean): Promise<T> {
  const result = await fetch(path, { credentials: "same-origin", signal, ...(fresh ? { headers: { "cache-control": "no-cache" } } : {}) });
  if (!result.ok) throw new Error("Status unavailable");
  return result.json() as Promise<T>;
}

async function inspectConnections(signal: AbortSignal, fresh: boolean): Promise<Reading[]> {
  const outcomes = await Promise.allSettled([
    readJson<Parameters<typeof modelRows>[0]>(fresh ? "/api/instances?fresh=1" : "/api/instances", signal).then((data): Reading => ({ rows: modelRows(data, Date.now()), failed: false })),
    readJson<Parameters<typeof integrationRows>[0]>("/api/connectors/connected", signal, fresh)
      .then((data): Reading => ({ rows: integrationRows(data, Date.now()), failed: false, incomplete: data.configured && data.inventoryComplete !== true })),
    readJson<GithubSignInStatus>(fresh ? "/api/github/sign-in?check=1" : "/api/github/sign-in", signal).then((data): Reading => ({
      rows: [{ id: "github", label: "GitHub", capability: "Integrations", scope: "Pull requests", source: "GitHub sign-in", repair: "github",
        status: data.state === "signed-in" ? "ready" : data.state === "signed-out" || data.state === "invalid" ? "needs-attention" : "unknown",
        checkedAt: data.state === "signed-in" ? data.checkedAt ?? undefined : Date.now() }],
      failed: false,
    })),
  ]);
  return outcomes.map((outcome) => outcome.status === "fulfilled" ? outcome.value : { rows: [], failed: true });
}

export function ConnectionHealth({ onRepair }: { onRepair: (target: ConnectionRepair) => void }) {
  const receipts = useSyncExternalStore(watchConnectionReceipts, connectionReceipts, connectionReceipts);
  const [reading, setReading] = useState<Record<Source, Reading>>({ models: NO_ROWS, apps: NO_ROWS, github: NO_ROWS });
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(Date.now);
  const running = useRef<AbortController | null>(null);
  const read = useCallback((fresh: boolean) => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setLoading(true);
    void inspectConnections(controller.signal, fresh).then((outcomes) => {
      if (controller.signal.aborted) return;
      setReading((previous) => Object.fromEntries(SOURCES.map((source, index) => {
        const reading = outcomes[index]!;
        return [source, reading.failed ? { ...reading, rows: previous[source].rows } : reading];
      })) as Record<Source, Reading>);
      setNow(Date.now());
      setLoading(false);
    });
  }, []);

  useEffect(() => {
    read(false);
    const tick = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => { running.current?.abort(); window.clearInterval(tick); };
  }, [read]);

  const keyRows: ConnectionHealthRow[] = receipts.map((receipt) => ({
    id: "key:" + receipt.instanceId, label: receipt.name, capability: "Models", scope: "API key", source: "Saved key verification",
    status: receipt.verification === "confirmed" ? receipt.models === null ? "unknown" : "ready"
      : receipt.verification === "rejected" ? "needs-attention" : "unknown",
    checkedAt: receipt.checkedAt, repair: "ai",
  }));
  const failed = reading.models.failed || reading.apps.failed || reading.github.failed;
  const inventory = [...SOURCES.flatMap((source) => reading[source].rows.map((row) => ({ row, failed: reading[source].failed }))),
    ...keyRows.map((row) => ({ row, failed: false }))];
  const failedNames = ([["Model settings", reading.models], ["Apps inventory", reading.apps], ["GitHub sign-in", reading.github]] as const)
    .filter(([, value]) => value.failed).map(([name]) => name);

  return (
    <section id="connection-health" className="engine-studio-card connection-health" aria-labelledby="connection-health-heading">
      <div className="connection-health-heading">
        <h3 id="connection-health-heading">Connection health</h3>
        <button type="button" className="ghost small" onClick={() => read(true)} disabled={loading}>{loading ? "Checking…" : "Check now"}</button>
      </div>
      {failed && <p role="status" className="quiet">{failedNames.join(", ")} unavailable. Last known results stay visible.</p>}
      {reading.apps.incomplete && <p className="quiet">Some connected apps could not be checked.</p>}
      {!inventory.length && <p className="quiet">{loading ? "Reading connection status…" : "No connection status available."}</p>}
      {(["Models", "Integrations"] as const).map((capability) => {
        const rows = inventory.filter(({ row }) => row.capability === capability);
        if (!rows.length) return false;
        const renderRow = ({ row, failed }: { row: ConnectionHealthRow; failed: boolean }) => {
          const status = connectionStatus(row.status, row.checkedAt, now, failed);
          const pillClass = row.scope === "Subscription" ? "subscription" : row.scope === "API key" ? "pay-per-use" : row.scope === "On this computer" ? "local" : null;
          return <li key={row.id}>
            <div>
              <strong>
                {row.label}
                {pillClass && <em className={`access ${pillClass}`}>{row.scope === "On this computer" ? "Local" : row.scope}</em>}
              </strong>
              <small>{row.scope} · {row.source}{row.checkedAt ? " · " + new Date(row.checkedAt).toLocaleString() : ""}</small>
            </div>
            <span className="connection-health-status" data-status={status}>{LABEL[status]}</span>
            {status !== "ready" && <button type="button" className="ghost small" aria-label={REPAIR[row.repair] + " for " + row.label}
              onClick={() => onRepair(row.repair)}>{REPAIR[row.repair]}</button>}
          </li>;
        };
        if (capability !== "Models") {
          return <section key={capability} aria-label={capability}>
            <h4>{capability}</h4>
            <ul>{rows.map(renderRow)}</ul>
          </section>;
        }
        const modelBuckets: { key: string; label: string; kind: string; items: typeof rows }[] = [
          { key: "sub", label: "Subscriptions", kind: "subscription", items: rows.filter(({ row }) => row.scope === "Subscription") },
          { key: "api", label: "API keys · billed per token", kind: "api", items: rows.filter(({ row }) => row.scope === "API key") },
          { key: "local", label: "Local & other accounts", kind: "local", items: rows.filter(({ row }) => row.scope !== "Subscription" && row.scope !== "API key") },
        ].filter((b) => b.items.length > 0);
        return <section key={capability} aria-label={capability}>
          <h4>{capability}</h4>
          {modelBuckets.map((bucket) => (
            <div key={bucket.key}>
              <p className={`kerr-cat-divider ${bucket.kind}`}>{bucket.label}</p>
              <ul>{bucket.items.map(renderRow)}</ul>
            </div>
          ))}
        </section>;
      })}
    </section>
  );
}
