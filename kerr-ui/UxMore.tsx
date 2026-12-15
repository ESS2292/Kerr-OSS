// Round four pieces: the review card at the end of a finished Code turn, next-step chips, the "while you were away"
// card, the plain-English explanation on an approval, the project rules wizard, the tour, and the engine list hook.
import { useEffect, useLayoutEffect, useState } from "react";
import type { ChangesState } from "./Changes";
import { diffStats } from "./diff-view";
import { HoldButton } from "./HoldButton";
import { toast } from "./Toasts";
import { useDialog } from "./use-dialog";
import { accessLabel, duration, explainAsk, modelInfo, pickedHouseRules, RULE_PRESETS, withHouseRules, type Away, type ModelInfo } from "./ux-more";

// ---------- The engine list, read once per window ----------

type Instance = Parameters<typeof modelInfo>[0][number];
let instancesOnce: Promise<Instance[]> | null = null;
export function useInstances(): Instance[] {
  const [list, setList] = useState<Instance[]>([]);
  useEffect(() => {
    instancesOnce ??= fetch("/api/instances").then((r) => r.json()).then((b: { instances?: Instance[] }) => b.instances ?? [], () => []);
    let live = true;
    void instancesOnce.then((l) => { if (live) setList(l); });
    return () => { live = false; };
  }, []);
  return list;
}
export function ModelName({ instanceId, model, instances }: { instanceId?: string | null; model: string; instances: Instance[] }) {
  const info: ModelInfo = modelInfo(instances, instanceId, model);
  return <span className="model-name">{info.label}{info.access && <em className={`access ${info.access}`}>{accessLabel(info.access)}</em>}</span>;
}

// ---------- Review and commit ----------

async function post<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 409) throw new Error(typeof out?.error === "string" ? out.error : `${res.status}`);
  return out as T;
}

