// Brain v2 overlays: Proactive Brain Radar strip, Agent Quick-Inspect Drawer (live step, 1-click Approve/Deny,
// inline ModelSwitcher, Stop, Pin), and inline ai-memory Cortex reader/handoff card.
import { useEffect, useState, type ReactNode } from "react";
import {
  acceptMemoryHandoff,
  readMemoryPage,
  type MemoryHandoffItem,
  type MemoryPageSummary,
} from "./ai-memory-client";
import type { RadarAction, RadarItem } from "./brain-smart";
import {
  interrupt,
  latestTodos,
  openSession,
  respond,
  useKerr,
  type Profile,
  type Row,
  type Session,
} from "./client";
import { ModelSwitcher } from "./ModelSwitcher";
import { toast } from "./Toasts";
import { plainStatus, plainStep } from "./ux";
import { displayName } from "./agents-view";
import { prettyModel } from "./boot-widgets";
import { departmentOf } from "./org-view";
import { freshnessLabel, type ContextSource } from "./operating-brief";

export type BrainMemoryItem =
  | { kind: "page"; id: string; label: string; page: MemoryPageSummary }
  | { kind: "handoff"; id: string; label: string; handoff: MemoryHandoffItem }
  | { kind: "source"; id: string; label: string; profileId: string; source: ContextSource };

const NO_ROWS: readonly Row[] = [];

export function BrainRadar({
  items,
  onAction,
}: {
  items: readonly RadarItem[];
  onAction: (action: RadarAction) => void;
}) {
  if (!items.length) return null;
  return (
    <div className="brain-radar" role="region" aria-label="Brain radar">
      {items.map((item) => (
        <div key={item.id} className={`radar-pill ${item.tone}`}>
          <span className="radar-badge">{item.badge}</span>
          <span className="radar-detail" title={item.detail}>{item.detail}</span>
          <button type="button" className="radar-act" onClick={() => onAction(item.action)}>
            {item.actionLabel}
          </button>
        </div>
      ))}
    </div>
  );
}

