// The session's ··· menu, as in Claude Code and OpenCode: rename, export, archive, delete.
import { useEffect, useState } from "react";
import { refresh, type Row, type Session } from "./client";
import { downloadText, exportMarkdown, exportName } from "./session-export";
import { downloadPage, pageName } from "./share-page";
import { toast, undoable } from "./Toasts";

async function patchTask(profileId: string, threadId: string, body: Record<string, unknown>, method = "PATCH") {
  const res = await fetch(`/api/bots/${encodeURIComponent(profileId)}/tasks/${encodeURIComponent(threadId)}`, { method, headers: { "content-type": "application/json" }, ...(method === "DELETE" ? {} : { body: JSON.stringify(body) }) });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `${res.status}`);
  await refresh();
}

export function SessionTitle({ session, rows, agent, onGone }: { session: Session; rows: readonly Row[]; agent: string; onGone: () => void }) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [open]);
  const act = (work: () => Promise<void>) => { setError(null); void work().catch((e: Error) => setError(e.message)); };
  return (
    <div className="session-title">
      {renaming ? (
        <input autoFocus className="title-input" defaultValue={session.title} aria-label="Session name"
          onKeyDown={(e) => { if (e.key === "Escape") setRenaming(false); if (e.key === "Enter") e.currentTarget.blur(); }}
          onBlur={(e) => { const title = e.currentTarget.value.trim(); setRenaming(false); if (title && title !== session.title) act(() => patchTask(session.profileId, session.threadId, { title })); }} />
      ) : <h1 onDoubleClick={() => setRenaming(true)} title="Double-click to rename">{session.title}</h1>}
      <button className="ghost session-more" aria-label="Session actions" aria-haspopup="menu" onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}>···</button>
      {open && (
        <div className="menu session-menu" role="menu" onClick={(e) => e.stopPropagation()}>
          <button role="menuitem" onClick={() => { setOpen(false); setRenaming(true); }}>Rename</button>
          <button role="menuitem" onClick={() => { setOpen(false); downloadText(exportName(session), exportMarkdown(session, rows, agent)); }}>Download .md</button>
          <button role="menuitem" onClick={() => { setOpen(false); act(async () => { await navigator.clipboard.writeText(exportMarkdown(session, rows, agent)); toast("Copied the session as Markdown"); }); }}>Copy as Markdown</button>
          <button role="menuitem" title="One web page file you can open in any browser, email or post anywhere" onClick={() => { setOpen(false); act(async () => { await downloadPage(pageName(exportName(session)), session.title, exportMarkdown(session, rows, agent)); toast("Saved the session as a web page"); }); }}>Save as web page</button>
          <button role="menuitem" onClick={() => { setOpen(false); act(async () => { await patchTask(session.profileId, session.threadId, { archivedAt: Date.now() }); onGone(); undoable(`Archived "${session.title}"`, { undo: () => patchTask(session.profileId, session.threadId, { archivedAt: null }) }); }); }}>Archive</button>
          <button role="menuitem" className="danger" onClick={() => { setOpen(false); act(async () => {
            // Hidden at once (archived), deleted for good when the Undo toast closes.
            await patchTask(session.profileId, session.threadId, { archivedAt: Date.now() }); onGone();
            undoable(`Deleted "${session.title}"`, { commit: () => patchTask(session.profileId, session.threadId, {}, "DELETE"), undo: () => patchTask(session.profileId, session.threadId, { archivedAt: null }) });
          }); }}>Delete</button>
        </div>
      )}
      {error && <p className="error small-text">{error}</p>}

    </div>
  );
}