/** At the end of a finished Code turn that changed files: what changed, whether tests ran, and the next move. */
export function ReviewCard({ cwd, bot, title, changes, tests, onReview, onSend, onCommitted }: {
  cwd: string; bot: string; title: string; changes: ChangesState; tests: "passed" | "failed" | "not-run";
  onReview: () => void; onSend: (text: string) => void; onCommitted?: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const files = changes.view?.files ?? [];
  if (!files.length) return null;
  const stats = diffStats(files);
  const run = async (what: string, work: () => Promise<string>) => {
    setBusy(what);
    try { toast(await work()); await changes.reload(); } catch (e) { toast(e instanceof Error ? e.message : String(e), { tone: "error" }); } finally { setBusy(null); }
  };
  return (
    <section className="review-card" aria-label="Review this work">
      <header>
        <strong>Ready for review</strong>
        <span>{stats.files} {stats.files === 1 ? "file" : "files"} · <b className="add">+{stats.added}</b> <b className="del">-{stats.removed}</b></span>
        <span className={`tests ${tests}`}>{tests === "passed" ? "Tests passed" : tests === "failed" ? "Tests failed" : "Tests not run"}</span>
      </header>
      <div className="review-actions">
        <button className="ghost" onClick={onReview}>Review changes</button>
        {tests === "not-run" && <button className="ghost" onClick={() => onSend("Run the project's tests and fix anything that fails.")}>Run the tests</button>}
        {tests === "failed" && <button className="ghost" onClick={() => onSend("The tests failed. Find the cause, fix it, and run them again.")}>Fix the tests</button>}
        <button className="primary small" disabled={busy !== null} onClick={() => void run("commit", async () => { const o = await post<{ ok: boolean; reason?: string; hash?: string }>("/api/kerr/git/commit", { cwd, message: title }); if (!o.ok) throw new Error(o.reason ?? "Could not commit"); onCommitted?.(); return `Committed ${o.hash ?? ""}`.trim(); })}>{busy === "commit" ? "Committing" : "Commit"}</button>
        <button className="ghost" disabled={busy !== null} onClick={() => void run("pr", async () => { const o = await post<{ ok: boolean; reason?: string }>("/api/kerr/git/pr", { cwd, title, body: `Opened from Kerr: ${title}` }); if (!o.ok) throw new Error(o.reason ?? "Could not open a pull request"); return "Pull request opened"; })}>{busy === "pr" ? "Opening" : "Open PR"}</button>
        {changes.view?.from && (
          <HoldButton className="ghost danger-hold" disabled={busy !== null} onConfirm={() => void run("discard", async () => { await post("/api/kerr/changes/restore", { bot, cwd, hash: changes.view!.from }); return "Discarded: the folder is back where this session started"; })}>Hold to discard</HoldButton>
        )}
      </div>
    </section>
  );
}

// ---------- Next steps ----------

export function NextSteps({ code, onSend, onModel }: { code: boolean; onSend: (text: string) => void; onModel: () => void }) {
  const chips = code
    ? [["Run the tests", "Run the project's tests and fix anything that fails."], ["Explain the change", "Explain what you changed and why, in plain words, file by file."], ["Make it simpler", "Simplify what you just wrote without changing what it does."], ["Add tests", "Add tests that cover what you just changed."]]
    : [["Go deeper", "Go deeper on that. What would you add?"], ["Shorter", "Say that again in three sentences."], ["Make it a checklist", "Turn that into a step-by-step checklist."]];
  return (
    <div className="next-steps" role="group" aria-label="Next steps">
      {chips.map(([label, text]) => <button key={label} onClick={() => onSend(text!)}>{label}</button>)}
      <button onClick={onModel}>Try another model</button>
    </div>
  );
}

// ---------- While you were away ----------

export function AwayCard({ away, onOpen, onClose }: { away: Away; onOpen: (threadId: string) => void; onClose: () => void }) {
  const gone = duration(Date.now() - away.since);
  return (
    <section className="away-card" aria-label="While you were away">
      <header><strong>While you were away</strong><span className="quiet">{gone}</span><button className="toast-x" aria-label="Dismiss" onClick={onClose}>×</button></header>
      <ul>
        {away.needsYou.map((s) => <li key={`n-${s.threadId}`}><button className="link" onClick={() => onOpen(s.threadId)}><i className="needs" />{s.title}</button><span>needs you</span></li>)}
        {away.finished.slice(0, 6).map((s) => <li key={`f-${s.threadId}`}><button className="link" onClick={() => onOpen(s.threadId)}><i className={s.ok ? "ok" : "bad"} />{s.title}</button><span>{s.ok ? "finished" : "failed"}</span></li>)}
      </ul>
    </section>
  );
}

// ---------- What will this do? ----------

export function Explain({ tool, summary }: { tool: string; summary: string }) {
  const [open, setOpen] = useState(false);
  const e = explainAsk(tool, summary);
  return open
    ? <p className={`explain risk-${e.risk}`}><b>{e.risk === "high" ? "High risk" : e.risk === "medium" ? "Some risk" : "Low risk"}.</b> {e.says} <button className="link" onClick={() => setOpen(false)}>Hide</button></p>
    : <button className="link explain-btn" onClick={() => setOpen(true)}>What will this do?</button>;
}

// ---------- Project rules wizard ----------

export function RulesWizard({ text, onApply }: { text: string; onApply: (next: string) => void }) {
  const [picked, setPicked] = useState<string[]>(() => pickedHouseRules(text));
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <div className="rules-wizard">
      <p className="quiet">Pick house rules for this project. They go in the rules file every agent reads; save to apply.</p>
      {RULE_PRESETS.map((r) => (
        <label key={r.id} className="rule-check"><input type="checkbox" checked={picked.includes(r.id)} onChange={() => toggle(r.id)} />{r.label}</label>
      ))}
      <button className="ghost small" onClick={() => onApply(withHouseRules(text, picked))}>Put these in the rules</button>
    </div>
  );
}

// ---------- The tour ----------

