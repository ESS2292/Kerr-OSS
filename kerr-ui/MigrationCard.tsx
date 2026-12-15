import { useEffect, useState } from "react";
import { importMigrationAgents, readMigration, scanMigration } from "./migration-client";
import type { MigrationCandidate } from "./migration-plan";

export function MigrationCard() {
  const [candidates, setCandidates] = useState<MigrationCandidate[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    scanMigration().then(
      (found) => {
        if (!live) return;
        setCandidates(found);
        setSelected(new Set(found.filter((c) => c.kind === "memory").map((c) => c.id)));
      },
      (error: Error) => { if (live) setNote(error.message); },
    );
    return () => { live = false; };
  }, []);

  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const run = async () => {
    if (!candidates) return;
    setBusy(true);
    setNote(null);
    try {
      const chosen = await readMigration([...selected]);
      const out = await importMigrationAgents(chosen);
      const parts = [`Imported ${out.imported.length} ${out.imported.length === 1 ? "agent" : "agents"}`];
      if (out.failed.length) parts.push(`${out.failed.length} failed`);
      setNote(parts.join(" · "));
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  if (!candidates) return <p className="quiet">{note ?? "Looking for other harnesses…"}</p>;
  if (!candidates.length) return <p className="quiet">No Claude Code, Codex, Cursor, OpenCode, Windsurf or Continue files found.</p>;
  const importable = candidates.filter((c) => c.kind === "memory");
  return (
    <div className="migration-card">
      <p className="quiet">Bring your prompts and rules into Kerr as agents. Config files are listed but never read, so keys and tokens stay out.</p>
      <ul className="migration-list">
        {candidates.map((c) => (
          <li key={c.id} className={c.kind === "config" ? "config" : ""}>
            <label>
              <input type="checkbox" disabled={c.kind === "config"} checked={selected.has(c.id)} onChange={() => toggle(c.id)} />
              <span>
                <strong>{c.harness} · {c.title}</strong>
                <small className="quiet">{c.kind === "config" ? "Config listed only — not imported" : c.path}</small>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {note && <p className="quiet" role="status">{note}</p>}
      <button type="button" className="primary small" disabled={busy || selected.size === 0} onClick={() => void run()}>
        {busy ? "Importing…" : `Import ${selected.size} ${selected.size === 1 ? "agent" : "agents"}`}
      </button>
      <span className="quiet"> {importable.length} importable {importable.length === 1 ? "file" : "files"}</span>
    </div>
  );
}
