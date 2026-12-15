// Small ease-of-use pieces: the Inbox (everything that needs you or just finished, oldest first), the shortcuts sheet,
// inline help hints, and the fix button an error carries.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { openSession, respond, rowsOf, useKerr, type Profile, type Row, type Session } from "./client";
import { fixFor, type Fix } from "./ux";
import { isRiskyAsk } from "./liveliness";
import { Empty } from "./EmptyState";
import { toast } from "./Toasts";
import { useDialog } from "./use-dialog";

// ---------- Fixes: an error's button raises a window event App acts on ----------

export const FIX_EVENT = "kerr:fix";
export function runFix(kind: Fix["kind"]): void { window.dispatchEvent(new CustomEvent(FIX_EVENT, { detail: kind })); }

/** An error line with the one-click fix that fits it, when there is one. */
export function ErrorWithFix({ message, className = "error" }: { message: string; className?: string }) {
  const fix = fixFor(message);
  return <p className={className}>{message}{fix && <button className="link fix-btn" onClick={() => runFix(fix.kind)}>{fix.label}</button>}</p>;
}

// ---------- Inbox ----------

export type Finished = { threadId: string; ok: boolean; at: number };
const FINISHED_KEY = "kerr.finished";
export function loadFinished(): Finished[] { try { return JSON.parse(localStorage.getItem(FINISHED_KEY) ?? "[]") as Finished[]; } catch { return []; } }
export function saveFinished(list: Finished[]): void { try { localStorage.setItem(FINISHED_KEY, JSON.stringify(list.slice(-60))); } catch { /* this window only */ } }

export type InboxItem = { id: string; threadId: string; kind: "needs-you" | "failed" | "done"; title: string; agent: string; at: number };
/** Everything waiting on you or just finished, oldest first: blocked sessions, failed runs, turns finished in the last day. */
export function inboxItems(sessions: readonly Session[], profiles: readonly Profile[], finished: readonly Finished[], seen: ReadonlySet<string>, now = Date.now()): InboxItem[] {
  const name = (s: Session) => profiles.find((p) => p.id === s.profileId)?.name ?? "Agent";
  const items: InboxItem[] = [];
  for (const s of sessions) {
    if (s.state === "needs-you") items.push({ id: `n-${s.threadId}`, threadId: s.threadId, kind: "needs-you", title: s.title, agent: name(s), at: s.updatedAt });
    else if (s.state === "failed") items.push({ id: `f-${s.threadId}`, threadId: s.threadId, kind: "failed", title: s.title, agent: name(s), at: s.updatedAt });
  }
  const latest = new Map<string, Finished>();
  for (const f of finished) if (now - f.at < 24 * 3600_000) latest.set(f.threadId, f);
  for (const f of latest.values()) {
    const s = sessions.find((x) => x.threadId === f.threadId);
    if (!s || s.state === "needs-you" || s.state === "failed" || s.state === "running") continue;
    const id = `d-${f.threadId}-${f.at}`;
    if (seen.has(id)) continue;
    items.push({ id, threadId: f.threadId, kind: f.ok ? "done" : "failed", title: s.title, agent: name(s), at: f.at });
  }
  return items.sort((a, b) => a.at - b.at);
}

const KIND_LABEL: Record<InboxItem["kind"], string> = { "needs-you": "Needs you", failed: "Failed", done: "Finished" };

