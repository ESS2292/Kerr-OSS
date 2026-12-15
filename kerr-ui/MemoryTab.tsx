// Tier 3 UI for local akitaonrails/ai-memory inside Kerr's Work panel:
// Live status, Tier 1/2 toggles, wiki search + page reader, cross-agent handoffs, and 1-click Consolidate / Lint.
import { useEffect, useState } from "react";
import {
  acceptMemoryHandoff,
  consolidateMemory,
  lintMemory,
  loadMemoryStatus,
  queryMemory,
  readMemoryPage,
  saveMemoryPage,
  updateMemorySettings,
  type MemoryQueryHit,
  type MemoryStatus,
} from "./ai-memory-client";
import { toast } from "./Toasts";
import { LearningReviewSection } from "./adoption-panels";
import type { Profile } from "./client";
import {
  addSuggestion,
  approveSuggestion,
  decideSuggestion,
  parseSuggestions,
  pendingSuggestions,
  type MemorySuggestion,
} from "./team-memory";

const TEAM_MEMORY_KEY = "kerr.teamMemorySuggestions";

function readSuggestions(): MemorySuggestion[] {
  try {
    return parseSuggestions(localStorage.getItem(TEAM_MEMORY_KEY) ?? "[]");
  } catch {
    return [];
  }
}

