import { useEffect, useState } from "react";

interface Node { id: string; question: string; status: "open" | "resolved" }
interface CampaignSourceView {
  id: string;
  url: string;
  title: string;
  version?: string;
  excerpt?: string;
  status?: "active" | "withdrawn" | "changed";
  withdrawnAt?: number;
  withdrawnReason?: string;
}
interface ClaimEvidenceView {
  sourceId: string;
  version?: string;
  location?: string;
  excerpt?: string;
}
interface CampaignFindingView {
  id?: string;
  text: string;
  sourceIds: string[];
  evidence?: ClaimEvidenceView[];
  kind?: "direct" | "inference";
  status?: "supported" | "needs-review" | "unsupported";
  lostSupportReason?: string;
  ownerEdited?: boolean;
  suggestedUpdate?: string;
  previousVersions?: Array<{ text: string; updatedAt: number; reason?: string }>;
}
interface Campaign {
  id: string;
  question: string;
  tree: Node[];
  cycles: number;
  maxCycles: number;
  status: string;
  auto: boolean;
  nextRunAt: number | null;
  intervalMs: number;
  stalledCycles?: number;
  stallReason?: string;
  readingList?: string[];
  boundary?: { mode: "open" | "prefer" | "only"; allowedSources: string[]; scopeVersion: number };
  unansweredByBoundary?: boolean;
  boundaryNotice?: string;
  sources: CampaignSourceView[];
  findings: CampaignFindingView[];
}

async function req<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, { method: body ? "POST" : "GET", ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : `HTTP ${response.status}`);
  return data as T;
}

