import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Markdown } from "./lazy-tabs";
import { createSession, interrupt, latestTodos, send, sendWithReceipt, useKerr, type Profile, type Row, type Session } from "./client";
import { isolatedCodeFolder, loadProjects, markCodeThreads, type Project } from "./org-client";
import {
  beginSpecAttempt, CODE_HOOKS, CODE_VIEWS, computeOutputVersion, evaluateSpecTurnSettlement, extractSpec, hookPrompt,
  invalidateSpecOnOutputChange, markReviewed, migrateLegacyLocalQueue, nextTask, readHooks, readReviewed, readSpec,
  relTime, saveHooks, saveSpec, serverManagerQueueApi, shortOutputVersion, SPEC_STAGES,
  specCheckLabel, specRequestPrompt, stageOf, taskPrompt, todoProgress, VERIFY_PROMPT,
  type CodeView, type DiffStat, type QueuedTask, type QueueTrigger, type SpecPlan, type SpecRowLike,
  type SpecState, type SpecVerifyProbeResult,
} from "./code-views";
import { RulesPane } from "./RulesPane";
import { signatureColor } from "./model-signature";
import { toast } from "./Toasts";

const QUEUE_CHANGED_EVENT = "kerr-manager-queue-changed";
function notifyQueueChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(QUEUE_CHANGED_EVENT));
}

export function CodeViewSwitch({ view, onView }: { view: CodeView; onView: (v: CodeView) => void }) {
  return (
    <div className="code-views" role="tablist" aria-label="Code view">
      {CODE_VIEWS.map((v) => (
        <button key={v.id} type="button" role="tab" aria-selected={view === v.id} className={view === v.id ? "on" : ""} title={v.hint} onClick={() => onView(v.id)}>{v.label}</button>
      ))}
    </div>
  );
}