export function InboxPanel({ items, sessions = [], onOpen, onReview, onClear, onClose }: { items: InboxItem[]; sessions?: readonly Session[]; onOpen: (item: InboxItem) => void; onReview?: () => void; onClear: (ids: string[]) => void; onClose: () => void }) {
  useDialog(onClose);
  const needThreads = useMemo(() => items.filter((i) => i.kind === "needs-you").map((i) => i.threadId), [items]);
  const sessionById = useMemo(() => new Map(sessions.map((s) => [s.threadId, s])), [sessions]);
  // Subscribe only to row counts / latest ask resolution for threads waiting in the Inbox so unrelated sessions never re-render Inbox.
  const needSig = useKerr((s) => needThreads.map((id) => {
    const list = s.rows[id];
    if (!list) return `${id}:-1`;
    const ask = [...list].reverse().find((r) => r.kind === "ask");
    return `${id}:${list.length}:${ask && ask.kind === "ask" ? `${ask.requestId}:${ask.resolved ?? ""}` : ""}`;
  }).join("|"));
  const [busyId, setBusyId] = useState<string | null>(null);
  const when = (t: number) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  useEffect(() => {
    for (const id of needThreads) {
      if (!rowsOf(id)) void openSession(id).catch(() => undefined);
    }
  }, [needThreads, needSig]);

  const inlineAnswer = async (session: Session, row: Extract<Row, { kind: "ask" }>, behavior: "allow" | "deny") => {
    setBusyId(row.requestId);
    try {
      await respond(session.profileId, session.threadId, row.requestId, behavior);
      toast(behavior === "allow" ? `Allowed ${row.tool} in "${session.title}"` : `Denied ${row.tool} in "${session.title}"`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="scrim inbox-scrim" onMouseDown={onClose}>
      <aside className="inbox-panel" role="dialog" aria-modal="true" aria-label="Inbox" onMouseDown={(e) => e.stopPropagation()}>
        <header><h2>Inbox</h2><span className="quiet">{items.length ? `${items.length} oldest first` : "All clear"}</span>
          {items.some((i) => i.kind === "done") && <button className="link" onClick={() => onClear(items.filter((i) => i.kind === "done").map((i) => i.id))}>Clear finished</button>}
          <button className="toast-x" aria-label="Close" onClick={onClose}>×</button></header>
        {onReview && <button type="button" className="link inbox-review-link" onClick={onReview}>Review outputs</button>}
        {!items.length && <Empty title="Inbox zero">Approvals, questions, failed runs and finished work land here.</Empty>}
        <ul>
          {items.map((item) => {
            const session = sessionById.get(item.threadId);
            const rows = rowsOf(item.threadId) ?? [];
            const pendingAsk = item.kind === "needs-you" && session
              ? [...rows].reverse().find((r): r is Extract<Row, { kind: "ask" }> => r.kind === "ask" && !r.resolved && !r.question)
              : undefined;
            const risky = pendingAsk ? isRiskyAsk(pendingAsk.tool, pendingAsk.summary) : false;
            return (
              <li key={item.id} className={pendingAsk ? "inbox-li-inline" : undefined}>
                <button className={`inbox-item ${item.kind}`} onClick={() => onOpen(item)}>
                  <i aria-hidden /><span><strong>{item.title}</strong><small>{item.agent} · {KIND_LABEL[item.kind]} · {when(item.at)}</small></span>
                </button>
                {pendingAsk && session && (
                  <div className={`inbox-inline-ask${risky ? " risky" : ""}`}>
                    <div className="inbox-inline-head">
                      <span>Allow <strong>{pendingAsk.tool}</strong>?</span>
                      <span className={`inbox-risk-pill${risky ? " risky" : ""}`}>{risky ? "Elevated risk" : "Local"}</span>
                    </div>
                    {pendingAsk.summary && <pre className="inbox-inline-cmd">{pendingAsk.summary.slice(0, 220)}</pre>}
                    <div className="inbox-inline-actions">
                      <button
                        type="button"
                        className="primary small"
                        disabled={busyId === pendingAsk.requestId}
                        onClick={() => void inlineAnswer(session, pendingAsk, "allow")}
                      >
                        {busyId === pendingAsk.requestId ? "Sending…" : "Allow once"}
                      </button>
                      <button type="button" className="ghost small" onClick={() => onOpen(item)}>Open</button>
                      <button
                        type="button"
                        className="ghost small danger-inline"
                        disabled={busyId === pendingAsk.requestId}
                        onClick={() => void inlineAnswer(session, pendingAsk, "deny")}
                      >
                        Deny
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </aside>
    </div>
  );
}

// ---------- Shortcuts ----------

export const SHORTCUTS: [string, string][] = [
  ["Ctrl K", "Command palette: every action and session"],
  ["Ctrl 1 to 4", "Brain, Agents, Chats, Code"],
  ["Ctrl Shift M", "Activity: what needs you, what's running and the work queue"],
  ["Ctrl I", "Inbox"],
  ["Ctrl ,", "Settings"],
  ["Ctrl Tab", "Back to the previous session"],
  ["Ctrl Shift F", "Focus mode (Esc leaves)"],
  ["Ctrl Alt P", "Open a file by name"],
  ["Ctrl Alt Space", "Quick ask from anywhere in Windows"],
  ["Alt 1 to 9", "Agents: quick-switch dock"],
  ["Ctrl `", "Terminal"],
  ["Ctrl ;", "Side chat"],
  ["Ctrl = / - / 0", "Zoom in, out, reset (Settings › Appearance has text size and spacing too)"],
  ["Shift Tab", "Composer: change mode"],
  ["/ and @", "Composer: commands and files"],
  ["?", "This sheet"],
];

const SHORTCUT_GROUPS: { title: string; keys: string[] }[] = [
  { title: "Navigation", keys: ["Ctrl K", "Ctrl 1 to 4", "Ctrl Shift M", "Ctrl I", "Ctrl ,", "Ctrl Tab", "Alt 1 to 9", "?"] },
  { title: "Workspace & Composer", keys: ["Ctrl Shift F", "Ctrl Alt P", "Ctrl Alt Space", "Ctrl `", "Ctrl ;", "Shift Tab", "/ and @", "Ctrl = / - / 0"] },
];

export function ShortcutsSheet({ onClose }: { onClose: () => void }) {
  useDialog(onClose);
  const [filter, setFilter] = useState("");
  const q = filter.trim().toLowerCase();
  const byKey = new Map(SHORTCUTS.map((pair) => [pair[0], pair]));
  const groups = SHORTCUT_GROUPS.map((g) => ({
    title: g.title,
    items: g.keys
      .map((k) => byKey.get(k))
      .filter((pair): pair is [string, string] => Boolean(pair) && (!q || `${pair![0]} ${pair![1]}`.toLowerCase().includes(q))),
  })).filter((g) => g.items.length > 0);

  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="palette sheet shortcuts-sheet" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" onMouseDown={(e) => e.stopPropagation()}>
        <header className="shortcuts-head">
          <div>
            <span className="eyebrow">Reference</span>
            <h2>Keyboard shortcuts</h2>
          </div>
          <input
            type="search"
            className="shortcuts-filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter keys…"
            aria-label="Filter keyboard shortcuts"
          />
          <button className="toast-x" aria-label="Close" onClick={onClose}>×</button>
        </header>
        {groups.length === 0 ? (
          <p className="quiet">No matching shortcuts.</p>
        ) : (
          <div className="shortcuts-cols">
            {groups.map((g) => (
              <section key={g.title} className="shortcuts-group">
                <h3>{g.title}</h3>
                <dl>
                  {g.items.map(([keys, what]) => (
                    <div key={keys}>
                      <dd>{what}</dd>
                      <dt>{keys.split(" ").map((k, i) => k === "to" || k === "and" || k === "/" ? <span key={i}> {k} </span> : <kbd key={i}>{k}</kbd>)}</dt>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- Help where you are ----------

export function Hint({ children, label = "What is this?" }: { children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="hint" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button type="button" className="hint-btn" aria-label={label} aria-expanded={open} onClick={() => setOpen((v) => !v)} onBlur={() => setOpen(false)}>?</button>
      {open && <span className="hint-pop" role="tooltip">{children}</span>}
    </span>
  );
}
