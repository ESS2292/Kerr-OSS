// Files, as in the Claude Code desktop app: the session folder's tree beside the chat, and a file view that opens over the
// workspace with line numbers and a quick editor. Ctrl+Alt+P opens a file by name; a path in the transcript opens it too.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fileMatches } from "./composer-logic";
import { projectFiles } from "./client";
import { useKerr } from "./client";
import { cursorsIn, useCursors } from "./cursors";
import { locateEdit } from "./features";
import { signatureColor } from "./model-signature";

type Entry = { name: string; path: string; kind: "dir" | "file"; size?: number };

function extBadge(name: string): { label: string; tone: string } | null {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  if (ext === "tsx" || ext === "ts" || ext === "jsx" || ext === "js" || ext === "mjs" || ext === "cjs") return { label: ext.toUpperCase(), tone: "code" };
  if (ext === "css" || ext === "scss" || ext === "html" || ext === "svg") return { label: ext.toUpperCase(), tone: "style" };
  if (ext === "json" || ext === "yaml" || ext === "yml" || ext === "toml" || ext === "env") return { label: ext.toUpperCase(), tone: "data" };
  if (ext === "md" || ext === "mdx" || ext === "txt") return { label: ext.toUpperCase(), tone: "doc" };
  if (ext === "sh" || ext === "ps1" || ext === "py" || ext === "rs" || ext === "go") return { label: ext.toUpperCase(), tone: "script" };
  return { label: ext.slice(0, 4).toUpperCase(), tone: "other" };
}