export function BrainNodeDrawer({
  profile,
  sessions,
  pinned,
  onTogglePin,
  onOpenFull,
  onOpenThread,
  onClose,
  neighborhood,
}: {
  profile: Profile;
  sessions: readonly Session[];
  pinned: boolean;
  onTogglePin: () => void;
  onOpenFull: () => void;
  onOpenThread: (threadId: string) => void;
  onClose: () => void;
  neighborhood?: ReactNode;
}) {
  const mine = sessions
    .filter((s) => s.profileId === profile.id)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const best =
    mine.find((s) => s.state === "needs-you")
    ?? mine.find((s) => s.state === "running")
    ?? mine[0]
    ?? null;

  const rows = useKerr((s) => (best ? s.rows[best.threadId] : undefined)) ?? NO_ROWS;
  const hasLive = useKerr((s) => (best ? Boolean(s.live[best.threadId]) : false));
  const [busyAsk, setBusyAsk] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);

  // Hydrate transcript rows when opening the drawer so live steps and pending asks show up immediately.
  useEffect(() => {
    if (!best) return;
    void openSession(best.threadId).catch(() => undefined);
  }, [best?.threadId]);

  const todos = best ? latestTodos(rows) : null;
  const statusLine = best
    ? plainStatus(best, rows, todos, hasLive)
    : profile.preview || "Ready for work";

  const pendingAsk = [...rows]
    .reverse()
    .find((r): r is Extract<Row, { kind: "ask" }> => r.kind === "ask" && !r.resolved);

  const recentTools = rows
    .filter((r): r is Extract<Row, { kind: "tool" }> => r.kind === "tool")
    .slice(-2);

  const decide = async (action: "allow" | "allow-session" | "deny") => {
    if (!best || !pendingAsk || busyAsk) return;
    setBusyAsk(pendingAsk.requestId);
    try {
      if (action === "allow-session") {
        await respond(profile.id, best.threadId, pendingAsk.requestId, "allow", { always: true });
      } else {
        await respond(profile.id, best.threadId, pendingAsk.requestId, action);
      }
      toast(action === "deny" ? "Denied" : "Approved");
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally {
      setBusyAsk(null);
    }
  };

  const stop = async () => {
    if (!best || stopping) return;
    setStopping(true);
    try {
      await interrupt(profile.id, best.threadId);
      toast(`Stopped ${displayName(profile.name)}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally {
      setStopping(false);
    }
  };

  const stateTone = best?.state === "needs-you" ? "alert" : best?.state === "running" ? "live" : best?.state === "failed" ? "alert" : "idle";
  const stateLabel = best?.state === "needs-you" ? "Needs approval" : best?.state === "running" ? "Working" : best?.state === "failed" ? "Failed" : "Ready";

  return (
    <aside className="brain-drawer" role="region" aria-label={`${displayName(profile.name)} quick inspect`}>
      <div className="brain-drawer-head">
        <div>
          <strong>{displayName(profile.name)}</strong>
          <small className="quiet">{profile.model ? `${prettyModel(profile.model)} · ` : ""}{departmentOf(profile.section)}</small>
        </div>
        <span className={`drawer-state ${stateTone}`}>{stateLabel}</span>
        <button
          type="button"
          className={`ghost small drawer-pin${pinned ? " on" : ""}`}
          onClick={onTogglePin}
          title={pinned ? "Unpin from AskBox targets" : "Pin so AskBox sends directly to this agent"}
        >
          {pinned ? "Pinned" : "Pin"}
        </button>
        <button type="button" className="drawer-x" onClick={onClose} aria-label="Close quick inspect">×</button>
      </div>

      <div className="brain-drawer-body">
        {best && (
          <p className="drawer-title" title={best.title}>{best.title}</p>
        )}
        <p className="drawer-status">{statusLine}</p>

        {recentTools.length > 0 && (
          <ul className="drawer-tools">
            {recentTools.map((r) => (
              <li key={r.id}>
                <span className={`state ${r.tool.done ? (r.tool.ok === false ? "failed" : "idle") : "running"}`} aria-hidden />
                <span>{plainStep(r.tool)}</span>
              </li>
            ))}
          </ul>
        )}

        {pendingAsk && (
          <div className="drawer-ask">
            <p className="drawer-ask-tool">
              <strong>{pendingAsk.tool}</strong>
              {pendingAsk.summary && <span>{pendingAsk.summary.slice(0, 140)}</span>}
            </p>
            <div className="drawer-ask-actions">
              <button
                type="button"
                className="primary small"
                disabled={busyAsk === pendingAsk.requestId}
                onClick={() => void decide("allow")}
              >
                Approve
              </button>
              {pendingAsk.allowSession && (
                <button
                  type="button"
                  className="ghost small"
                  disabled={busyAsk === pendingAsk.requestId}
                  onClick={() => void decide("allow-session")}
                >
                  Always
                </button>
              )}
              <button
                type="button"
                className="ghost small danger"
                disabled={busyAsk === pendingAsk.requestId}
                onClick={() => void decide("deny")}
              >
                Deny
              </button>
            </div>
          </div>
        )}
      </div>

      {best && (
        <div className="drawer-model">
          <ModelSwitcher session={best} />
        </div>
      )}

      {neighborhood}
      <div className="brain-drawer-foot">
        {best?.state === "running" && (
          <button type="button" className="ghost small danger" disabled={stopping} onClick={() => void stop()}>
            {stopping ? "Stopping…" : "Stop"}
          </button>
        )}
        <button
          type="button"
          className="link drawer-open"
          onClick={() => (best ? onOpenThread(best.threadId) : onOpenFull())}
        >
          Open full chat →
        </button>
      </div>
    </aside>
  );
}

export function MemoryNeighborhood({ items, selected, showGraph, onShowGraph, onOpen, onDraft }: {
  items: readonly ContextSource[];
  selected: string | null;
  showGraph: boolean;
  onShowGraph: () => void;
  onOpen: (source: ContextSource) => void;
  onDraft: (source: ContextSource) => void;
}) {
  return <details className="memory-neighborhood" open={showGraph || selected !== null || undefined}>
    <summary>Linked work and evidence</summary>
    {items.length > 0 && <button type="button" className="ghost small" aria-pressed={showGraph} onClick={onShowGraph}>
      {showGraph ? "Hide Brain links" : "Show links in Brain"}
    </button>}
    {items.length === 0 ? <p className="quiet">No linked projects, decisions, or handoffs for this agent yet.</p> :
      <ul>{items.map(item => <li key={item.id}>
        <details open={item.id === selected || undefined}>
          <summary>{item.title}</summary>
          <p>{item.detail}</p>
          <small className="quiet">{freshnessLabel(item, Date.now())}</small>
          {item.destination && <div className="founder-actions">
            <button type="button" className="link" onClick={() => onOpen(item)}>Open source</button>
            <button type="button" className="link" onClick={() => onDraft(item)}>Use in Brain draft</button>
          </div>}
        </details>
      </li>)}</ul>}
  </details>;
}

export function BrainMemoryDrawer({
  item,
  onResumeHandoff,
  onAskAboutPage,
  onClose,
}: {
  item: Exclude<BrainMemoryItem, { kind: "source" }>;
  onResumeHandoff: (handoff: MemoryHandoffItem) => Promise<void>;
  onAskAboutPage: (title: string, path: string, body: string) => Promise<void>;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(item.kind === "page");
  const [title, setTitle] = useState(item.label);
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (item.kind !== "page") {
      setLoading(false);
      setError(null);
      return;
    }
    let live = true;
    setLoading(true);
    setError(null);
    void readMemoryPage(item.page.path)
      .then((res) => {
        if (!live) return;
        if (!res.ok) setError(res.error ?? "Could not read wiki page");
        else {
          setTitle(res.title || item.page.title);
          setBody(res.body);
        }
      })
      .catch((e: unknown) => {
        if (live) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => { live = false; };
  }, [item]);

  const accept = async () => {
    if (item.kind !== "handoff" || busy) return;
    setBusy(true);
    try {
      await acceptMemoryHandoff(item.handoff.id).catch(() => undefined);
      await onResumeHandoff(item.handoff);
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const askAbout = async () => {
    if (item.kind !== "page" || busy) return;
    setBusy(true);
    try {
      await onAskAboutPage(title, item.page.path, body);
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="brain-drawer memory-drawer" role="region" aria-label="ai-memory preview">
      <div className="brain-drawer-head">
        <div>
          <strong>{item.kind === "handoff" ? `Handoff · ${item.handoff.fromAgent || "Agent"}` : title}</strong>
          <small className="quiet">{item.kind === "handoff" ? "Open ai-memory handoff" : item.page.path}</small>
        </div>
        <span className="drawer-state info">ai-memory</span>
        <button type="button" className="drawer-x" onClick={onClose} aria-label="Close memory preview">×</button>
      </div>

      <div className="brain-drawer-body">
        {item.kind === "handoff" ? (
          <>
            <p className="drawer-status">{item.handoff.summary}</p>
            {item.handoff.nextSteps.length > 0 && (
              <ul className="drawer-tools">
                {item.handoff.nextSteps.slice(0, 4).map((step, i) => (
                  <li key={i}><span className="state running" aria-hidden /><span>{step}</span></li>
                ))}
              </ul>
            )}
          </>
        ) : loading ? (
          <p className="quiet">Reading page…</p>
        ) : error ? (
          <p className="error">{error}</p>
        ) : (
          <pre className="drawer-mem-body">{body.slice(0, 1800)}{body.length > 1800 ? "\n…" : ""}</pre>
        )}
      </div>

      <div className="brain-drawer-foot">
        {item.kind === "handoff" ? (
          <button type="button" className="primary small" disabled={busy} onClick={() => void accept()}>
            {busy ? "Resuming…" : "Accept & Resume"}
          </button>
        ) : (
          <button type="button" className="primary small" disabled={busy || loading} onClick={() => void askAbout()}>
            {busy ? "Opening…" : "Discuss with Chief"}
          </button>
        )}
      </div>
    </aside>
  );
}
