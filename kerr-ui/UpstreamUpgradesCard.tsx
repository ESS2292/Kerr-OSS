// Settings › App: Automatic upstream upgrade checker for MausBot (OpenMausBot) and OpenCode.
// Checks GitHub every 12 hours automatically and on demand, showing new commits/releases and local OpenCode version.
import { useCallback, useEffect, useState } from "react";
import { ArrowUpCircle, CheckCircle2, ExternalLink, RefreshCw } from "lucide-react";

interface CommitItem {
  sha: string;
  message: string;
  date: string;
  url: string;
}

interface UpgradesReport {
  checkedAt: number | null;
  checking: boolean;
  autoCheckHours: number;
  mausbot: {
    repo: string;
    syncedSha: string;
    syncedLabel: string;
    latestSha: string | null;
    latestRelease: string | null;
    aheadBy: number;
    hasUpdate: boolean;
    compareUrl: string | null;
    commits: CommitItem[];
    error: string | null;
  };
  opencode: {
    repo: string;
    pinnedVersion: string;
    installedVersion: string | null;
    installedBinary: string | null;
    latestVersion: string | null;
    publishedAt: string | null;
    releaseUrl: string | null;
    notes: string | null;
    pinnedBehind: boolean;
    installedBehind: boolean;
    hasUpdate: boolean;
    error: string | null;
  };
}

function formatChecked(at: number | null): string {
  if (!at) return "Not checked yet";
  const mins = Math.floor(Math.max(0, Date.now() - at) / 60_000);
  if (mins < 1) return "Checked just now";
  if (mins < 60) return `Checked ${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `Checked ${hrs}h ago`;
  return `Checked ${Math.floor(hrs / 24)}d ago`;
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body?.error === "string" ? body.error : `HTTP ${res.status}`);
  return body as T;
}

export function UpstreamUpgradesCard({ onOpenEngines }: { onOpenEngines?: () => void }) {
  const [report, setReport] = useState<UpgradesReport | null>(null);
  const [busy, setBusy] = useState<"check" | "ack" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setReport(await req<UpgradesReport>("/api/kerr/upstream-upgrades"));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const checkNow = async () => {
    setBusy("check");
    setError(null);
    try {
      setReport(await req<UpgradesReport>("/api/kerr/upstream-upgrades/check", { method: "POST", body: "{}" }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const markReviewed = async (sha: string) => {
    setBusy("ack");
    setError(null);
    try {
      setReport(await req<UpgradesReport>("/api/kerr/upstream-upgrades/ack", { method: "POST", body: JSON.stringify({ sha }) }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const anyUpdate = Boolean(report?.mausbot.hasUpdate || report?.opencode.hasUpdate);

  return (
    <section className="direct-card kerr-upgrades-card" data-settings-anchor="upstream-upgrades" aria-label="MausBot and OpenCode upgrades">
      <header>
        <span className={`direct-light${anyUpdate ? " warn" : report ? " on" : ""}`} aria-hidden />
        <div>
          <h3><ArrowUpCircle size={16} aria-hidden className="kerr-inline-ico" /> MausBot &amp; OpenCode upgrades</h3>
          <p className="quiet">
            Automatically checks GitHub every {report?.autoCheckHours ?? 12}h for new upstream MausBot commits and OpenCode releases. {formatChecked(report?.checkedAt ?? null)}.
          </p>
        </div>
        <div className="direct-actions">
          <button className={anyUpdate ? "primary" : ""} disabled={busy !== null} onClick={() => void checkNow()}>
            <RefreshCw size={13} aria-hidden /> {busy === "check" ? "Checking…" : "Check now"}
          </button>
        </div>
      </header>

      {error && <p className="error" role="alert">{error}</p>}

      {report && (
        <ul className="direct-models">
          <li>
            <div className="direct-model">
              <strong>OpenCode</strong>
              <span className="quiet">
                Kerr pin v{report.opencode.pinnedVersion}
                {" · "}
                {report.opencode.installedVersion ? `Installed v${report.opencode.installedVersion}` : "Not installed locally"}
                {report.opencode.latestVersion ? ` · Latest v${report.opencode.latestVersion}` : ""}
              </span>
              {report.opencode.error ? (
                <span className="direct-tag warn">{report.opencode.error}</span>
              ) : report.opencode.hasUpdate ? (
                <span className="direct-tag warn">Update available</span>
              ) : (
                <span className="direct-tag live"><CheckCircle2 size={11} aria-hidden className="kerr-inline-ico" />Up to date</span>
              )}
            </div>
            <div className="direct-actions">
              {onOpenEngines && (report.opencode.installedBehind || !report.opencode.installedVersion) && (
                <button onClick={onOpenEngines}>
                  {report.opencode.installedVersion ? "Update in Engines" : "Install in Engines"}
                </button>
              )}
              {report.opencode.releaseUrl && (
                <a className="web-source-chip" href={report.opencode.releaseUrl} target="_blank" rel="noreferrer">
                  Release <ExternalLink size={11} aria-hidden />
                </a>
              )}
            </div>
          </li>

          <li>
            <div className="direct-model">
              <strong>MausBot ({report.mausbot.repo})</strong>
              <span className="quiet">
                Synced {report.mausbot.syncedLabel} ({report.mausbot.syncedSha.slice(0, 7)})
                {report.mausbot.latestRelease ? ` · Latest ${report.mausbot.latestRelease}` : ""}
              </span>
              {report.mausbot.error ? (
                <span className="direct-tag warn">{report.mausbot.error}</span>
              ) : report.mausbot.hasUpdate ? (
                <span className="direct-tag warn">{report.mausbot.aheadBy} new {report.mausbot.aheadBy === 1 ? "commit" : "commits"}</span>
              ) : (
                <span className="direct-tag live"><CheckCircle2 size={11} aria-hidden className="kerr-inline-ico" />Up to date</span>
              )}
            </div>
            <div className="direct-actions">
              {report.mausbot.hasUpdate && report.mausbot.latestSha && (
                <button disabled={busy !== null} onClick={() => void markReviewed(report.mausbot.latestSha!)}>
                  {busy === "ack" ? "Saving…" : "Mark reviewed"}
                </button>
              )}
              {report.mausbot.compareUrl && (
                <a className="web-source-chip" href={report.mausbot.compareUrl} target="_blank" rel="noreferrer">
                  Compare <ExternalLink size={11} aria-hidden />
                </a>
              )}
            </div>
          </li>
        </ul>
      )}

      {report && report.mausbot.commits.length > 0 && (
        <details className="kerr-phone-local">
          <summary className="quiet">View {report.mausbot.commits.length} newest MausBot commits</summary>
          <ul>
            {report.mausbot.commits.map((c) => (
              <li key={c.sha}>
                <a href={c.url} target="_blank" rel="noreferrer" className="quiet">{c.message}</a>
                <code>{c.sha.slice(0, 7)}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