async function call<T>(path: string, init?: RequestInit, timeoutMs = 20_000): Promise<T> {
  const ctrl = new AbortController();
  const outer = init?.signal;
  const onOuter = () => ctrl.abort(outer?.reason);
  if (outer) {
    if (outer.aborted) ctrl.abort(outer.reason);
    else outer.addEventListener("abort", onOuter, { once: true });
  }
  const timer = timeoutMs > 0 ? setTimeout(() => ctrl.abort(), timeoutMs) : undefined;
  try {
    const res = await fetch(path, { ...init, signal: ctrl.signal, headers: { "content-type": "application/json", ...init?.headers } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(typeof body?.error === "string" ? body.error : `${res.status}`), { status: res.status });
    return body as T;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (outer) outer.removeEventListener("abort", onOuter);
  }
}
const listDir = (cwd: string, dir: string, signal?: AbortSignal) => call<{ entries: Entry[] }>(`/api/kerr/files?cwd=${encodeURIComponent(cwd)}&dir=${encodeURIComponent(dir)}`, { signal }).then((r) => r.entries);
const readFile = (cwd: string, path: string, signal?: AbortSignal) => call<{ text: string }>(`/api/kerr/files/read?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(path)}`, { signal }).then((r) => r.text);
const saveFile = (cwd: string, path: string, text: string, base: string) => call("/api/kerr/files/write", { method: "PUT", body: JSON.stringify({ cwd, path, text, base }) });

/** Opens a file from anywhere in the workspace (a transcript path, quick open). */
export const OPEN_FILE_EVENT = "kerr:open-file";
export function requestOpenFile(path: string) { window.dispatchEvent(new CustomEvent(OPEN_FILE_EVENT, { detail: path })); }

export function FilesTree({ cwd, onOpen, current }: { cwd: string; onOpen: (path: string) => void; current: string | null }) {
  const [dirs, setDirs] = useState<Record<string, Entry[] | "loading" | string>>({});
  const [open, setOpen] = useState<Set<string>>(new Set([""]));
  const genRef = useRef(0);
  const ctrlRef = useRef<AbortController | null>(null);
  const load = useCallback((dir: string) => {
    const gen = genRef.current;
    const signal = ctrlRef.current?.signal;
    setDirs((d) => ({ ...d, [dir]: "loading" }));
    listDir(cwd, dir, signal).then(
      (entries) => { if (gen === genRef.current) setDirs((d) => ({ ...d, [dir]: entries })); },
      (e: Error) => { if (gen === genRef.current && !signal?.aborted) setDirs((d) => ({ ...d, [dir]: e.message })); },
    );
  }, [cwd]);
  // Opens with the current file's folders expanded, so the file is visible in the tree.
  useEffect(() => {
    ctrlRef.current?.abort();
    ctrlRef.current = new AbortController();
    genRef.current++;
    const parts = (current ?? "").split("/").slice(0, -1);
    const ancestors = ["", ...parts.map((_, i) => parts.slice(0, i + 1).join("/"))];
    setDirs({}); setOpen(new Set(ancestors)); ancestors.forEach(load);
    return () => { ctrlRef.current?.abort(); };
  }, [cwd, load]); // eslint-disable-line react-hooks/exhaustive-deps -- only when the folder changes
  const toggle = (dir: string) => setOpen((o) => {
    const next = new Set(o);
    if (next.has(dir)) next.delete(dir); else { next.add(dir); if (!dirs[dir] || typeof dirs[dir] === "string") load(dir); }
    return next;
  });
  const render = (dir: string, depth: number): React.ReactNode => {
    const got = dirs[dir];
    if (got === undefined || got === "loading") return <li className="quiet tree-note" style={{ paddingLeft: 12 + depth * 14 }}>Loading</li>;
    if (typeof got === "string") return <li className="error tree-note" style={{ paddingLeft: 12 + depth * 14 }}>{got}</li>;
    if (!got.length) return <li className="quiet tree-note" style={{ paddingLeft: 12 + depth * 14 }}>Empty</li>;
    return got.map((e) => {
      const badge = e.kind === "file" ? extBadge(e.name) : null;
      return (
      <li key={e.path}>
        <button className={`tree-row ${e.kind}${current === e.path ? " on" : ""}`} style={{ paddingLeft: 10 + depth * 14 }} title={e.path}
          aria-expanded={e.kind === "dir" ? open.has(e.path) : undefined} onClick={() => (e.kind === "dir" ? toggle(e.path) : onOpen(e.path))}>
          <span className="tree-icon" aria-hidden>{e.kind === "dir" ? (open.has(e.path) ? "▾" : "▸") : ""}</span>
          {badge && <em className={`ext-badge ${badge.tone}`}>{badge.label}</em>}
          <span className="tree-name">{e.name}</span>
        </button>
        {e.kind === "dir" && open.has(e.path) && <ul className="tree-sub">{render(e.path, depth + 1)}</ul>}
      </li>
      );
    });
  };
  return <ul className="files-tree" aria-label="Files">{render("", 0)}</ul>;
}

export function FileView({ cwd, path, onClose, onPick }: { cwd: string; path: string; onClose: () => void; onPick: (path: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const reload = useCallback(() => {
    abortRef.current?.abort();
    const seq = ++seqRef.current;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setText(null); setError(null); setDraft(null);
    readFile(cwd, path, ctrl.signal).then(
      (next) => { if (seq === seqRef.current && !ctrl.signal.aborted) setText(next); },
      (e: Error) => { if (seq === seqRef.current && !ctrl.signal.aborted) setError(e.message); },
    );
  }, [cwd, path]);
  useEffect(() => {
    reload(); setNote(null);
    return () => { abortRef.current?.abort(); };
  }, [reload]);
  const lines = useMemo(() => (text ?? "").split("\n"), [text]);
  // Agent cursors: a working agent's edit in this file shows as its coloured, named marker on those lines.
  const all = useCursors();
  const sessions = useKerr((s) => s.sessions);
  const profiles = useKerr((s) => s.profiles);
  const here = useMemo(() => cursorsIn(all, sessions, cwd, path), [all, sessions, cwd, path]);
  const marks = useMemo(() => {
    const out = new Map<number, { name: string; color: string; first: boolean }>();
    if (text === null || !here.length) return out;
    const profileById = new Map(profiles.map((p) => [p.id, p]));
    const sessionById = new Map(sessions.map((s) => [s.threadId, s]));
    for (const c of here) {
      const at = locateEdit(text, c.input);
      if (!at) continue;
      const profile = profileById.get(c.profileId);
      const color = signatureColor(sessionById.get(c.threadId)?.model?.model ?? profile?.model ?? "", 62);
      for (let n = at.start; n <= at.end; n++) out.set(n, { name: profile?.name ?? "Agent", color, first: n === at.start });
    }
    return out;
  }, [here, text, profiles, sessions]);
  // The agent is writing this file: read it again shortly after each of its steps, unless you are editing.
  const stamp = here.map((c) => c.at).join();
  useEffect(() => {
    if (!stamp || draft !== null) return;
    const t = window.setTimeout(() => readFile(cwd, path).then(setText, () => undefined), 2500);
    return () => window.clearTimeout(t);
  }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    if (draft === null || text === null) return;
    setSaving(true); setNote(null);
    try { await saveFile(cwd, path, draft, text); setText(draft); setDraft(null); setNote("Saved"); }
    catch (e) { setNote((e as { status?: number }).status === 409 ? "The file changed on disk since you opened it. Reload to see it; your edit is still here." : (e as Error).message); }
    finally { setSaving(false); }
  };
  return (
    <div className="file-full" role="dialog" aria-label={`File ${path}`} onKeyDown={(e) => {
      if (e.key === "Escape" && draft === null) onClose();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && draft !== null) { e.preventDefault(); void save(); }
    }}>
      <div className="file-side">
        <p className="file-side-head">{cwd.split(/[\\/]/).filter(Boolean).pop()}</p>
        <FilesTree cwd={cwd} onOpen={onPick} current={path} />
      </div>
      <div className="file-main">
        <div className="file-head">
          <span className="mono file-path file-crumbs" title={path}>
            {path.split(/[\\/]/).filter(Boolean).map((seg, i, arr) => (
              <span key={i} className={i === arr.length - 1 ? "file-crumb-leaf" : "file-crumb-dir"}>
                {i > 0 && <i className="file-crumb-sep" aria-hidden>›</i>}
                {seg}
              </span>
            ))}
          </span>
          {text !== null && <span className="file-lines-pill">{lines.length} lines</span>}
          {note && <span className="quiet">{note}</span>}
          {draft === null ? (
            <>
              {text !== null && <button className="ghost" onClick={() => { void navigator.clipboard?.writeText(text).then(() => setNote("Copied")); }}>Copy</button>}
              <button className="ghost" onClick={reload}>Reload</button>
              <button className="ghost" disabled={text === null} onClick={() => setDraft(text)}>Edit</button>
            </>
          ) : (
            <>
              <button className="ghost" onClick={() => setDraft(null)}>Cancel</button>
              <button className="primary" disabled={saving || draft === text} onClick={() => void save()}>{saving ? "Saving" : "Save"}</button>
            </>
          )}
          <button className="panel-close" aria-label="Close file" onClick={onClose}>×</button>
        </div>
        {error ? <p className="error file-error">{error}</p> : text === null ? <p className="quiet file-error">Opening</p> : draft !== null ? (
          <textarea className="file-edit mono" aria-label={`Edit ${path}`} spellCheck={false} autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} />
        ) : (
          <pre className="file-code mono" aria-label={`Contents of ${path}`}>{lines.map((l, i) => {
            const m = marks.get(i + 1);
            return (
              <div key={i} className={`code-line${m ? " agent-line" : ""}`} style={m ? ({ "--sig": m.color } as React.CSSProperties) : undefined}>
                <span className="ln" aria-hidden>{i + 1}</span><span>{l || " "}</span>
                {m?.first && <span className="agent-cursor" aria-label={`${m.name} is editing here`}>{m.name}</span>}
              </div>
            );
          })}</pre>
        )}
      </div>
    </div>
  );
}

export function QuickOpen({ cwd, onPick, onClose }: { cwd: string; onPick: (path: string) => void; onClose: () => void }) {
  const [files, setFiles] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { void projectFiles(cwd).then(setFiles); input.current?.focus(); }, [cwd]);
  const hits = query ? fileMatches(files, query, 12) : files.slice(0, 12);
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="palette quick-open" onMouseDown={(e) => e.stopPropagation()}>
        <input ref={input} placeholder="Open file by name" aria-label="Open file by name" value={query} onChange={(e) => { setQuery(e.target.value); setAt(0); }}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            if (e.key === "ArrowDown") { e.preventDefault(); setAt((a) => Math.min(a + 1, hits.length - 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setAt((a) => Math.max(a - 1, 0)); }
            if (e.key === "Enter" && hits[at]) onPick(hits[at]!);
          }} />
        <ul>{hits.map((f, i) => <li key={f}><button className={i === at ? "on" : ""} onClick={() => onPick(f)}><span className="mono">{f}</span></button></li>)}</ul>
        {!hits.length && <p className="quiet">{files.length ? "No file matches" : "Loading files"}</p>}
      </div>
    </div>
  );
}
