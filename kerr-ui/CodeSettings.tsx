// Code settings, rebuilt from OpenCode's own settings in the Claude Code shape: which models the picker shows, OpenCode's
// MCP servers, plugins and skills for a project, and the separate copies (worktrees) Kerr made, with their size.
import { useEffect, useMemo, useState } from "react";
import { loadModels } from "./client";
import { loadProjects, type Project } from "./org-client";
import type { CatalogModel } from "./switch-preview";
import { orderSections, SECTION_BADGE_LABEL, SECTION_CATEGORY_LABEL, sectionKind } from "./model-sections";
import { Skeleton } from "./EmptyState";
import { useDialog } from "./use-dialog";
import { withTimeout } from "./timeout";

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok && !(body && typeof body === "object" && "reason" in body)) throw new Error(typeof body?.error === "string" ? body.error : `${res.status}`);
  return body as T;
}
export const modelKey = (m: { instanceId: string; model: string }) => `${m.instanceId}::${m.model}`;
export const loadHiddenModels = () => call<{ settings: { hiddenModels?: string[] } }>("/api/kerr/settings").then((r) => r.settings.hiddenModels ?? []);
const saveHiddenModels = (hiddenModels: string[]) => call("/api/kerr/settings", { method: "PATCH", body: JSON.stringify({ hiddenModels }) });

type Section = "models" | "extensions" | "worktrees";
const SECTIONS: { id: Section; label: string; hint: string }[] = [
  { id: "models", label: "Models", hint: "Choose which models appear in the model picker" },
  { id: "extensions", label: "Extensions", hint: "MCP servers, plugins and skills the coding engine loaded for a project" },
  { id: "worktrees", label: "Worktrees", hint: "Separate copies Kerr made for sessions, and the disk they use" },
];

export function CodeSettings({ onClose }: { onClose: () => void }) {
  const [section, setSection] = useState<Section>("models");
  const current = SECTIONS.find((s) => s.id === section)!;
  return (
    <section className="agent-settings code-settings" aria-label="Code settings">
      <nav className="settings-nav" aria-label="Code settings sections">
        <button className="settings-back" onClick={onClose}>‹ Code</button>
        {SECTIONS.map((s) => <button key={s.id} className={s.id === section ? "on" : ""} aria-current={s.id === section ? "page" : undefined} onClick={() => setSection(s.id)}>{s.label}</button>)}
      </nav>
      <div className="settings-page">
        <h2>{current.label}</h2>
        <p className="quiet">{current.hint}</p>
        <div className="settings-body">{section === "models" ? <ModelsPage /> : section === "extensions" ? <ExtensionsPage /> : <WorktreesPage />}</div>
      </div>
    </section>
  );
}

