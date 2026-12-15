// Get set up: the AI tools Kerr found on this computer, what each needs (ready, sign in, install), and one button that
// brings over everything OpenMausBot already had. Tools not installed are one link, not a list. Shows on the Brain while
// something installed still needs a sign-in, until you hide it.
import { useEffect, useState } from "react";
import { importEngines, lastImport } from "./org-client";
import { aiReadiness, type AiReadiness } from "../shared/ai-readiness";

type Instance = Parameters<typeof aiReadiness>[0] & { instanceId: string; displayName: string };
type Found = { id: string; name: string; status: AiReadiness };
const KEY = "kerr.setupHidden";
const STATUS_LABEL: Record<AiReadiness, string> = { ready: "Ready", "sign-in": "Sign in", install: "Install", checking: "Checking", unavailable: "Unavailable" };

export function setupStatus(list: Instance[]): Found[] {
  return list.map(i => ({ id: i.instanceId, name: i.displayName || i.instanceId, status: aiReadiness(i) }));
}

export function SetupCard({ onSettings, onPractice }: { onSettings: (page: "ai" | "engines") => void; onPractice?: () => void }) {
  const [found, setFound] = useState<Found[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(KEY) === "1"; } catch { return false; } });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const load = () => fetch("/api/instances").then(r => {
    if (!r.ok) throw new Error("Could not read AI readiness.");
    return r.json() as Promise<{ instances?: Instance[] }>;
  }).then(b => {
    setFound(setupStatus(b.instances ?? [])); setFailed(false);
  }, () => setFailed(true));
  // Whether this PC has an OpenMausBot to bring engines over from; the first launch's import report says so. Unknown
  // (no report yet) keeps the import button, which explains itself when there is nothing to bring over.
  const [noOpenMausBot, setNoOpenMausBot] = useState(false);
  useEffect(() => {
    void load();
    void lastImport().then((report) => setNoOpenMausBot(Boolean(report?.skipped.some((s) => s.what === "OpenMausBot" && s.why === "not found"))), () => undefined);
  }, []);
  if (hidden) return null;
  const ready = found?.filter(f => f.status === "ready") ?? [];
  const signIn = found?.filter(f => f.status === "sign-in") ?? [];
  const checking = found?.filter(f => f.status === "checking") ?? [];
  const others = found?.filter(f => f.status === "install" || f.status === "unavailable") ?? [];
  if (!found && !failed) return null;
  if (!failed && ready.length && !signIn.length && !checking.length) return null;
  const shown = [...signIn, ...checking, ...others, ...ready].slice(0, 10);
  const count = failed ? "Readiness unavailable" : [
    `${ready.length} ready`,
    signIn.length ? `${signIn.length} need${signIn.length === 1 ? "s" : ""} a sign-in` : "",
    checking.length ? `${checking.length} checking` : "",
  ].filter(Boolean).join(" · ");
  const hide = () => { setHidden(true); try { localStorage.setItem(KEY, "1"); } catch { /* this session only */ } };
  return (
    <section className="setup-card" aria-label="Get set up">
      <details open={ready.length === 0 || undefined}>
        <summary><strong>Get set up</strong> <span className="quiet">{count}</span></summary>
        {failed ? <button type="button" className="ghost small" onClick={() => void load()}>Try again</button> : <ul>
          {shown.map(f => (
            <li key={f.id} className={f.status}>
              <i aria-hidden />{f.name}
              {f.status === "sign-in" || f.status === "install"
                ? <button className="link" aria-label={`${STATUS_LABEL[f.status]} ${f.name}`} onClick={() => onSettings("ai")}>{STATUS_LABEL[f.status]}</button>
                : <span>{STATUS_LABEL[f.status]}</span>}
            </li>
          ))}
        </ul>}
        <div className="setup-actions">
          <button type="button" className="ghost small" onClick={() => onSettings("ai")}>Manage AI</button>
          {onPractice && <button type="button" className="link" onClick={onPractice}>Try practice workspace</button>}
          {!noOpenMausBot && <button type="button" className="ghost small" disabled={busy} onClick={() => { setBusy(true); setNote(null); void importEngines().then((r) => { setNote(r.applied.length || r.report.copied.length ? `Brought over ${r.report.copied.length} engine${r.report.copied.length === 1 ? "" : "s"} from OpenMausBot.` : "Nothing new to bring over from OpenMausBot."); return load(); }, (e: Error) => setNote(e.message)).finally(() => setBusy(false)); }}>
            {busy ? "Importing…" : "Import from OpenMausBot"}
          </button>}
          <button type="button" className="link" onClick={hide}>Hide setup</button>
          {note && <span className="quiet" role="status">{note}</span>}
        </div>
      </details>
    </section>
  );
}