/** A session title from a task: the first sentence, cut at a word boundary. */
export function shortTitle(text: string, max = 48): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const sentence = flat.split(/(?<=[.!?])\s/)[0] ?? flat;
  if (sentence.length <= max) return sentence.replace(/[.!?]$/, "");
  const cut = sentence.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.5 ? cut.slice(0, space) : cut).replace(/[,;:]$/, "")}…`;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({})) as T & { error?: string; reason?: string };
  if (!res.ok) throw new Error(data.reason ?? data.error ?? `Request failed (${res.status})`);
  return data;
}

/** Diff size for each folder, refreshed every 20 s while shown. */
export function useDiffStats(cwds: readonly (string | null)[], on = true): Record<string, DiffStat> {
  const list = useMemo(() => [...new Set(cwds.filter((c): c is string => !!c))].sort(), [cwds]);
  const key = list.join("|");
  const [stats, setStats] = useState<Record<string, DiffStat>>({});
  useEffect(() => {
    if (!on || !key) return;
    let gone = false;
    const get = () => fetch(`/api/kerr/git/stats?${key.split("|").map((c) => `cwd=${encodeURIComponent(c)}`).join("&")}`)
      .then((r) => r.json()).then((b: { stats?: Record<string, DiffStat> }) => { if (!gone) setStats(b.stats ?? {}); }, () => undefined);
    void get();
    const t = window.setInterval(() => { if (!document.hidden) void get(); }, 20_000);
    return () => { gone = true; window.clearInterval(t); };
  }, [key, on]);
  return stats;
}

/** Commit, push, open a pull request, or merge a separate copy back: the last step of a review. */
export function ShipBar({ session, onDone }: { session: Session; onDone?: () => void }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmMerge, setConfirmMerge] = useState(false);
  const stats = useDiffStats([session.cwd]);
  if (!session.cwd || !stats[session.cwd]) return null;
  const cwd = session.cwd;
  const act = async (label: string, path: string, body: Record<string, unknown>, ok: (o: Record<string, unknown>) => string) => {
    setBusy(label);
    try { const out = await post<Record<string, unknown>>(path, { cwd, ...body }); toast(ok(out)); onDone?.(); }
    catch (e) { toast(e instanceof Error ? e.message : String(e), { tone: "error" }); }
    finally { setBusy(null); }
  };
  return (
    <div className="ship-bar" aria-label="Ship these changes">
      <input value={message} dir="auto" onChange={(e) => setMessage(e.target.value)} placeholder={`Commit message (${session.title || "changes"})`} aria-label="Commit message" />
      <button type="button" className="ghost small" disabled={!!busy} onClick={() => void act("commit", "/api/kerr/git/commit", { message: message.trim() || session.title || "Changes from Kerr" }, () => "Committed")}>Commit</button>
      <button type="button" className="ghost small" disabled={!!busy} onClick={() => void act("push", "/api/kerr/git/push", {}, (o) => `Pushed ${String(o.branch ?? "")}`)}>Push</button>
      <button type="button" className="primary small" disabled={!!busy} onClick={() => void act("pr", "/api/kerr/git/pr", { title: message.trim() || session.title || "Changes from Kerr", body: `Opened from Kerr: ${session.title}` }, () => "Pull request opened")}>Open PR</button>
      {confirmMerge ? (
        <span className="ship-confirm">
          <span className="quiet">Merge this branch into your main checkout?</span>
          <button type="button" className="primary small" disabled={!!busy} onClick={() => { setConfirmMerge(false); void act("merge", "/api/kerr/git/merge", {}, (o) => `Merged ${String(o.branch)} into ${String(o.into)}`); }}>Merge</button>
          <button type="button" className="ghost small" onClick={() => setConfirmMerge(false)}>Cancel</button>
        </span>
      ) : <button type="button" className="ghost small" disabled={!!busy} title="Merge this separate copy's branch into your main checkout" onClick={() => setConfirmMerge(true)}>Merge</button>}
    </div>
  );
}

const lastAgentText = (rows: readonly Row[], since: number): string | null => {
  for (let i = rows.length - 1; i >= Math.max(0, since); i--) {
    const r = rows[i]!;
    if (r.kind === "agent" && "text" in r && typeof r.text === "string" && r.text.trim()) return r.text;
  }
  return null;
};

/** Kiro-style spec flow for one session: the agent writes the spec, you approve the design, it does one task at a time. */
export function SpecFlowView({ session, composer }: { session: Session; composer: ReactNode }) {
  const rows = useKerr((s) => s.rows[session.threadId]);
  const [spec, setSpecState] = useState<SpecState>(() => readSpec(session.threadId));
  const [hooks, setHooksState] = useState<string[]>(() => readHooks(session.cwd));
  const [goal, setGoal] = useState("");
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [checkpoints, setCheckpoints] = useState<{ hash: string; at: number }[]>([]);
  const [contentDigest, setContentDigest] = useState<string | null>(null);
  const [rewind, setRewind] = useState<string | null>(null);
  useEffect(() => { setSpecState(readSpec(session.threadId)); setHooksState(readHooks(session.cwd)); }, [session.threadId, session.cwd]);
  const setSpec = useCallback((next: SpecState) => { setSpecState(next); saveSpec(session.threadId, next); }, [session.threadId]);
  const specRef = useRef(spec);
  specRef.current = spec;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const running = session.state === "running";
  const stage = stageOf(spec);
  const say = useCallback((text: string) => send(session.profileId, session.threadId, text).catch((e: unknown) => { setError(e instanceof Error ? e.message : String(e)); throw e; }), [session.profileId, session.threadId]);

  const gitStats = useDiffStats([session.cwd]);
  const stat = session.cwd ? gitStats[session.cwd] : undefined;
  const isGit = Boolean(session.cwd && stat);
  const outputVersion = useMemo(() => computeOutputVersion(checkpoints, stat, contentDigest), [checkpoints, stat, contentDigest]);
  const outputVersionRef = useRef(outputVersion);
  outputVersionRef.current = outputVersion;

  useEffect(() => {
    if (!session.cwd || !isGit) return;
    let gone = false;
    const load = () => fetch(`/api/kerr/changes?${new URLSearchParams({ bot: session.profileId, thread: session.threadId, cwd: session.cwd!, whole: "1" })}`)
      .then((r) => r.json()).then((b: { checkpoints?: { hash: string; at: number }[]; contentDigest?: string | null }) => {
        if (gone) return;
        setCheckpoints(b.checkpoints ?? []);
        setContentDigest(typeof b.contentDigest === "string" ? b.contentDigest : null);
      }, () => undefined);
    void load();
    return () => { gone = true; };
  }, [session.cwd, session.profileId, session.threadId, rows?.length, isGit]);

  // Invalidate prior verification whenever output files change after approval.
  useEffect(() => {
    if (!outputVersion) return;
    const next = invalidateSpecOnOutputChange(specRef.current, outputVersion);
    if (next !== specRef.current) setSpec(next);
  }, [outputVersion, setSpec]);

  // Read the spec out of the agent's reply once the turn that asked for it ends.
  useEffect(() => {
    if (running || session.state !== "idle" || !rows || spec.plan || !spec.goal) return;
    const text = lastAgentText(rows, spec.asked);
    const markdown = text ? extractSpec(text) : null;
    if (!markdown) return;
    void post<{ plan: SpecPlan }>("/api/kerr/spec-plan", { markdown }).then(
      ({ plan }) => setSpec({ ...specRef.current, plan, approved: false }),
      (e: Error) => setError(`The agent's spec could not be read: ${e.message}`),
    );
  }, [running, session.state, rows, spec.plan, spec.goal, spec.asked, setSpec]);

  const startAttempt = useCallback((base: SpecState, taskId: string, prompt: string) => {
    const next = beginSpecAttempt(base, {
      jobId: session.threadId,
      taskId,
      rows: rowsRef.current as readonly SpecRowLike[] | undefined,
      outputVersion: outputVersionRef.current,
    });
    setSpec(next);
    setError(null);
    void say(prompt).catch(() => setSpec({ ...base, current: null, activeAttempt: null }));
  }, [say, session.threadId, setSpec]);

  const startTask = useCallback((s: SpecState) => {
    if (!s.plan) return;
    const task = nextTask(s.plan, s.done);
    if (!task) return;
    startAttempt(s, task.id, taskPrompt(s.plan, task, s.plan.tasks.indexOf(task)));
  }, [startAttempt]);

  const startVerify = useCallback((s: SpecState) => {
    startAttempt(s, "verify", VERIFY_PROMPT);
  }, [startAttempt]);

  // Match every turn outcome strictly to job, task, attempt, turn, and output version.
  const active = running || session.state === "needs-you";
  const wasActive = useRef(active);
  const settlingAttemptRef = useRef<string | null>(null);
  useEffect(() => {
    const ended = wasActive.current && !active;
    wasActive.current = active;
    const s = specRef.current;
    if (!s.current) return;

    const currentRows = rows as readonly SpecRowLike[] | undefined;
    const attemptId = s.activeAttempt?.attemptId ?? "legacy";

    // Surface Waiting immediately when approval or a question is requested (never close or pass!).
    const startIdx = s.activeAttempt?.rowCountAtStart ?? 0;
    const newSlice = (currentRows ?? []).slice(startIdx);
    const hasOpenAsk = newSlice.some((r) => r.kind === "ask" && !r.resolved);
    if (session.state === "needs-you" || hasOpenAsk) {
      const waiting = evaluateSpecTurnSettlement({
        spec: s,
        session: { threadId: session.threadId, state: session.state },
        rows: currentRows,
        outputVersion: outputVersionRef.current,
      });
      if (waiting.status === "waiting" && (s.verification?.status !== "waiting" || s.taskStatus?.[s.current]?.status !== "waiting")) {
        setSpec(waiting.next);
      }
      return;
    }

    const hasNewTurn = newSlice.some((r) => r.kind === "turn");
    const shouldSettle = ended || (!active && (hasNewTurn || session.state === "failed"));
    if (!shouldSettle) return;
    if (settlingAttemptRef.current === attemptId) return;
    settlingAttemptRef.current = attemptId;

    const settle = (realVerify: SpecVerifyProbeResult | null) => {
      settlingAttemptRef.current = null;
      const latestSpec = specRef.current;
      // Ignore late results if a newer attempt superseded this one.
      if (!latestSpec.current || (latestSpec.activeAttempt?.attemptId ?? "legacy") !== attemptId) return;
      const outcome = evaluateSpecTurnSettlement({
        spec: latestSpec,
        session: { threadId: session.threadId, state: session.state },
        rows: rowsRef.current as readonly SpecRowLike[] | undefined,
        outputVersion: outputVersionRef.current,
        event: { threadId: session.threadId, taskId: latestSpec.current, attemptId, outputVersion: s.activeAttempt?.outputVersion ?? outputVersionRef.current },
        realVerify,
      });
      if (outcome.ignored) return;
      if (outcome.shouldRunAfterTaskHooks) {
        const after = hookPrompt(hooks, "after-task");
        if (after && outcome.completedTaskId) {
          startAttempt(outcome.next, `hook:${outcome.completedTaskId}`, after);
          return;
        }
      }
      setSpec(outcome.next);
      if (outcome.passed && outcome.shouldAdvanceAutopilot) startTask(outcome.next);
    };

    // For Verify on a non-failed idle turn with a workspace folder, also run the real server verifier.
    if (s.current === "verify" && session.state === "idle" && session.cwd) {
      const lastTurn = [...newSlice].reverse().find((r) => r.kind === "turn");
      void post<SpecVerifyProbeResult>("/api/kerr/verify", {
        cwd: session.cwd,
        jobId: session.threadId,
        taskId: "verify",
        attemptId,
        turnId: lastTurn?.id ?? null,
        planSpec: s.plan ? JSON.stringify(s.plan) : undefined,
        outputVersion: outputVersionRef.current,
      }).then(
        (probe) => settle(probe),
        (err: unknown) => settle({
          ok: false,
          status: "failed",
          command: "verifier",
          errorCount: 1,
          errors: [err instanceof Error ? err.message : String(err)],
          jobId: session.threadId,
          taskId: "verify",
          attemptId,
          issuedBy: "host",
        }),
      );
      return;
    }
    settle(null);
  }, [running, session.state, session.threadId, session.cwd, rows, hooks, setSpec, startAttempt, startTask]);

  const toggleHook = (id: string) => {
    if (!session.cwd) return;
    const next = hooks.includes(id) ? hooks.filter((x) => x !== id) : [...hooks, id];
    setHooksState(next);
    saveHooks(session.cwd, next);
  };
  const ask = (text: string) => {
    const s: SpecState = {
      ...spec, goal: text, plan: null, approved: false, done: [], current: null, activeAttempt: null,
      verified: false, verifiedVersion: null, verification: undefined, taskStatus: {}, asked: rows?.length ?? 0,
    };
    setSpec(s);
    setError(null);
    void say(specRequestPrompt(text)).catch(() => undefined);
  };
  const revise = () => {
    const text = feedback.trim();
    if (!text) return;
    setFeedback("");
    setSpec({ ...spec, plan: null, asked: rows?.length ?? 0 });
    void say(`Revise the spec: ${text}\n\nReply with the full spec again in the same format.`).catch(() => undefined);
  };
  const doRewind = async (hash: string) => {
    setRewind(null);
    try {
      await post("/api/kerr/changes/restore", { bot: session.profileId, cwd: session.cwd, hash });
      const invalidated = invalidateSpecOnOutputChange(
        specRef.current,
        `rewound:${hash.slice(0, 12)}`,
        "Folder was rewound to an earlier checkpoint. Rerun checks before shipping.",
      );
      if (invalidated !== specRef.current) setSpec(invalidated);
      toast("Rewound the folder to that checkpoint");
    } catch (e) { toast(e instanceof Error ? e.message : String(e), { tone: "error" }); }
  };
  const todos = rows ? latestTodos(rows as Row[]) : null;
  const tp = todoProgress(todos);
  const stageIndex = SPEC_STAGES.findIndex((s) => s.id === stage);
  const plan = spec.plan;
  const verifyState = spec.verification;
  const verifyStepperHint = verifyState
    ? specCheckLabel(verifyState.status)
    : spec.verified
      ? "Ready for review"
      : "tests + build";

  return (
    <div className="spec-flow">
      <div className="spec-top">
        <ol className="spec-stepper" aria-label="Spec progress">
          {SPEC_STAGES.map((s, i) => (
            <li key={s.id} className={i < stageIndex ? "done" : i === stageIndex ? "now" : ""} aria-current={i === stageIndex ? "step" : undefined}>
              <b>{i < stageIndex ? "✓" : i + 1}</b>
              <span><strong>{s.label}</strong>{s.id === "requirements" ? (plan ? "written" : spec.goal ? "agent is writing" : "start here")
                : s.id === "design" ? (spec.approved ? "approved" : plan ? "needs your OK" : "waiting")
                : s.id === "tasks" ? (plan ? `${spec.done.length} of ${plan.tasks.length} done` : "waiting")
                : s.id === "verify" ? verifyStepperHint : "commit + PR"}</span>
            </li>
          ))}
        </ol>
        <div className="spec-mode" role="group" aria-label="How tasks run">
          <button type="button" className={!spec.autopilot ? "on" : ""} aria-pressed={!spec.autopilot} onClick={() => setSpec({ ...spec, autopilot: false })} title="You start each task">Supervised</button>
          <button type="button" className={spec.autopilot ? "on" : ""} aria-pressed={spec.autopilot} onClick={() => setSpec({ ...spec, autopilot: true })} title="Each task starts when the last one finishes">Autopilot</button>
        </div>
      </div>
      {error && <p className="error small-text" role="alert">{error}</p>}

      <div className="spec-body">
        <section className="spec-doc">
          {!spec.goal ? (
            <form className="spec-start" onSubmit={(e) => { e.preventDefault(); if (goal.trim()) ask(goal.trim()); }}>
              <span className="spec-kicker">New spec</span>
              <h3>What should this session build?</h3>
              <p className="quiet">The agent investigates first and writes requirements, a design and small tasks. Nothing changes until you approve the design.</p>
              <textarea rows={4} dir="auto" value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="Add pinning and an unread filter to the chat list" aria-label="What to build" />
              <button type="submit" className="primary small" disabled={!goal.trim() || running}>Write the spec</button>
            </form>
          ) : !plan ? (
            <div className="spec-wait">
              <span className="spec-kicker">Requirements</span>
              <h3>{running ? "The agent is writing the spec…" : "Waiting for the spec"}</h3>
              <p className="quiet">Goal: {spec.goal}</p>
              {!running && <div className="row"><button type="button" className="ghost small" onClick={() => ask(spec.goal)}>Ask again</button><button type="button" className="ghost small" onClick={() => setSpec({ ...spec, goal: "" })}>Change the goal</button></div>}
            </div>
          ) : (
            <>
              <span className="spec-kicker">{spec.approved ? "Design · approved by you" : "Design · needs your OK"}</span>
              <h3>{plan.title}</h3>
              <details open={!spec.approved}><summary>Requirements</summary><div className="md"><Markdown text={plan.requirements} /></div></details>
              <details open><summary>Design</summary><div className="md"><Markdown text={plan.design} /></div></details>
              {!spec.approved && (
                <div className="spec-approve">
                  <button type="button" className="primary small" disabled={running} onClick={() => { const s = { ...spec, approved: true }; setSpec(s); if (s.autopilot) startTask(s); }}>Approve design</button>
                  <input value={feedback} dir="auto" onChange={(e) => setFeedback(e.target.value)} placeholder="Or ask for changes…" aria-label="Changes to the spec" onKeyDown={(e) => { if (e.key === "Enter") revise(); }} />
                  <button type="button" className="ghost small" disabled={!feedback.trim() || running} onClick={revise}>Send</button>
                </div>
              )}
            </>
          )}
        </section>

        <section className="spec-tasks" aria-label="Tasks">
          <span className="spec-kicker">Tasks{plan ? ` · ${spec.done.length}/${plan.tasks.length}` : ""}</span>
          {!plan && <p className="quiet">Tasks appear once the agent writes the spec.</p>}
          {plan?.tasks.map((t, i) => {
            const done = spec.done.includes(t.id);
            const now = spec.current === t.id || spec.current === `hook:${t.id}`;
            const result = spec.taskStatus?.[t.id];
            const ready = !done && !now && (t.dependsOn ?? []).every((d) => spec.done.includes(d));
            const statusText = done
              ? "done"
              : result && (result.status === "waiting" || result.status === "blocked" || result.status === "unchecked")
                ? specCheckLabel(result.status)
                : now
                  ? (spec.current?.startsWith("hook:") ? "running hooks" : tp.now ?? "working")
                  : ready
                    ? "ready"
                    : `after ${(t.dependsOn ?? []).join(", ")}`;
            return (
              <div key={t.id} className={`spec-task${done ? " done" : ""}${now ? " now" : ""}${result?.status === "blocked" ? " blocked" : ""}${result?.status === "waiting" ? " waiting" : ""}`}>
                <i className={`spec-chk${done ? " ok" : now ? " now" : ""}`} aria-hidden />
                <span className="spec-task-title">
                  {i + 1}. {t.title}
                  {t.verify && <small className="mono">{t.verify}</small>}
                  {result && !done && result.detail && result.status !== "running" && (
                    <small className="spec-task-note">{result.detail}</small>
                  )}
                </span>
                <small>{statusText}</small>
                {done && <button type="button" className="link small" onClick={() => setSpec({ ...spec, done: spec.done.filter((x) => x !== t.id), verified: false })} title="Mark not done">Undo</button>}
              </div>
            );
          })}
          {verifyState && verifyState.status === "out-of-date" && (
            <div className="spec-stale-card" role="alert">
              <div className="spec-stale-main">
                <span className="spec-kicker">Code review / revision {shortOutputVersion(verifyState.outputVersion)}</span>
                <h4>The files changed after review</h4>
                <p className="quiet">{verifyState.detail}</p>
                <div className="row">
                  <button type="button" className="primary small" disabled={running} onClick={() => startVerify(spec)}>Run checks again</button>
                </div>
              </div>
              <dl className="spec-stale-evidence">
                <dt>Last check</dt><dd className="ok">{shortOutputVersion(spec.verifiedVersion)} passed</dd>
                <dt>Current files</dt><dd className="warn">{shortOutputVersion(verifyState.outputVersion)} unchecked</dd>
                <dt>Approval</dt><dd className="warn">Paused</dd>
                <dt>Delivery</dt><dd>Unsent</dd>
              </dl>
            </div>
          )}
          {verifyState && verifyState.status !== "running" && verifyState.status !== "out-of-date" && (
            <div className={`spec-verify-status status-${verifyState.status}`} role="status" aria-live="polite">
              <div className="spec-verify-head">
                <strong className="spec-verify-badge">{specCheckLabel(verifyState.status)}</strong>
                {verifyState.status === "ready-for-review" && (
                  <span className="mono quiet">version {shortOutputVersion(verifyState.outputVersion)}</span>
                )}
              </div>
              <p>{verifyState.detail}</p>
              {verifyState.waitingRequest && (
                <p className="quiet">{verifyState.waitingRequest.tool}: {verifyState.waitingRequest.summary}</p>
              )}
              {verifyState.errors && verifyState.errors.length > 0 && (
                <ul className="spec-verify-errors">
                  {verifyState.errors.map((line, idx) => <li key={idx} className="mono">{line}</li>)}
                </ul>
              )}
            </div>
          )}
          {plan && spec.approved && (
            <div className="spec-actions">
              {stage === "tasks" && !spec.current && <button type="button" className="primary small" disabled={running} onClick={() => startTask(spec)}>Run next task</button>}
              {stage === "verify" && !spec.current && (
                <button type="button" className="primary small" disabled={running} onClick={() => startVerify(spec)}>
                  {verifyState?.status === "out-of-date" || verifyState?.status === "blocked" ? "Rerun verification" : "Verify everything"}
                </button>
              )}
              {stage === "ship" && !spec.current && hookPrompt(hooks, "before-ship") && (
                <button type="button" className="ghost small" disabled={running} onClick={() => startAttempt(spec, "hook:ship", hookPrompt(hooks, "before-ship")!)}>Run ship hooks</button>
              )}
              {spec.current && <span className="quiet">{session.state === "needs-you" ? "Waiting for your input" : running ? "Working…" : "Waiting for the agent"}</span>}
              {spec.current && !running && <button type="button" className="link small" onClick={() => setSpec({ ...spec, current: null, activeAttempt: null })}>Unstick</button>}
            </div>
          )}
          {stage === "ship" && <ShipBar session={session} />}
        </section>
      </div>

      <div className="spec-foot">
        <section className="spec-box">
          <span className="spec-kicker">Hooks</span>
          {CODE_HOOKS.map((h) => (
            <label key={h.id} className="spec-hook"><input type="checkbox" checked={hooks.includes(h.id)} disabled={!session.cwd} onChange={() => toggleHook(h.id)} />{h.label}</label>
          ))}
        </section>
        <section className="spec-box spec-rules">
          <span className="spec-kicker">Rules (steering)</span>
          <RulesPane cwd={session.cwd} />
        </section>
        <section className="spec-box">
          <span className="spec-kicker">Checkpoints · rewind any time</span>
          {checkpoints.length ? (
            <ol className="spec-cps">
              {[...checkpoints].reverse().map((c, i, all) => (
                <li key={c.hash}>
                  <i className={i === all.length - 1 ? "on" : ""} aria-hidden />
                  <span>{i === 0 ? "Session start" : `Turn ${i}`} · {relTime(c.at)}</span>
                  {rewind === c.hash
                    ? <span className="row"><button type="button" className="primary small" onClick={() => void doRewind(c.hash)}>Rewind</button><button type="button" className="ghost small" onClick={() => setRewind(null)}>Cancel</button></span>
                    : <button type="button" className="link small" onClick={() => setRewind(c.hash)}>Rewind here</button>}
                </li>
              ))}
            </ol>
          ) : <p className="quiet">{!session.cwd ? "This session has no folder." : isGit ? "A checkpoint is taken at each turn." : "This folder is not a git repo, so checkpoints are off."}</p>}
        </section>
      </div>
      {composer}
    </div>
  );
}