function ModelsPage() {
  const [models, setModels] = useState<CatalogModel[] | null>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    setError(null);
    setModels(null);
    withTimeout(Promise.all([loadModels(), loadHiddenModels()]), 15_000, "Models took too long to load.")
      .then(([m, h]) => {
        if (!live) return;
        setModels(m);
        setHidden(h);
      }, (e: Error) => {
        if (live) setError(e.message);
      });
    return () => { live = false; };
  }, [round]);
  const sections = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const map = new Map<string, CatalogModel[]>();
    for (const m of models ?? []) {
      const kind = sectionKind(m);
      if (!needle || `${m.engine} ${m.label} ${m.model} ${SECTION_BADGE_LABEL[kind]} ${SECTION_CATEGORY_LABEL[kind]}`.toLowerCase().includes(needle)) {
        map.set(m.engine, [...(map.get(m.engine) ?? []), m]);
      }
    }
    return orderSections([...map.entries()]);
  }, [models, query]);
  const toggle = (key: string, show: boolean) => {
    const next = show ? hidden.filter((k) => k !== key) : [...hidden, key];
    setHidden(next); setError(null);
    saveHiddenModels(next).catch((e: Error) => setError(e.message));
  };
  if (error && !models) {
    return (
      <div className="settings-recovery">
        <p className="error" role="alert">{error}</p>
        <button type="button" className="primary small" onClick={() => setRound((n) => n + 1)}>Retry</button>
      </div>
    );
  }
  if (!models) return <Skeleton label="Loading models" lines={5} />;
  return (
    <div className="models-page">
      <input className="roster-search" placeholder="Search models" aria-label="Search models" value={query} onChange={(e) => setQuery(e.target.value)} />
      {error && <p className="error" role="alert">{error}</p>}
      {sections.map((section, index) => {
        const startsCategory = sections[index - 1]?.kind !== section.kind;
        const badgeClass = section.kind === "api" ? "pay-per-use" : section.kind === "subscription" ? "subscription" : "local";
        return (
          <section key={section.key} className="model-group">
            {startsCategory && <p className={`kerr-cat-divider ${section.kind}`}>{SECTION_CATEGORY_LABEL[section.kind]}</p>}
            <h3>
              {section.title}
              <em className={`access ${badgeClass}`}>{SECTION_BADGE_LABEL[section.kind]}</em>
              <span className="quiet"> · {section.models.filter((m) => !hidden.includes(modelKey(m))).length} of {section.models.length} shown</span>
            </h3>
            {section.models.map((m) => {
              const key = modelKey(m);
              const kind = sectionKind(m);
              const rowClass = kind === "api" ? "pay-per-use" : kind === "subscription" ? "subscription" : "local";
              return (
                <label key={key} className="prow model-row">
                  <span className="pl">{m.label}<em className={`access ${rowClass}`}>{SECTION_BADGE_LABEL[kind]}</em></span>
                  <span className="pv"><input type="checkbox" aria-label={`Show ${m.label} (${section.title}) in the picker`} checked={!hidden.includes(key)} onChange={(e) => toggle(key, e.target.checked)} /></span>
                </label>
              );
            })}
          </section>
        );
      })}
      {!sections.length && <p className="quiet">No model matches.</p>}
    </div>
  );
}

type Extensions = { mcp: { name: string; status: string; error?: string }[]; plugins: { id: string; source: string; status: string }[]; skills: { id: string; name: string; description: string }[] };

function ExtensionsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [cwd, setCwd] = useState("");
  const [ext, setExt] = useState<Extensions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { loadProjects([]).then((p) => { setProjects(p); if (p[0]) setCwd(p[0].path); }, (e: Error) => setError(e.message)); }, []);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!cwd) return;
    let gone = false;
    setBusy(true); setError(null); setExt(null);
    // Right after the engine starts, its first answer can come before it has loaded the project (no plugins yet):
    // ask again a few times until it has.
    const ask = async (tries: number): Promise<void> => {
      const got = await call<Extensions>(`/api/kerr/opencode/extensions?cwd=${encodeURIComponent(cwd)}`);
      if (gone) return;
      if (!got.plugins.length && tries > 0) { await new Promise((r) => setTimeout(r, 2500)); return ask(tries - 1); }
      setExt(got);
    };
    ask(6).catch((e: Error) => { if (!gone) setError(e.message); }).finally(() => { if (!gone) setBusy(false); });
    return () => { gone = true; };
  }, [cwd, round]);
  const builtin = ext?.plugins.filter((p) => p.source === "builtin") ?? [];
  const added = ext?.plugins.filter((p) => p.source !== "builtin") ?? [];
  return (
    <div className="ext-page">
      <label className="prow"><span className="pl">Project</span>
        <span className="pv"><select aria-label="Project" value={cwd} onChange={(e) => setCwd(e.target.value)}>{projects.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}</select></span></label>
      {!projects.length && !error && <p className="quiet">Add a project in Code first.</p>}
      {busy && <p className="quiet">Asking the coding engine</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {ext && (
        // Names come from the engine's own data (a skill called OpenCode, its opencode.json file): shown as they are.
        <div data-kerr-source-app>
          <h3>MCP servers</h3>
          {ext.mcp.length ? ext.mcp.map((m) => (
            <div key={m.name} className="prow"><span className="pl mono">{m.name}</span><span className={`pv ext-status ${m.status}`} title={m.error}>{m.status}{m.error ? ` · ${m.error}` : ""}</span></div>
          )) : <p className="quiet">None. Add MCP servers in the project's opencode.json.</p>}
          <h3>Skills</h3>
          {ext.skills.length ? ext.skills.map((k) => <div key={k.id} className="prow skill-row"><span className="pl">{k.name}</span><span className="pv quiet">{k.description}</span></div>) : <p className="quiet">None.</p>}
          <h3>Plugins</h3>
          {added.map((p) => <div key={p.id} className="prow"><span className="pl mono">{p.id}</span><span className={`pv ext-status ${p.status}`}>{p.status}</span></div>)}
          {!added.length && <p className="quiet">No plugins added. The engine's {builtin.length} built-in plugins are below.</p>}
          {builtin.length > 0 && <details className="builtin"><summary>{builtin.length} built-in plugins</summary>{builtin.map((p) => <div key={p.id} className="prow"><span className="pl mono">{p.id}</span><span className={`pv ext-status ${p.status}`}>{p.status}</span></div>)}</details>}
          <p className="quiet">Change these in the project's opencode.json; Kerr shows what the engine loaded. <button className="link" onClick={() => setRound((r) => r + 1)}>Refresh</button></p>
        </div>
      )}
    </div>
  );
}

type Worktree = { path: string; repo: string; branch: string; createdAt: number; exists: boolean; dirty: boolean; bytes: number };
const size = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : b < 1073741824 ? `${(b / 1048576).toFixed(1)} MB` : `${(b / 1073741824).toFixed(2)} GB`);

function WorktreesPage() {
  const [list, setList] = useState<Worktree[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ wt: Worktree; reason?: string } | null>(null);
  useDialog(() => setAsk(null), Boolean(ask));
  const reload = () => call<{ worktrees: Worktree[] }>("/api/kerr/worktrees").then((r) => setList(r.worktrees.sort((a, b) => b.createdAt - a.createdAt)), (e: Error) => setError(e.message));
  useEffect(() => { void reload(); }, []);
  const remove = async (wt: Worktree, force: boolean) => {
    setError(null);
    const out = await call<{ ok: boolean; reason?: string }>("/api/kerr/worktrees", { method: "DELETE", body: JSON.stringify({ path: wt.path, force }) }).catch((e: Error) => ({ ok: false, reason: e.message }));
    if (out.ok) { setAsk(null); await reload(); } else setAsk({ wt, reason: out.reason });
  };
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!list) return <p className="quiet">Loading</p>;
  const total = list.reduce((n, w) => n + w.bytes, 0);
  return (
    <div className="wt-page">
      <p className="quiet">{list.length} {list.length === 1 ? "copy" : "copies"} · {size(total)} on disk. Removing a copy keeps its branch and commits in the repo.</p>
      {list.map((w) => (
        <div key={w.path} className="prow wt-row" title={w.path}>
          <span className="pl"><strong className="mono">{w.branch}</strong><small className="quiet"> {w.repo.split(/[\\/]/).filter(Boolean).pop()} · {new Date(w.createdAt).toLocaleDateString()}</small></span>
          <span className="pv">
            {!w.exists ? <em className="wt-flag">folder gone</em> : w.dirty ? <em className="wt-flag dirty">uncommitted work</em> : null}
            <span className="quiet">{size(w.bytes)}</span>
            <button className="ghost" onClick={() => setAsk({ wt: w })}>Remove…</button>
          </span>
        </div>
      ))}
      {!list.length && <p className="quiet">No copies yet. Sessions started in a separate copy show here.</p>}
      {ask && (
        <div className="scrim" onMouseDown={() => setAsk(null)}>
          <div className="palette sheet" role="alertdialog" aria-modal="true" aria-label={`Remove ${ask.wt.branch}`} onMouseDown={(e) => e.stopPropagation()}>
            <h2>Remove the copy on {ask.wt.branch}?</h2>
            <p className="quiet">{ask.reason ?? (ask.wt.exists ? "Its folder is deleted. The branch and its commits stay in the repo." : "Its folder is already gone; this only clears it from the list.")}</p>
            <div className="sheet-actions">
              <button onClick={() => setAsk(null)}>Cancel</button>
              {ask.reason ? <button className="primary danger-fill" onClick={() => void remove(ask.wt, true)}>Remove anyway</button> : <button className="primary danger-fill" onClick={() => void remove(ask.wt, false)}>Remove</button>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
