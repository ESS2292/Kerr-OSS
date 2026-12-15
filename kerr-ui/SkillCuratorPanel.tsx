import { useEffect, useMemo, useState } from "react";

type State = "active" | "stale" | "archived";

export interface CuratorEntry {
  name: string;
  description: string;
  state: State;
  pinned: boolean;
  locked: boolean;
  routineReferenced: boolean;
  useCount: number;
  lastUsedAt?: number;
  sha256: string;
}

interface Suggestion { name: string; action: "mark-stale" | "archive" | "restore" | "keep"; reason: string }

const FILTERS: Array<{ id: State | "all"; label: string }> = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "stale", label: "Stale" },
  { id: "archived", label: "Archived" },
];

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof body?.error === "string" ? body.error : `HTTP ${response.status}`);
  return body as T;
}

function age(at?: number): string {
  if (!at) return "never used";
  const days = Math.max(0, Math.floor((Date.now() - at) / 86_400_000));
  return days === 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`;
}

export function SkillCuratorPanel() {
  const [entries, setEntries] = useState<CuratorEntry[] | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [filter, setFilter] = useState<State | "all">("all");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = () => {
    setError("");
    req<{ entries: CuratorEntry[]; suggestions?: Suggestion[] }>("/api/kerr/curator")
      .then((body) => { setEntries(body.entries); setSuggestions(body.suggestions ?? []); })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };
  useEffect(load, []);

  const shown = useMemo(() => (entries ?? []).filter((entry) => filter === "all" || entry.state === filter), [entries, filter]);

  const act = async (name: string, action: string) => {
    setBusy(`${name}:${action}`);
    try {
      await req("/api/kerr/curator/action", { method: "POST", body: JSON.stringify({ name, action }) });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const applySuggestions = async () => {
    setBusy("policy");
    try {
      await req("/api/kerr/curator/action", { method: "POST", body: JSON.stringify({ action: "apply-policy" }) });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const restore = async (name: string) => {
    setBusy(`${name}:restore`);
    try {
      await req("/api/kerr/curator/restore", { method: "POST", body: JSON.stringify({ name }) });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="skill-curator" aria-label="Skill maintenance">
      <div className="curator-head">
        <div>
          <h3>Skill maintenance</h3>
          <p className="quiet small-text">Archive unused skills. Nothing is deleted. Routine-referenced skills stay put.</p>
        </div>
        <div className="curator-filters" role="group" aria-label="Skill state">
          {FILTERS.map((entry) => (
            <button key={entry.id} type="button" className={filter === entry.id ? "on" : ""} aria-pressed={filter === entry.id} onClick={() => setFilter(entry.id)}>
              {entry.label}
            </button>
          ))}
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {suggestions.length > 0 && (
        <div className="row-actions">
          <span className="quiet small-text">
            {suggestions.length} suggested {suggestions.length === 1 ? "change" : "changes"}: {suggestions.map((item) => `${item.name} ${item.action === "archive" ? "archive" : "mark stale"}`).join(", ")}
          </span>
          <button type="button" className="ghost small" disabled={busy === "policy"} onClick={() => void applySuggestions()}>
            {busy === "policy" ? "Applying…" : "Apply suggestions"}
          </button>
        </div>
      )}
      {!entries && !error && <p className="quiet">Reading skills…</p>}
      {entries && shown.length === 0 && <p className="quiet">No skills in this state.</p>}
      <ul className="curator-list">
        {shown.map((entry) => (
          <li key={`${entry.state}:${entry.name}`} className={entry.state}>
            <div className="curator-main">
              <strong>{entry.name}</strong>
              <span className={`curator-state ${entry.state}`}>{entry.state}</span>
              {entry.pinned && <span className="curator-flag">Pinned</span>}
              {entry.locked && <span className="curator-flag">Locked</span>}
              {entry.routineReferenced && <span className="curator-flag">Routine</span>}
              <span className="quiet small-text">{entry.useCount} uses · {age(entry.lastUsedAt)}</span>
            </div>
            <div className="curator-actions">
              {entry.state === "archived" ? (
                <button type="button" className="primary small" disabled={Boolean(busy)} onClick={() => void restore(entry.name)}>
                  {busy === `${entry.name}:restore` ? "Restoring…" : "Restore"}
                </button>
              ) : (
                <>
                  <button type="button" className="ghost small" disabled={Boolean(busy)} onClick={() => void act(entry.name, entry.pinned ? "unpin" : "pin")}>
                    {entry.pinned ? "Unpin" : "Pin"}
                  </button>
                  <button type="button" className="ghost small" disabled={Boolean(busy)} onClick={() => void act(entry.name, entry.locked ? "unlock" : "lock")}>
                    {entry.locked ? "Unlock" : "Lock"}
                  </button>
                  {entry.state === "stale" && <button type="button" className="ghost small" disabled={Boolean(busy)} onClick={() => void act(entry.name, "keep")}>Keep</button>}
                  <button type="button" className="ghost small" disabled={Boolean(busy) || entry.locked || entry.routineReferenced} onClick={() => void act(entry.name, "archive")}>
                    Archive
                  </button>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}