type Card = { s: Session; stat: DiffStat | undefined; review: boolean };

/** Every coding agent at once (Antigravity-style manager): progress, worktree, review queue, and dispatch. */
export function AgentManagerView({ sessions, profiles, onOpen, onReview, header }: {
  sessions: Session[]; profiles: Profile[]; onOpen: (threadId: string) => void; onReview: (threadId: string) => void; header: ReactNode;
}) {
  const allRows = useKerr((s) => s.rows);
  const stats = useDiffStats(sessions.map((s) => s.cwd));
  const [reviewed, setReviewed] = useState(readReviewed);
  const [queue, setQueue] = useState<QueuedTask[]>([]);
  const [receipts, setReceipts] = useState<QueuedTask[]>([]);
  const [confirm, setConfirm] = useState<{ id: string; kind: "merge" | "discard" } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const reloadQueue = useCallback(() => {
    void serverManagerQueueApi.list().then(
      (snap) => { setQueue(snap.tasks); setReceipts(snap.receipts); },
      () => undefined,
    );
  }, []);

  useEffect(() => {
    void migrateLegacyLocalQueue().finally(reloadQueue);
    const onChanged = () => reloadQueue();
    window.addEventListener(QUEUE_CHANGED_EVENT, onChanged);
    const t = window.setInterval(reloadQueue, 4000);
    return () => {
      window.removeEventListener(QUEUE_CHANGED_EVENT, onChanged);
      window.clearInterval(t);
    };
  }, [reloadQueue]);

  const profileName = (id: string) => profiles.find((p) => p.id === id)?.name ?? "Agent";
  const cards: Card[] = sessions.map((s) => {
    const stat = s.cwd ? stats[s.cwd] : undefined;
    const review = s.state !== "running" && !!stat && stat.files > 0 && s.updatedAt > (reviewed[s.threadId] ?? 0);
    return { s, stat, review };
  }).sort((a, b) => Number(b.review) - Number(a.review) || Number(b.s.state === "running") - Number(a.s.state === "running") || b.s.updatedAt - a.s.updatedAt);
  const running = cards.filter((c) => c.s.state === "running").length;
  const toReview = cards.filter((c) => c.review).length;

  const merge = async (s: Session) => {
    setBusy(s.threadId);
    try {
      const out = await post<{ branch: string; into: string }>("/api/kerr/git/merge", { cwd: s.cwd });
      toast(`Merged ${out.branch} into ${out.into}`);
      setReviewed(markReviewed(s.threadId, Date.now()));
    } catch (e) { toast(e instanceof Error ? e.message : String(e), { tone: "error" }); }
    finally { setBusy(null); }
  };
  const discard = async (s: Session) => {
    if (!s.cwd) return;
    setBusy(s.threadId);
    try {
      const view = await fetch(`/api/kerr/changes?${new URLSearchParams({ bot: s.profileId, thread: s.threadId, cwd: s.cwd, whole: "1" })}`).then((r) => r.json()) as { checkpoints?: { hash: string }[] };
      const first = view.checkpoints?.at(-1)?.hash;
      if (!first) throw new Error("No checkpoint for this session yet, so there is nothing to undo to.");
      await post("/api/kerr/changes/restore", { bot: s.profileId, cwd: s.cwd, hash: first });
      toast("Undid every change this session made");
      setReviewed(markReviewed(s.threadId, Date.now()));
    } catch (e) { toast(e instanceof Error ? e.message : String(e), { tone: "error" }); }
    finally { setBusy(null); }
  };

  const startQueuedNow = async (q: QueuedTask) => {
    setBusy(q.id);
    try {
      const claimed = await serverManagerQueueApi.claim(q.id);
      if (!claimed.ok) {
        toast(claimed.error ?? "This queued task is already being dispatched.", { tone: "error" });
        reloadQueue();
        return;
      }
      try {
        const receipt = await sendWithReceipt(claimed.task.profileId, claimed.task.threadId, claimed.task.prompt, claimed.task.sendId);
        await serverManagerQueueApi.ack(claimed.task.id, receipt.receiptId);
        toast("Dispatched queued task");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await serverManagerQueueApi.fail(claimed.task.id, msg).catch(() => undefined);
        toast(`Could not start queued task (kept in queue): ${msg}`, { tone: "error" });
      }
      notifyQueueChanged();
      reloadQueue();
    } finally {
      setBusy(null);
    }
  };

  const cancelQueued = async (id: string) => {
    setBusy(id);
    try {
      await serverManagerQueueApi.cancel(id);
      notifyQueueChanged();
      reloadQueue();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), { tone: "error" });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="agent-manager">
      {header}
      <div className="am-head">
        <span className="pill-stat">{running} running</span>
        {toReview > 0 && <span className="pill-stat warn">{toReview} to review</span>}
        {queue.length > 0 && <span className="pill-stat">{queue.length} queued</span>}
        {receipts.length > 0 && <span className="pill-stat">{receipts.length} dispatched</span>}
      </div>
      <div className="am-grid">
        {cards.map(({ s, stat, review }) => {
          const rows = allRows[s.threadId];
          const tp = todoProgress(rows ? latestTodos(rows) : null);
          const pct = s.state === "running" ? (tp.total ? Math.max(0.08, tp.done / tp.total) : 0.35) : review || s.state === "idle" ? 1 : 0.5;
          const name = profileName(s.profileId);
          return (
            <article key={s.threadId} className={`am-card state-${s.state}${review ? " review" : ""}`}>
              <button type="button" className="am-open" onClick={() => onOpen(s.threadId)} aria-label={`Open ${s.title}`}>
                <header>
                  <i className="am-dot" style={{ "--c": signatureColor(name, 62) } as CSSProperties} aria-hidden />
                  <b>{s.title || "Untitled session"}</b>
                  <small>{s.state === "running" ? `${name} · working` : s.state === "needs-you" ? "Waiting" : s.state === "failed" ? "Blocked" : review ? "to review" : "idle"} · {relTime(s.updatedAt)}</small>
                </header>
                <span className="am-bar"><i style={{ width: `${Math.round(pct * 100)}%` }} /></span>
                <span className="am-line">{tp.now ?? (s.state === "running" ? "Working…" : tp.total ? `Plan ${tp.done}/${tp.total}` : name)}</span>
                <span className="am-chips">
                  {stat?.branch && <span className="mono">{stat.branch}</span>}
                  {stat && stat.files > 0 && <span><em className="add">+{stat.added}</em> <em className="del">−{stat.removed}</em> · {stat.files} files</span>}
                  {tp.total > 0 && <span>Plan {tp.done}/{tp.total}</span>}
                  {!s.cwd && <span>chat only</span>}
                </span>
              </button>
              <div className="am-actions">
                {s.state === "running" && <button type="button" className="ghost small" onClick={() => void interrupt(s.profileId, s.threadId)}>Stop</button>}
                {review && (confirm?.id === s.threadId ? (
                  <span className="am-confirm">
                    <span className="quiet">{confirm.kind === "merge" ? "Merge into your main checkout?" : "Undo every change this session made?"}</span>
                    <button type="button" className="primary small" disabled={busy === s.threadId} onClick={() => { const k = confirm.kind; setConfirm(null); void (k === "merge" ? merge(s) : discard(s)); }}>Yes</button>
                    <button type="button" className="ghost small" onClick={() => setConfirm(null)}>Cancel</button>
                  </span>
                ) : (
                  <>
                    <button type="button" className="primary small" onClick={() => onReview(s.threadId)}>Review diff</button>
                    <button type="button" className="ghost small" disabled={busy === s.threadId} onClick={() => setConfirm({ id: s.threadId, kind: "merge" })}>Merge</button>
                    <button type="button" className="ghost small" disabled={busy === s.threadId} onClick={() => setConfirm({ id: s.threadId, kind: "discard" })}>Discard</button>
                    <button type="button" className="link small" onClick={() => setReviewed(markReviewed(s.threadId, Date.now()))}>Looks good</button>
                  </>
                ))}
              </div>
            </article>
          );
        })}
        {queue.map((q) => {
          const after = sessions.find((s) => s.threadId === q.afterThreadId);
          const own = sessions.find((s) => s.threadId === q.threadId);
          const isPaused = q.status === "paused";
          const modeLabel = q.trigger === "after-any" ? "after any outcome" : "after success";
          return (
            <article key={q.id} className={`am-card queued${isPaused ? " paused" : ""}`}>
              <div className="am-open">
                <header>
                  <i className="am-dot" aria-hidden />
                  <b>{own?.title ?? "Queued task"}</b>
                  <small>{isPaused ? "Paused" : q.status === "dispatching" ? "Starting…" : "Queued"} · {modeLabel} · {relTime(q.at)}</small>
                </header>
                <span className="am-bar"><i style={{ width: isPaused ? "12%" : "4%" }} /></span>
                <span className="am-line">
                  {q.lastError
                    ? `Retained after failed send: ${q.lastError}`
                    : q.pauseReason
                      ? q.pauseReason
                      : `Starts ${modeLabel} of “${after?.title ?? "prerequisite session"}”`}
                </span>
              </div>
              <div className="am-actions">
                <button type="button" className="ghost small" disabled={busy === q.id} onClick={() => void startQueuedNow(q)}>
                  {q.lastError ? "Retry now" : "Start now"}
                </button>
                <button type="button" className="link small" disabled={busy === q.id} onClick={() => void cancelQueued(q.id)}>Cancel</button>
              </div>
            </article>
          );
        })}
        {!cards.length && !queue.length && <p className="quiet am-empty">No coding sessions yet. Describe a task below and dispatch it.</p>}
      </div>
      <Dispatch sessions={sessions} profiles={profiles} onQueued={() => { notifyQueueChanged(); reloadQueue(); }} onOpen={onOpen} />
    </section>
  );
}

