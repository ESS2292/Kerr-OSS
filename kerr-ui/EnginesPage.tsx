// Settings › Engines and billing: per-token switch, Kerr's GitHub sign-in, and copying engines from OpenMausBot.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { GithubConnect } from "./GithubConnect";
import { importEngines, lastImport, loadSettings, saveBilling, type Billing, type ImportReport } from "./org-client";
import { MigrationCard } from "./MigrationCard";
import { API_KEY_SETTINGS_TRIGGER, connectionReceipts, openApiKeyDialog, watchConnectionReceipts } from "./api-keys";
import { ConnectionReceipt } from "./ConnectionReceipt";
import { ConnectionHealth } from "./ConnectionHealth";
import { OPEN_SETTINGS_EVENT } from "./StarterTeams";
import { loadModels } from "./client";
import { orderSections, SECTION_BADGE_LABEL, SECTION_CATEGORY_LABEL } from "./model-sections";
import type { CatalogModel } from "./switch-preview";

function BillingToggle() {
  const [billing, setBilling] = useState<Billing | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { loadSettings().then((s) => setBilling(s.billing), (e: Error) => setError(e.message)); }, []);
  if (!billing) return error ? <p className="error">{error}</p> : null;
  return (
    <div className="billing engine-studio-card">
      <div className="engine-card-head">
        <span className="eyebrow">What Kerr may spend</span>
        <span className={`engine-status-pill${billing === "allow-metered" ? " warn" : " safe"}`}>
          {billing === "allow-metered" ? "● Pay-per-token allowed" : "● Subscriptions and local only"}
        </span>
      </div>
      <label className="check">
        <input type="checkbox" checked={billing === "allow-metered"} onChange={async (e) => {
          try { setBilling((await saveBilling(e.target.checked ? "allow-metered" : "subscriptions-only")).billing); } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
        }} />
        Allow engines billed per token (API keys)
      </label>
      <p className="quiet">{billing === "allow-metered"
        ? "Per-token engines can be picked, and managers get a weekly spending cap."
        : "Kerr blocks selection and use of engines it identifies as billed per token. Subscription and local options stay available."}</p>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

function ConnectedCatalogSummary() {
  const [models, setModels] = useState<CatalogModel[] | null>(null);
  useEffect(() => {
    let live = true;
    loadModels().then((list) => { if (live) setModels(list); }, () => { if (live) setModels([]); });
    return () => { live = false; };
  }, []);
  const categories = useMemo(() => {
    const byEngine = new Map<string, CatalogModel[]>();
    for (const m of models ?? []) {
      if (!m.available || (!m.signedIn && !m.local)) continue;
      byEngine.set(m.engine, [...(byEngine.get(m.engine) ?? []), m]);
    }
    const sections = orderSections([...byEngine.entries()]);
    const grouped = new Map<typeof sections[number]["kind"], typeof sections>();
    for (const s of sections) grouped.set(s.kind, [...(grouped.get(s.kind) ?? []), s]);
    return [...grouped.entries()];
  }, [models]);
  if (!models || categories.length === 0) return null;
  return (
    <div className="engine-studio-card" data-testid="connected-engines-by-billing">
      <div className="engine-card-head">
        <span className="eyebrow">Connected engines by billing</span>
        <span className="quiet mono">{categories.reduce((n, [, list]) => n + list.length, 0)} ready</span>
      </div>
      <div className="engines-catalog-groups">
        {categories.map(([kind, list]) => {
          const badgeClass = kind === "api" ? "pay-per-use" : kind === "subscription" ? "subscription" : "local";
          return (
            <div key={kind} className="engines-catalog-group">
              <p className={`kerr-cat-divider ${kind}`}>{SECTION_CATEGORY_LABEL[kind]}</p>
              <div className="engines-catalog-list">
                {list.map((section) => (
                  <span key={section.key} className="engines-catalog-pill">
                    <span>{section.title}</span>
                    <em className={`access ${badgeClass}`}>{SECTION_BADGE_LABEL[kind]}</em>
                    <small>{section.models.length}</small>
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Settings › Engines and billing: what the old Fuel tab held that still matters (Emilio removed the tab, 2026-12-01). */
export function EnginesPage() {
  const [report, setReport] = useState<ImportReport | null>(null);
  const receipts = useSyncExternalStore(watchConnectionReceipts, connectionReceipts, connectionReceipts);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => { lastImport().then(setReport, () => undefined); }, []);
  return (
    <div className="kerr-engines-page">
      <h3>Connected models &amp; providers</h3>
      <ConnectedCatalogSummary />
      <h3>How work is paid</h3>
      <BillingToggle />
      <h3>API keys</h3>
      <div className="engine-studio-card api-key-card">
        <p className="quiet">Subscriptions come first. Add an API key from OpenAI, Anthropic, Google, xAI, OpenRouter and others to use their models billed per token.</p>
        <button id={API_KEY_SETTINGS_TRIGGER} type="button" className="primary" onClick={(event) => openApiKeyDialog(event.currentTarget)}>Add an API key</button>
        {receipts.length > 0 && <details className="engine-import-details">
          <summary className="quiet">Recent connection checks</summary>
          <ul>{receipts.slice(0, 5).map(receipt => <li key={receipt.instanceId}><strong>{receipt.name}</strong> <ConnectionReceipt receipt={receipt} /></li>)}</ul>
        </details>}
      </div>
      <ConnectionHealth onRepair={(target) => {
        if (target === "github") {
          const section = document.getElementById("github-connection");
          section?.focus({ preventScroll: true });
          section?.scrollIntoView({ block: "nearest" });
        } else window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT, { detail: target }));
      }} />
      <h3 id="github-connection" tabIndex={-1}>GitHub</h3>
      <div className="engine-studio-card">
        <GithubConnect />
      </div>
      <h3>Engines</h3>
      {/* Names OpenMausBot on purpose: it is the other app on this PC that Kerr imports engines from. */}
      <div data-kerr-source-app className="engine-studio-card">
        <div className="engine-card-head">
          <span className="eyebrow">Engine sync</span>
          <span className="quiet mono">{report ? `Synced ${new Date(report.at).toLocaleDateString()}` : "Not synced yet"}</span>
        </div>
        <p className="quiet">Kerr copies the engines OpenMausBot installed (never shares its folder) and carries over their settings.</p>
        {report && report.copied.length > 0 && (
          <div className="engine-chips">
            {report.copied.map((name) => <span key={name} className="engine-chip">✓ {name}</span>)}
          </div>
        )}
        {report ? (
          <>
            {/* One plain line; the import's full record stays a click away. */}
            <p className="quiet">{report.copied.length || report.settings.length
              ? `Brought over ${report.copied.length} engine${report.copied.length === 1 ? "" : "s"} and ${report.settings.length} setting${report.settings.length === 1 ? "" : "s"} on ${new Date(report.at).toLocaleDateString()}.`
              : report.skipped.some((s) => s.what === "OpenMausBot" && s.why === "not found")
                ? "No OpenMausBot on this computer, so there is nothing to bring over."
                : `Up to date. Last checked ${new Date(report.at).toLocaleDateString()}.`}</p>
            <details className="engine-import-details">
              <summary className="quiet">Details</summary>
              <p className="quiet">Last import {new Date(report.at).toLocaleString()}: copied {report.copied.length ? report.copied.join(", ") : "nothing new"}; settings {report.settings.length ? report.settings.join(", ") : "none"}{report.skipped.length ? `; skipped ${report.skipped.map((s) => `${s.what} (${s.why})`).join(", ")}` : ""}.</p>
            </details>
          </>
        ) : <p className="quiet">Not imported yet.</p>}
        {note && <p className="quiet">{note}</p>}
        <button className="primary" disabled={busy} onClick={async () => {
          setBusy(true);
          setNote(null);
          try {
            const out = await importEngines();
            setReport(out.report);
            setNote(`Applied ${out.applied.length ? out.applied.join(", ") : "no settings"}${out.failed.length ? `; could not apply ${out.failed.map((f) => `${f.id}: ${f.error}`).join(", ")}` : ""}. Restart Kerr if a copied engine still shows as missing.`);
          } catch (failure) {
            setNote(failure instanceof Error ? failure.message : String(failure));
          } finally {
            setBusy(false);
          }
        }}>{busy ? "Importing" : "Import from OpenMausBot"}</button>
      </div>
      <h3>Bring your agents and memory</h3>
      <div className="engine-studio-card">
        <MigrationCard />
      </div>
    </div>
  );
}