/** Suggestions stay local until a person approves them; approval is the only path into shared ai-memory. */
export function TeamMemoryPanel({
  suggestions,
  busyId,
  onAdd,
  onApprove,
  onReject,
}: {
  suggestions: MemorySuggestion[];
  busyId: string | null;
  onAdd: (title: string) => void;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const pending = pendingSuggestions(suggestions);
  const approved = suggestions.filter((s) => s.status === "approved").sort((a, b) => b.createdAt - a.createdAt);
  const rejected = suggestions.filter((s) => s.status === "rejected").sort((a, b) => b.createdAt - a.createdAt);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const title = draft.trim();
    if (!title) return;
    onAdd(title);
    setDraft("");
  };
  return (
    <section className="memory-section team-memory" aria-label="Team memory">
      <h4>Team memory</h4>
      <p className="quiet">Approved decisions reach every agent. Nothing is shared without your approval.</p>
      <form className="team-memory-form" onSubmit={submit}>
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="A decision every agent should follow"
          aria-label="Suggest team memory"
          maxLength={240}
        />
        <button type="submit" className="ghost small" disabled={!draft.trim()}>Suggest</button>
      </form>
      {!suggestions.length && <p className="quiet">No team suggestions yet.</p>}
      {pending.length > 0 && (
        <div className="memory-group">
          <h5>Waiting for approval <span className="quiet">{pending.length}</span></h5>
          <ul className="team-memory-list">
            {pending.map((suggestion) => (
              <li key={suggestion.id}>
                <div className="team-memory-copy">
                  <strong>{suggestion.title}</strong>
                  {suggestion.body !== suggestion.title && <p>{suggestion.body}</p>}
                </div>
                <div className="team-memory-actions">
                  <button
                    type="button"
                    className="primary small"
                    aria-label={`Approve ${suggestion.title}`}
                    disabled={busyId !== null}
                    onClick={() => onApprove(suggestion.id)}
                  >
                    {busyId === suggestion.id ? "Saving…" : "Approve"}
                  </button>
                  <button
                    type="button"
                    className="ghost small"
                    aria-label={`Reject ${suggestion.title}`}
                    disabled={busyId !== null}
                    onClick={() => onReject(suggestion.id)}
                  >
                    Reject
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {approved.length > 0 && (
        <div className="memory-group">
          <h5>Shared with every agent <span className="quiet">{approved.length}</span></h5>
          <ul className="team-memory-list">
            {approved.map((suggestion) => (
              <li key={suggestion.id}>
                <div className="team-memory-copy">
                  <strong>{suggestion.title}</strong>
                  {suggestion.body !== suggestion.title && <p>{suggestion.body}</p>}
                </div>
                <span className="memory-state saved">Saved</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {rejected.length > 0 && (
        <div className="memory-group">
          <h5>Rejected <span className="quiet">{rejected.length}</span></h5>
          <ul className="team-memory-list">
            {rejected.map((suggestion) => (
              <li key={suggestion.id}>
                <div className="team-memory-copy"><strong>{suggestion.title}</strong></div>
                <span className="memory-state">Rejected</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

export function MemoryTab({ defaultCwd, profiles = [] }: { defaultCwd: string | null; profiles?: Profile[] }) {
  const [status, setStatus] = useState<MemoryStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<MemoryQueryHit[] | null>(null);
  const [page, setPage] = useState<{ path: string; title: string; body: string } | null>(null);
  const [actionBusy, setActionBusy] = useState<"consolidate" | "lint" | null>(null);
  const [actionNote, setActionNote] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<MemorySuggestion[]>(readSuggestions);
  const [memoryBusy, setMemoryBusy] = useState<string | null>(null);

  const refresh = async () => {
    setLoading(true);
    try {
      setStatus(await loadMemoryStatus());
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void refresh(); }, []);

  useEffect(() => {
    try { localStorage.setItem(TEAM_MEMORY_KEY, JSON.stringify(suggestions)); } catch { /* this window only */ }
  }, [suggestions]);

  const toggle = async (patch: Partial<MemoryStatus["settings"]>) => {
    setSaving(true);
    try {
      const next = await updateMemorySettings(patch);
      setStatus(next);
      if (next.mountWarning) toast(next.mountWarning, { tone: "error" });
      else toast("Memory settings updated");
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  const runSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = query.trim();
    if (!q) { setHits(null); return; }
    setSearching(true);
    try {
      const res = await queryMemory(q);
      if (!res.ok) toast(res.error ?? "Search failed", { tone: "error" });
      setHits(res.hits);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), { tone: "error" });
    } finally {
      setSearching(false);
    }
  };

  const openPage = async (path: string) => {
    try {
      const res = await readMemoryPage(path);
      if (!res.ok) { toast(res.error ?? "Could not open page", { tone: "error" }); return; }
      setPage({ path, title: res.title, body: res.body });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    }
  };

  const addTeamMemory = (title: string) => {
    const now = Date.now();
    setSuggestions((list) => addSuggestion(list, { id: `team-${now.toString(36)}`, title, body: title, createdAt: now }));
  };

  const rejectTeamMemory = (id: string) => {
    setSuggestions((list) => decideSuggestion(list, id, "rejected"));
  };

  const approveTeamMemory = async (id: string) => {
    setMemoryBusy(id);
    const result = await approveSuggestion(suggestions, id, (input) => saveMemoryPage({
      ...input,
      mode: "team-memory",
      tags: ["team-memory", "approved"],
    }));
    setSuggestions(result.suggestions);
    setMemoryBusy(null);
    if (!result.saved) {
      toast(result.error ?? "Could not save team memory", { tone: "error" });
      return;
    }
    toast("Team memory approved");
    void refresh();
  };

  const accept = async (id: string) => {
    try {
      const res = await acceptMemoryHandoff(id, defaultCwd);
      if (!res.ok) { toast(res.error ?? "Could not accept handoff", { tone: "error" }); return; }
      toast("Handoff accepted");
      void refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    }
  };

  const runAction = async (kind: "consolidate" | "lint") => {
    setActionBusy(kind);
    setActionNote(null);
    try {
      const res = kind === "consolidate" ? await consolidateMemory() : await lintMemory();
      if (!res.ok) {
        setActionNote(res.error ?? `${kind} failed`);
        toast(res.error ?? `${kind} failed`, { tone: "error" });
      } else {
        setActionNote(res.summary);
        toast(kind === "consolidate" ? "Wiki consolidated" : "Wiki lint finished");
        void refresh();
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setActionNote(msg);
      toast(msg, { tone: "error" });
    } finally {
      setActionBusy(null);
    }
  };

  if (loading && !status) return <div className="memory-tab"><p className="quiet">Checking local ai-memory…</p></div>;

  return (
    <div className="memory-tab">
      <div className="memory-head">
        <div className="memory-status">
          <span className={`mem-dot ${status?.running ? "on" : status?.installed ? "warn" : "off"}`} aria-hidden />
          <div>
            <strong>
              {status?.running ? "Connected to ai-memory" : status?.installed ? "ai-memory installed (server offline)" : "ai-memory not detected"}
            </strong>
            <p className="quiet">
              {status?.dataDir ? status.dataDir : "Install akitaonrails/ai-memory locally to share a persistent Markdown wiki across Claude, Copilot, Kiro, and Gemini."}
            </p>
          </div>
        </div>
        <button type="button" className="ghost small" disabled={loading} onClick={() => void refresh()}>
          {loading ? "Checking…" : "Refresh"}
        </button>
      </div>

      {status?.counts && (
        <div className="memory-stats">
          <div className="mem-stat"><b>{status.counts.pagesLatest}</b><span>Wiki pages</span></div>
          <div className="mem-stat"><b>{status.counts.observations}</b><span>Observations</span></div>
          <div className="mem-stat"><b>{status.counts.sessions}</b><span>Sessions</span></div>
          <div className="mem-stat"><b>{status.handoffs.length}</b><span>Open handoffs</span></div>
        </div>
      )}

      {status && (
        <section className="memory-section">
          <h4>Sharing & hooks</h4>
          <label className="memory-toggle">
            <input type="checkbox" disabled={saving || !status.installed} checked={status.settings.mcpEnabled && status.mcpEnabledInConfig}
              onChange={(e) => void toggle({ mcpEnabled: e.target.checked })} />
            <span>
              <b>Share ai-memory MCP with Kerr agents</b>
              <small className="quiet">Mounts the zero-secret local <code>ai-memory mcp-bridge</code> across Claude, Copilot, Kiro, Gemini, and Chats.</small>
            </span>
          </label>
          <label className="memory-toggle">
            <input type="checkbox" disabled={saving || !status.installed} checked={status.settings.autoBriefing}
              onChange={(e) => void toggle({ autoBriefing: e.target.checked })} />
            <span>
              <b>Auto-brief new project sessions</b>
              <small className="quiet">Pre-loads compact project wiki context on turn 1 (fails open if offline).</small>
            </span>
          </label>
          <label className="memory-toggle">
            <input type="checkbox" disabled={saving || !status.installed} checked={status.settings.autoHandoff}
              onChange={(e) => void toggle({ autoHandoff: e.target.checked })} />
            <span>
              <b>Structured handoffs on engine switch</b>
              <small className="quiet">Records a durable ai-memory handoff whenever you switch engines mid-session.</small>
            </span>
          </label>
        </section>
      )}

      {status?.running && (
        <>
          <TeamMemoryPanel
            suggestions={suggestions}
            busyId={memoryBusy}
            onAdd={addTeamMemory}
            onApprove={(id) => void approveTeamMemory(id)}
            onReject={rejectTeamMemory}
          />

          <LearningReviewSection profiles={profiles} />

          <section className="memory-section">
            <h4>Search wiki</h4>
            <form className="memory-search" onSubmit={(e) => void runSearch(e)}>
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search pages, decisions, pitfalls…" aria-label="Search shared memory wiki" />
              <button type="submit" className="ghost small" disabled={searching || !query.trim()}>{searching ? "Searching…" : "Search"}</button>
              {hits !== null && <button type="button" className="link" onClick={() => { setQuery(""); setHits(null); }}>Clear</button>}
            </form>
            {hits !== null && (
              <ul className="memory-list">
                {hits.length === 0 ? <li className="quiet">No matching wiki pages.</li> : hits.map((h) => (
                  <li key={h.path}>
                    <button type="button" className="memory-row" onClick={() => void openPage(h.path)}>
                      <strong>{h.title}</strong>
                      <span className="quiet">{h.path}</span>
                      {h.excerpt && <p>{h.excerpt}</p>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {page && (
            <section className="memory-reader" aria-label={page.title}>
              <header>
                <div><strong>{page.title}</strong> <span className="quiet mono">{page.path}</span></div>
                <button type="button" className="toast-x" aria-label="Close page" onClick={() => setPage(null)}>×</button>
              </header>
              <pre>{page.body}</pre>
            </section>
          )}

          {status.handoffs.length > 0 && (
            <section className="memory-section">
              <h4>Pending cross-agent handoffs</h4>
              <ul className="memory-list">
                {status.handoffs.map((h) => (
                  <li key={h.id} className="memory-handoff">
                    <div>
                      <strong>{h.fromAgent}</strong>
                      <p>{h.summary}</p>
                    </div>
                    <button type="button" className="ghost small" onClick={() => void accept(h.id)}>Accept</button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {status.recentPages.length > 0 && (
            <section className="memory-section">
              <h4>Recent wiki pages</h4>
              <ul className="memory-list">
                {status.recentPages.map((p) => (
                  <li key={p.path}>
                    <button type="button" className="memory-row compact" onClick={() => void openPage(p.path)}>
                      <strong>{p.title}</strong>
                      <span className="quiet mono">{p.path}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="memory-actions">
            <button type="button" className="ghost small" disabled={actionBusy !== null} onClick={() => void runAction("consolidate")}>
              {actionBusy === "consolidate" ? "Consolidating…" : "Consolidate wiki"}
            </button>
            <button type="button" className="ghost small" disabled={actionBusy !== null} onClick={() => void runAction("lint")}>
              {actionBusy === "lint" ? "Linting…" : "Lint wiki"}
            </button>
            <span className="quiet">Kerr's per-agent MEMORY.md stays untouched alongside ai-memory.</span>
          </section>
          {actionNote && <p className="quiet memory-note">{actionNote}</p>}
        </>
      )}
    </div>
  );
}