function Dispatch({ sessions, profiles, onQueued, onOpen }: { sessions: Session[]; profiles: Profile[]; onQueued: () => void; onOpen: (threadId: string) => void }) {
  const [text, setText] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [repo, setRepo] = useState("");
  const [agents, setAgents] = useState<string[]>(() => profiles.slice(0, 1).map((p) => p.id));
  const [after, setAfter] = useState("");
  const [trigger, setTrigger] = useState<QueueTrigger>("after-success");
  const [busy, setBusy] = useState(false);
  const cwds = useMemo(() => [...new Set(sessions.map((s) => s.cwd).filter((c): c is string => !!c))], [sessions]);
  useEffect(() => { loadProjects(cwds).then((p) => { const git = p.filter((x) => x.git); setProjects(git); setRepo((r) => r || git[0]?.path || ""); }, () => undefined); }, [cwds]);
  const toggle = (id: string) => setAgents((a) => (a.includes(id) ? a.filter((x) => x !== id) : [...a, id]));
  const go = async () => {
    const prompt = text.trim();
    if (!prompt || !agents.length) return;
    setBusy(true);
    const title = shortTitle(prompt);
    const started: string[] = [];
    const depSession = after ? sessions.find((s) => s.threadId === after) : undefined;
    try {
      for (const profileId of agents) {
        const name = profiles.find((p) => p.id === profileId)?.name ?? "agent";
        const label = agents.length > 1 ? `${title} · ${name}` : title;
        const folder = repo ? await isolatedCodeFolder(repo, label) : undefined;
        const threadId = await createSession(profileId, label, folder);
        await markCodeThreads([threadId], repo || undefined).catch(() => undefined);
        if (after) {
          await serverManagerQueueApi.enqueue({
            threadId,
            profileId,
            afterThreadId: after,
            prompt,
            trigger,
            afterBaselineAt: depSession?.updatedAt ?? Date.now(),
          });
        } else {
          await send(profileId, threadId, prompt);
        }
        started.push(threadId);
      }
      toast(after ? `Queued ${started.length} ${started.length === 1 ? "agent" : "agents"} (${trigger === "after-any" ? "after any outcome" : "after success"})` : `Dispatched ${started.length} ${started.length === 1 ? "agent" : "agents"}`);
      setText("");
      onQueued();
      if (started.length === 1 && !after) onOpen(started[0]!);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally { setBusy(false); }
  };
  return (
    <form className="am-dispatch" onSubmit={(e) => { e.preventDefault(); void go(); }}>
      <textarea rows={2} dir="auto" value={text} onChange={(e) => setText(e.target.value)} placeholder="Describe a task to hand off… each agent gets its own separate copy" aria-label="Task to dispatch"
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void go(); } }} />
      <div className="am-dispatch-bar">
        <div className="am-pick" role="group" aria-label="Project">
          <span className="quiet">In</span>
          {projects.length ? projects.slice(0, 4).map((p) => <button key={p.path} type="button" className={repo === p.path ? "on" : ""} aria-pressed={repo === p.path} onClick={() => setRepo(p.path)} title={p.path}>{p.name}</button>)
            : <span className="quiet">its own folder</span>}
        </div>
        <div className="am-pick am-agents" role="group" aria-label="Agents">
          <span className="quiet">Agents</span>
          <span className="am-agents-scroll">
            {profiles.map((p) => <button key={p.id} type="button" className={agents.includes(p.id) ? "on" : ""} aria-pressed={agents.includes(p.id)} onClick={() => toggle(p.id)}>{p.name}</button>)}
          </span>
        </div>
        <div className="am-pick" role="group" aria-label="Start">
          <span className="quiet">Start</span>
          <button type="button" className={!after ? "on" : ""} aria-pressed={!after} onClick={() => { setAfter(""); setTrigger("after-success"); }}>Now</button>
          {sessions.filter((s) => s.state === "running").slice(0, 3).map((s) => (
            <button key={s.threadId} type="button" className={after === s.threadId ? "on" : ""} aria-pressed={after === s.threadId} onClick={() => setAfter(s.threadId)} title={`Start when ${s.title} succeeds`}>after {s.title.slice(0, 18)}</button>
          ))}
        </div>
        {after && (
          <div className="am-pick" role="group" aria-label="Queue condition">
            <span className="quiet">When</span>
            <button type="button" className={trigger === "after-success" ? "on" : ""} aria-pressed={trigger === "after-success"} onClick={() => setTrigger("after-success")} title="Default: run only if the prerequisite succeeds">After success</button>
            <button type="button" className={trigger === "after-any" ? "on" : ""} aria-pressed={trigger === "after-any"} onClick={() => setTrigger("after-any")} title="Cleanup: run after any finished outcome, even on failure">After any outcome</button>
          </div>
        )}
        <button type="submit" className="primary small am-go" disabled={busy || !text.trim() || !agents.length}>{busy ? "Starting…" : agents.length > 1 ? `Dispatch ×${agents.length}` : "Dispatch"}</button>
      </div>
    </form>
  );
}

/**
 * Observes the server-owned Manager queue without running a renderer dispatch timer.
 * The server dispatches follow-up tasks directly from terminal turn outcomes and startup recovery.
 */
export function useQueueRunner(sessions: Session[]): void {
  const connected = useKerr((s) => s.connected);

  useEffect(() => {
    void migrateLegacyLocalQueue().then(() => {
      if (serverManagerQueueApi.reconcile) void serverManagerQueueApi.reconcile().catch(() => undefined);
      notifyQueueChanged();
    });
  }, []);

  useEffect(() => {
    if (!connected) return;
    notifyQueueChanged();
  }, [sessions, connected]);
}