export function ResearchCampaignPanel() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [question, setQuestion] = useState("");
  const [autoNew, setAutoNew] = useState(false);
  const [intervalMinutes, setIntervalMinutes] = useState("15");
  const [newQuestions, setNewQuestions] = useState("");
  const [finding, setFinding] = useState("");
  const [claimKind, setClaimKind] = useState<"direct" | "inference">("direct");
  const [claimLocation, setClaimLocation] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [sourceTitle, setSourceTitle] = useState("");
  const [sourceVersion, setSourceVersion] = useState("");
  const [boundaryMode, setBoundaryMode] = useState<"open" | "prefer" | "only">("open");
  const [boundarySources, setBoundarySources] = useState("");
  const [error, setError] = useState("");
  const [running, setRunning] = useState("");

  const load = () => {
    req<{ campaigns: Campaign[] }>("/api/kerr/research-campaigns")
      .then((body) => setCampaigns(body.campaigns))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };
  useEffect(load, []);

  const create = async () => {
    if (!question.trim()) return;
    setError("");
    try {
      await req("/api/kerr/research-campaigns", {
        action: "create",
        question: question.trim(),
        auto: autoNew,
        intervalMs: Math.max(1, Number(intervalMinutes) || 15) * 60_000,
      });
      setQuestion("");
      setAutoNew(false);
      load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  const advance = async (id: string, resolve?: string) => {
    setError("");
    const trimmedUrl = sourceUrl.trim();
    const trimmedFinding = finding.trim();
    const trimmedVersion = sourceVersion.trim();
    const trimmedLocation = claimLocation.trim();
    try {
      const sources = trimmedUrl
        ? [{
          url: trimmedUrl,
          title: sourceTitle.trim() || trimmedUrl,
          ...(trimmedVersion ? { version: trimmedVersion } : {}),
        }]
        : [];
      const claims = trimmedFinding
        ? [{
          text: trimmedFinding,
          kind: claimKind,
          ...(trimmedUrl ? {
            sourceUrls: [trimmedUrl],
            evidence: [{
              sourceUrl: trimmedUrl,
              ...(trimmedVersion ? { version: trimmedVersion } : {}),
              ...(trimmedLocation ? { location: trimmedLocation } : {}),
            }],
          } : {}),
        }]
        : undefined;
      await req("/api/kerr/research-campaigns", {
        action: "advance",
        id,
        addQuestions: newQuestions.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
        findings: claims ? [] : (trimmedFinding ? [trimmedFinding] : []),
        ...(claims ? { claims } : {}),
        sources,
        resolvedNodeId: resolve,
      });
      setNewQuestions("");
      setFinding("");
      setClaimLocation("");
      setSourceUrl("");
      setSourceTitle("");
      setSourceVersion("");
      load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  const withdrawSource = async (campaignId: string, sourceId: string) => {
    setError("");
    try {
      await req("/api/kerr/research-campaigns", {
        action: "withdraw-source",
        id: campaignId,
        sourceId,
        reason: "Withdrawn by reviewer",
      });
      load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  const saveBoundary = async (campaignId: string) => {
    setError("");
    try {
      await req("/api/kerr/research-campaigns", {
        action: "set-boundary",
        id: campaignId,
        mode: boundaryMode,
        allowedSources: boundarySources.split(",").map((s) => s.trim()).filter(Boolean),
      });
      load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  const runCycle = async (id: string) => {
    setError("");
    setRunning(id);
    try {
      await req("/api/kerr/research-campaigns", { action: "run", id });
      load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setRunning(""); }
  };

  const toggleAuto = async (campaign: Campaign) => {
    setError("");
    try {
      await req("/api/kerr/research-campaigns", {
        action: "auto",
        id: campaign.id,
        auto: !campaign.auto,
        intervalMs: campaign.intervalMs,
      });
      load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  const exportCampaign = async (id: string) => {
    setError("");
    try {
      const body = await req<{ markdown: string }>("/api/kerr/research-campaigns", { action: "export", id });
      const blob = new Blob([body.markdown], { type: "text/markdown" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${id}.md`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  return (
    <section className="research-campaign" aria-label="Research campaigns">
      <div className="campaign-create">
        <input value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Research question" aria-label="Research question" />
        <label className="inline"><input type="checkbox" checked={autoNew} onChange={(event) => setAutoNew(event.target.checked)} /> Auto</label>
        <input aria-label="Auto interval minutes" value={intervalMinutes} onChange={(event) => setIntervalMinutes(event.target.value)} placeholder="Minutes" />
        <button type="button" className="primary small" disabled={!question.trim()} onClick={() => void create()}>New campaign</button>
      </div>
      {error && <p className="error">{error}</p>}
      {campaigns.map((campaign) => {
        const readingListIds = new Set(campaign.readingList ?? []);
        const readingListSources = campaign.sources.filter((src) => readingListIds.has(src.id) && src.status !== "withdrawn");
        return (
          <article key={campaign.id} className="campaign-card" data-testid={`campaign-card-${campaign.id}`}>
            <header>
              <div>
                <strong>{campaign.question}</strong>
                <span className="quiet small-text">
                  {" "}· Cycle {campaign.cycles}/{campaign.maxCycles} · {campaign.status}
                  {campaign.auto && campaign.nextRunAt ? ` · next ${new Date(campaign.nextRunAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}
                </span>
              </div>
              <div className="row-actions">
                <button type="button" className="primary small" disabled={running === campaign.id} onClick={() => void runCycle(campaign.id)}>
                  {running === campaign.id ? "Researching…" : "Run research"}
                </button>
                <button type="button" className="ghost small" disabled={campaign.status === "done" && !campaign.auto} onClick={() => void toggleAuto(campaign)}>
                  {campaign.auto ? "Pause auto" : "Auto research"}
                </button>
                <button type="button" className="ghost small" onClick={() => void exportCampaign(campaign.id)}>Export</button>
              </div>
            </header>
            {campaign.status === "stalled" && campaign.stallReason && (
              <p className="campaign-stall-banner" data-testid="campaign-stall-reason">{campaign.stallReason}</p>
            )}
            {campaign.boundaryNotice && (
              <p className="campaign-stall-banner" data-testid="campaign-boundary-notice">{campaign.boundaryNotice}</p>
            )}
            <div className="row-fields">
              <select aria-label="Source boundary mode" value={boundaryMode} onChange={(e) => setBoundaryMode(e.target.value as "open" | "prefer" | "only")}>
                <option value="open">Open web & sources</option>
                <option value="prefer">Prefer these sources</option>
                <option value="only">Only these sources</option>
              </select>
              <input value={boundarySources} onChange={(e) => setBoundarySources(e.target.value)} placeholder="Allowed domains or files (comma separated)" aria-label="Allowed sources" />
              <button type="button" className="ghost small" onClick={() => void saveBoundary(campaign.id)}>
                Save scope{campaign.boundary ? ` (v${campaign.boundary.scopeVersion + 1})` : ""}
              </button>
            </div>
            <div className="campaign-grid">
              <div>
                <h4>Question tree</h4>
                <ul>
                  {campaign.tree.map((node) => (
                    <li key={node.id}>
                      <span className={node.status === "resolved" ? "done" : ""}>{node.question}</span>
                      {node.status === "open" && <button type="button" className="link small" onClick={() => void advance(campaign.id, node.id)}>Resolve</button>}
                    </li>
                  ))}
                  {campaign.tree.length === 0 && <li className="quiet">No subquestions yet.</li>}
                </ul>
              </div>
              <div>
                <h4>Live findings</h4>
                <ul className="campaign-findings-list">
                  {campaign.findings.map((item, index) => (
                    <li key={item.id ?? index} className={item.status === "unsupported" ? "finding-unsupported" : ""}>
                      <div className="finding-line">
                        {item.kind && (
                          <span className={`claim-tag claim-${item.kind}`}>
                            {item.kind === "direct" ? "Direct" : "Inference"}
                          </span>
                        )}
                        {item.status === "unsupported" && (
                          <span className="claim-tag claim-unsupported">Needs fresh source</span>
                        )}
                        {item.status === "needs-review" && (
                          <span className="claim-tag claim-review">Needs review</span>
                        )}
                        {item.ownerEdited && (
                          <span className="claim-tag claim-direct">Owner edited</span>
                        )}
                        <span>{item.text}</span>
                        {item.sourceIds.length > 0 && (
                          <span className="quiet small-text"> [{item.sourceIds.join(", ")}]</span>
                        )}
                        {item.previousVersions && item.previousVersions.length > 0 && (
                          <span className="quiet small-text"> · {item.previousVersions.length} prior version(s)</span>
                        )}
                      </div>
                      {item.evidence && item.evidence.some((ev) => ev.version || ev.location || ev.excerpt) && (
                        <div className="quiet small-text finding-evidence">
                          {item.evidence.map((ev, evIdx) => (
                            <span key={`${ev.sourceId}-${evIdx}`}>
                              {[ev.sourceId, ev.version, ev.location].filter(Boolean).join(" ")}
                              {ev.excerpt ? `: "${ev.excerpt}"` : ""}
                            </span>
                          ))}
                        </div>
                      )}
                      {item.lostSupportReason && (
                        <div className="finding-lost-reason small-text">{item.lostSupportReason}</div>
                      )}
                    </li>
                  ))}
                  {campaign.findings.length === 0 && <li className="quiet">No findings yet.</li>}
                </ul>
                <div className="campaign-sources">
                  {campaign.sources.length === 0 && <p className="quiet small-text">No sources yet.</p>}
                  {campaign.sources.map((source) => (
                    <div key={source.id} className={`campaign-source-row ${source.status === "withdrawn" ? "withdrawn" : ""}`}>
                      <span className="small-text">
                        [{source.id}] {source.title}
                        {source.version ? ` (${source.version})` : ""}
                      </span>
                      {source.status === "withdrawn" ? (
                        <span className="claim-tag claim-unsupported">Withdrawn</span>
                      ) : (
                        <button
                          type="button"
                          className="link small"
                          onClick={() => void withdrawSource(campaign.id, source.id)}
                        >
                          Withdraw
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                {readingListSources.length > 0 && (
                  <p className="quiet small-text">
                    Reading list (unmatched): {readingListSources.map((src) => `[${src.id}] ${src.title}`).join(" · ")}
                  </p>
                )}
              </div>
            </div>
            <div className="campaign-inputs">
              <textarea rows={2} value={newQuestions} onChange={(event) => setNewQuestions(event.target.value)} placeholder="New subquestions, one per line" aria-label="New subquestions" />
              <div className="row-fields">
                <input value={finding} onChange={(event) => setFinding(event.target.value)} placeholder="Claim or finding (optional [W1] citation)" aria-label="Finding" />
                <select aria-label="Claim kind" value={claimKind} onChange={(event) => setClaimKind(event.target.value as "direct" | "inference")}>
                  <option value="direct">Direct claim</option>
                  <option value="inference">Inference</option>
                </select>
                <input value={claimLocation} onChange={(event) => setClaimLocation(event.target.value)} placeholder="Page / row (optional)" aria-label="Claim location" />
              </div>
              <div className="row-fields">
                <input value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} placeholder="Source URL" aria-label="Source URL" />
                <input value={sourceTitle} onChange={(event) => setSourceTitle(event.target.value)} placeholder="Source title" aria-label="Source title" />
                <input value={sourceVersion} onChange={(event) => setSourceVersion(event.target.value)} placeholder="Version (e.g. v1)" aria-label="Source version" />
              </div>
              <button type="button" className="primary small" onClick={() => void advance(campaign.id)}>Advance cycle</button>
            </div>
          </article>
        );
      })}
    </section>
  );
}