const STEPS: { target: string; title: string; text: string }[] = [
  { target: ".ask-box", title: "Just ask", text: "Type anything here. Kerr sends it to Code, the Chats room or the right agent, and shows where before it goes." },
  { target: '[data-tour="brain-view"]', title: "The Brain", text: "Switch between 3D and 2D here. Open Timeline to replay today’s work, or pick an agent in the Brain to inspect it." },
  { target: ".tabs-top", title: "Four places", text: "Agents is your team, Chats asks several models at once, Code is where coding sessions run. Ctrl 1 to 4 jumps between them." },
  { target: '[data-tour="inbox"]', title: "Inbox", text: "Everything that needs you or just finished, oldest first. Ctrl I." },
  { target: ".search", title: "Ctrl K does everything", text: "Every action, every session, and search inside every conversation. Press ? anytime for the shortcuts." },
  { target: '[aria-label^="Activity:"]', title: "Activity", text: "See what’s running, what needs you, and what agents accessed. Ctrl Shift M opens Activity." },
];
const TOURED = "kerr.toured";
/** Settings' "Replay app tour" and the command palette both start Kerr's own tour at its first step. */
export const TAKE_TOUR_EVENT = "kerr:take-tour";
export const tourDue = () => { try { return localStorage.getItem(TOURED) !== "1"; } catch { return false; } };

export function Tour({ onDone }: { onDone: () => void }) {
  const [i, setI] = useState(0);
  const [box, setBox] = useState<DOMRect | null>(null);
  const step = STEPS[i]!;
  // Follows the target: measured now, whenever it changes size (it may still be settling as the tab draws), on window
  // resize, and once more after the tab has drawn in case it only appeared then.
  useLayoutEffect(() => {
    let watched: Element | null = null;
    const watcher = typeof ResizeObserver === "function" ? new ResizeObserver(() => measure()) : null;
    const measure = () => {
      const el = document.querySelector(step.target);
      if (el !== watched) { if (watched) watcher?.unobserve(watched); if (el) watcher?.observe(el); watched = el; }
      const rect = el?.getBoundingClientRect();
      setBox(rect && rect.width > 0 && rect.height > 0 && rect.top < innerHeight && rect.bottom > 0 ? rect : null);
    };
    measure();
    const later = window.setTimeout(measure, 300);
    const settle = window.setTimeout(measure, 1200);
    addEventListener("resize", measure);
    return () => { clearTimeout(later); clearTimeout(settle); watcher?.disconnect(); removeEventListener("resize", measure); };
  }, [step.target]);
  const finish = () => { try { localStorage.setItem(TOURED, "1"); } catch { /* ok */ } onDone(); };
  useDialog(finish);
  const pad = 8;
  const below = box ? box.bottom + 14 + 170 < innerHeight : true;
  const cardStyle = box
    ? { left: Math.min(Math.max(16, box.left), innerWidth - 356), top: below ? box.bottom + 14 : Math.max(16, box.top - 184) }
    : { left: innerWidth / 2 - 170, top: innerHeight / 2 - 80 };
  return (
    <div className="tour" role="dialog" aria-modal="true" aria-label={`Tour, step ${i + 1} of ${STEPS.length}`}>
      {!box && <div className="tour-dim" />}
      {box && <div className="tour-spot" style={{ left: box.left - pad, top: box.top - pad, width: box.width + pad * 2, height: box.height + pad * 2 }} />}
      <div className="tour-card" style={cardStyle}>
        <span className="quiet">{i + 1} of {STEPS.length}</span>
        <strong>{step.title}</strong>
        <p>{step.text}</p>
        <div className="tour-actions">
          <button className="link" onClick={finish}>Skip</button>
          {i > 0 && <button className="ghost small" onClick={() => setI(i - 1)}>Back</button>}
          <button className="primary small" onClick={() => (i + 1 < STEPS.length ? setI(i + 1) : finish())}>{i + 1 < STEPS.length ? "Next" : "Done"}</button>
        </div>
      </div>
    </div>
  );
}
