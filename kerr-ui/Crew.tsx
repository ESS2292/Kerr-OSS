// Coding crew screens: the team editor for a project, the new-job form, and the job view (split approval, parts,
// final review). The work itself is done by crew-engine.ts through crew-driver.ts.
import { CrewMap } from "./CrewMap";
import { useDialog } from "./use-dialog";
import { useEffect, useState } from "react";
import type { Profile } from "./client";
import { useBilling } from "./use-billing";
import type { Coder, Job, ReviewLevel } from "./crew-engine";
import { dispatch, isDriving, startJob } from "./crew-driver";
import { ModelSelect, type ModelPick } from "./ModelSelect";
import { blockedUnderPlanOnly, crewLine, estimateCrew, unconfirmedPayers } from "./cost-estimates";
import { crewFileName, crewMarkdown } from "./crew-share";
import { finalReview } from "./crew-review";
import { judgeDecision, parseDecision, reviewPacketMarkdown } from "./review-packet";
import { downloadPage } from "./share-page";
import { downloadText } from "./session-export";
import { toast } from "./Toasts";

export type Crew = { coders: string[]; lead: string };

export async function loadCrews(): Promise<Record<string, Crew>> {
  const res = await fetch("/api/kerr/crews");
  const body = await res.json().catch(() => ({})) as { crews?: Record<string, Crew> };
  return body.crews ?? {};
}

export const coderOf = (p: Profile): Coder => ({ id: p.id, name: p.name, model: p.model || "model", engine: p.engine });

const LEVELS: { id: ReviewLevel; label: string; hint: string }[] = [
  { id: "split-and-final", label: "Split + final", hint: "You approve the split and the merged result" },
  { id: "split-only", label: "Split only", hint: "You approve the split; the crew merges on its own" },
  { id: "hands-off", label: "Hands-off", hint: "The crew splits, writes, reviews and merges on its own" },
];

export function TeamEditor({ repo, name, profiles, crew, onClose, onSaved }: { repo: string; name: string; profiles: Profile[]; crew?: Crew; onClose: () => void; onSaved: (crew: Crew | null) => void }) {
  const [coders, setCoders] = useState<string[]>(crew?.coders ?? []);
  const [lead, setLead] = useState(crew?.lead ?? "");
  const [error, setError] = useState<string | null>(null);
  useDialog(onClose);
  const toggle = (id: string) => setCoders((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  const leadOk = coders.includes(lead) ? lead : coders[0] ?? "";
  const save = async (next: Crew | null) => {
    setError(null);
    const res = await fetch("/api/kerr/crews", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo, crew: next }) });
    const body = await res.json().catch(() => ({})) as { crew?: Crew | null; error?: string };
    if (!res.ok) { setError(body.error ?? `${res.status}`); return; }
    onSaved(body.crew ?? null);
  };
  const engineering = profiles.filter((p) => /engineer/i.test(p.section));
  const ordered = [...engineering, ...profiles.filter((p) => !engineering.includes(p))];
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="palette sheet team" role="dialog" aria-modal="true" aria-label={`Team for ${name}`} onMouseDown={(e) => e.stopPropagation()}>
        <h2>Team for {name}</h2>
        <p className="quiet">Pick the coders and the lead who splits the work. Any number of coders; any of them can run any model, picked per part when you approve the split.</p>
        <ul className="team-list">
          {ordered.map((p) => (
            <li key={p.id}>
              <label className="check"><input type="checkbox" checked={coders.includes(p.id)} onChange={() => toggle(p.id)} /> <strong>{p.name}</strong> <span className="mono quiet">{p.model || p.engine}</span></label>
              {coders.includes(p.id) && <label className="lead-pick"><input type="radio" name="lead" checked={leadOk === p.id} onChange={() => setLead(p.id)} /> Lead</label>}
            </li>
          ))}
        </ul>
        {error && <p className="error">{error}</p>}
        <div className="sheet-actions">
          {crew && <button type="button" onClick={() => void save(null)}>Remove team</button>}
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!coders.length} onClick={() => void save({ coders, lead: leadOk })}>Save team</button>
        </div>
      </div>
    </div>
  );
}

export function NewJob({ repo, name, crew, profiles, onClose, onStarted, initialTitle = "", initialRequest = "" }: { repo: string; name: string; crew: Crew; profiles: Profile[]; onClose: () => void; onStarted: (id: string) => void; initialTitle?: string; initialRequest?: string }) {
  const [title, setTitle] = useState(initialTitle);
  const [request, setRequest] = useState(initialRequest);
  const [verificationCommand, setVerificationCommand] = useState("");
  const [journeyCommand, setJourneyCommand] = useState("");
  const [level, setLevel] = useState<ReviewLevel>("split-and-final");
  const [leadModel, setLeadModel] = useState<ModelPick | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useDialog(onClose);
  const members = crew.coders.map((id) => profiles.find((p) => p.id === id)).filter((p): p is Profile => Boolean(p));
  const leadProfile = profiles.find((p) => p.id === crew.lead);
  const { billing, payerOf } = useBilling();
  const seat = (engine: string, model: string) => ({ engine, model, payer: payerOf(engine, model) });
  const leadSeat = leadModel ? { ...seat(leadModel.instanceId, leadModel.model), engine: leadProfile?.engine ?? leadModel.instanceId } : leadProfile ? seat(leadProfile.engine, leadProfile.model) : undefined;
  const estimate = members.length ? estimateCrew(members.map((m) => seat(m.engine, m.model)), leadSeat) : null;
  const billingBlock = billing === "subscriptions-only" && estimate ? blockedUnderPlanOnly(estimate.payers) : [];
  return (
    <div className="scrim" onMouseDown={onClose}>
      <form className="palette sheet" role="dialog" aria-modal="true" aria-label={`Crew job in ${name}`} onMouseDown={(e) => e.stopPropagation()} onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          onStarted(await startJob({ repo, title: title.trim(), request: request.trim() || title.trim(), reviewLevel: level, lead: crew.lead, crew: members.map(coderOf), ...(verificationCommand.trim() ? { verificationCommand: verificationCommand.trim() } : {}), ...(journeyCommand.trim() ? { journeyCommand: journeyCommand.trim() } : {}), ...(leadModel ? { leadModel } : {}) }));
        } catch (failure) {
          setError((failure as Error).message);
          setBusy(false);
        }
      }}>
        <h2>Crew job in {name}</h2>
        <p className="quiet">Lead: {profiles.find((p) => p.id === crew.lead)?.name}. Crew: {members.map((m) => m.name).join(", ")}.</p>
        <label>Job<input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What should the crew build or fix?" /></label>
        <label>Details <small>optional</small><textarea rows={5} value={request} onChange={(e) => setRequest(e.target.value)} placeholder="Context, constraints, how to check it" /></label>
        <label>Integration check <small>optional · runs on the merged checkout</small><input value={verificationCommand} onChange={(e) => setVerificationCommand(e.target.value)} placeholder="e.g. pnpm test" /></label>
        <label>User journey replay <small>optional · runs after integration check</small><input value={journeyCommand} onChange={(e) => setJourneyCommand(e.target.value)} placeholder="e.g. pnpm test:e2e" /></label>
        <small className="quiet">Only enter a command you authorize Kerr to execute. Without one, only Git diff checks run.</small>
        <label>Lead's model for the split<ModelSelect label="Lead's model" value={leadModel ?? undefined} onChange={setLeadModel} /></label>
        <div className="segmented" role="radiogroup" aria-label="Review level">
          {LEVELS.map((l) => <button key={l.id} type="button" role="radio" aria-checked={level === l.id} className={level === l.id ? "on" : ""} title={l.hint} onClick={() => setLevel(l.id)}>{l.label}</button>)}
        </div>
        <small className="quiet">{LEVELS.find((l) => l.id === level)?.hint}</small>
        {estimate && unconfirmedPayers(estimate.payers).length > 0 && <p className="quiet">Kerr can't confirm who pays for {unconfirmedPayers(estimate.payers).map((p) => p.name.replace(/ billing unconfirmed$/, "")).join(", ")}. Check it in Settings › Engines and billing before a long job.</p>}
        {billingBlock.length > 0 && <p className="error" role="alert">Subscription and local only is on: {billingBlock.map((p) => p.name).join(", ")} can't run. Pick a subscription or local model for those members, or allow pay-per-token in Settings › Engines and billing.</p>}
        {estimate && <p className="run-estimate" title="A rough estimate: the lead decides the parts, so this assumes about one per coder, each written and reviewed about 1.5 times. Actual use depends on the job.">{crewLine(estimate)}</p>}
        {error && <p className="error">{error}</p>}
        <div className="sheet-actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy || !title.trim() || !members.length || billingBlock.length > 0}>{busy ? "Starting" : "Start crew"}</button>
        </div>
      </form>
    </div>
  );
}

const STATE_LABEL: Record<Job["state"], string> = {
  planning: "Lead is splitting the job", "split-approval": "Waiting for you to approve the split", working: "Crew is working",
  merging: "Merging the parts", "final-review": "Waiting for your final review", done: "Done", "needs-you": "Needs you", failed: "Failed", cancelled: "Cancelled",
};
const PART_LABEL: Record<string, string> = { waiting: "waiting", writing: "writing", reviewing: "reviewing", revising: "revising", approved: "approved ✓", failed: "failed" };

export function JobView({ job, onOpenThread }: { job: Job; onOpenThread: (threadId: string) => void }) {
  const [changes, setChanges] = useState<Record<string, { writer?: string; reviewer?: string; writerModel?: ModelPick | null; reviewerModel?: ModelPick | null }>>({});
  useEffect(() => { setChanges({}); }, [job.id]);
  const coder = (id: string) => job.crew.find((c) => c.id === id);
  const driving = isDriving(job.id);
  const [actionError, setActionError] = useState<string | null>(null);
  const act = (event: Parameters<typeof dispatch>[1]) => { setActionError(null); void dispatch(job.id, event).catch(e => setActionError(e instanceof Error ? e.message : String(e))); };
  const pick = (partId: string, field: "writer" | "reviewer", value: string) => setChanges((c) => ({ ...c, [partId]: { ...c[partId], [field]: value } }));
  const pickModel = (partId: string, field: "writerModel" | "reviewerModel", value: ModelPick | null) => setChanges((c) => ({ ...c, [partId]: { ...c[partId], [field]: value } }));
  const shown = (partId: string, field: "writerModel" | "reviewerModel", current?: ModelPick) => { const v = changes[partId]?.[field]; return v === null ? undefined : v ?? current; };
  const modelName = (m?: ModelPick) => (m ? m.model.replace(/^[a-z_]+::/, "") : null);
  const review = finalReview(job);
  const recovery = (job as Job & { recovery?: { action: string; status: string; thread?: string }[] }).recovery ?? [];
  const [decisionText, setDecisionText] = useState("");
  const [decisionNote, setDecisionNote] = useState<string | null>(null);

  return (
    <section className="job-view">
      <div className="job-head">
        <p className="crumb">{job.repo}</p>
        <div className="job-share">
          <button className="ghost small" title="Copy the job, its parts, reviews, checks and log as Markdown" onClick={() => { void navigator.clipboard.writeText(crewMarkdown(job)).then(() => toast("Copied the crew job as Markdown"), () => toast("Could not reach the clipboard", { tone: "error" })); }}>Copy as Markdown</button>
          <button className="ghost small" title="Download the crew job as a Markdown file" onClick={() => { downloadText(crewFileName(job), crewMarkdown(job)); toast("Downloaded the crew job"); }}>Download .md</button>
          <button className="ghost small" title="Save the crew job as one web page file you can open in any browser, email or post anywhere" onClick={() => { void downloadPage(crewFileName(job, "html"), job.title, crewMarkdown(job)).then(() => toast("Saved the crew job as a web page"), () => toast("Could not build the web page", { tone: "error" })); }}>Web page</button>
          <button className="ghost small" title="One file for a reviewer outside Kerr, locked to this revision, with a one-line reply format. No workspace access is included." onClick={() => { void downloadPage(crewFileName(job, "html").replace(/\.html$/, "-review.html"), `Review: ${job.title}`, reviewPacketMarkdown(job)).then(() => toast("Saved the review packet"), () => toast("Could not build the review packet", { tone: "error" })); }}>Review packet</button>
        </div>
      </div>
      <h1>{job.title}</h1>
      <p className={`job-state ${job.state}`}>{STATE_LABEL[job.state]}{!driving && job.state !== "done" && job.state !== "cancelled" ? " · legacy job (read-only; start a new crew job)" : ""}</p>
      {job.blocker && <p className="needs">{job.blocker}</p>}
      {recovery.length > 0 && (
        <div className="job-recovery">
          <strong>Left after the restart</strong>
          <ul>{recovery.map((r, i) => <li key={i}>{r.action} · {r.status === "running" ? "was running; its result is unknown" : "never ran"}{r.thread ? <> · <button className="link" onClick={() => onOpenThread(r.thread!)}>open its thread</button></> : null}</li>)}</ul>
        </div>
      )}
      {actionError && <p className="error">{actionError}</p>}

      <CrewMap job={job} />
      {review.overlaps.length > 0 && (
        <div className="crew-overlap-alert" role="status" data-testid="crew-overlap-alert">
          <strong>Overlapping files across branches ({review.overlaps.length})</strong>
          <ul>
            {review.overlaps.map((item) => (
              <li key={item.file}><code>{item.file}</code> · touched by {item.owners.join(", ")}</li>
            ))}
          </ul>
        </div>
      )}
      <table className="table parts">
        <thead><tr><th>Part</th><th>Writer</th><th>Reviewer</th><th>State</th></tr></thead>
        <tbody>
          {job.parts.map((p) => (
            <tr key={p.id}>
              <td><strong>{p.title}</strong>{p.detail && <small className="quiet part-detail">{p.detail}</small>}{Boolean(p.dependsOn?.length) && <small className="quiet part-detail">Depends on: {p.dependsOn?.map((id) => job.parts.find((x) => x.id === id)?.title ?? id).join(", ")}</small>}{p.acceptance?.map((a, i) => <small key={i} className="quiet part-detail">Criterion: {a}</small>)}{Boolean(p.files?.length) && <small className="quiet part-detail">Owns: {p.files!.slice(0, 6).join(", ")}{p.files!.length > 6 ? ` and ${p.files!.length - 6} more` : ""}</small>}</td>
              <td>
                {job.state === "split-approval" ? (
                  <div className="pick-pair">
                    <select value={changes[p.id]?.writer ?? p.writer} onChange={(e) => pick(p.id, "writer", e.target.value)}>{job.crew.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                    <ModelSelect label={`Model for ${p.title}`} value={shown(p.id, "writerModel", p.writerModel)} onChange={(v) => pickModel(p.id, "writerModel", v)} />
                  </div>
                ) : <>{p.writerThread ? <button className="link" onClick={() => onOpenThread(p.writerThread!)}>{coder(p.writer)?.name}</button> : coder(p.writer)?.name}<small className="quiet model-note">{modelName(p.writerModel) ?? coder(p.writer)?.model}</small></>}
              </td>
              <td>
                {job.state === "split-approval" ? (
                  <div className="pick-pair">
                    <select value={changes[p.id]?.reviewer ?? p.reviewer} onChange={(e) => pick(p.id, "reviewer", e.target.value)}>{job.crew.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                    <ModelSelect label={`Review model for ${p.title}`} value={shown(p.id, "reviewerModel", p.reviewerModel)} onChange={(v) => pickModel(p.id, "reviewerModel", v)} />
                  </div>
                ) : <>{p.reviewerThread && p.reviewerThread !== "pending-reviewer" ? <button className="link" onClick={() => onOpenThread(p.reviewerThread!)}>{coder(p.reviewer)?.name}</button> : coder(p.reviewer)?.name}<small className="quiet model-note">{modelName(p.reviewerModel) ?? coder(p.reviewer)?.model}</small></>}
              </td>
              <td className={`part-state ${p.state}`}>{PART_LABEL[p.state]}{p.rounds ? ` · round ${p.rounds + 1}` : ""}{p.score !== undefined && <span className={`part-score s${p.score >= 8 ? "hi" : p.score >= 5 ? "mid" : "lo"}`} title="The reviewer's rating of this work">{p.score}/10</span>}</td>
            </tr>
          ))}
          {!job.parts.length && <tr><td colSpan={4} className="quiet">{job.leadThread ? <button className="link" onClick={() => onOpenThread(job.leadThread!)}>Watch the lead split the job</button> : "Starting"}</td></tr>}
        </tbody>
      </table>

      <div className="job-actions">
        {job.state === "split-approval" && <button className="primary" disabled={!driving} onClick={() => act({ type: "approveSplit", changes })}>Approve split and start</button>}
        {job.state === "final-review" && job.jobThread && <button className="ghost" onClick={() => onOpenThread(job.jobThread!)}>Open the merged result</button>}
        {(job.state === "final-review" || job.state === "needs-you") && job.mergeWorktree && <button className="ghost" disabled={!driving} onClick={() => act({ type: "recheckMerge" })}>Recheck merged</button>}
        {job.state === "final-review" && <button className="primary" disabled={!driving || Boolean(review.blocked)} title={review.blocked ?? undefined} onClick={() => act({ type: "approveFinal" })}>Approve</button>}
        {job.state === "done" && job.jobThread && <button className="ghost" onClick={() => onOpenThread(job.jobThread!)}>Open the job session (PR from its git bar)</button>}
        {job.state === "needs-you" && <button className="primary" disabled={!driving} onClick={() => act({ type: "retry" })}>Retry</button>}
        {!["done", "cancelled"].includes(job.state) && <button className="ghost danger" disabled={!driving} onClick={() => act({ type: "cancel" })}>Cancel job</button>}
      </div>

      {(job.state === "final-review" || job.state === "done") && job.parts.length > 0 && (
        <div className="final-review">
          <h3>Final review</h3>
          {review.blocked && <p className="error" role="alert">{review.blocked}</p>}
          <ul>{review.rows.map((r) => <li key={r.part}><strong>{r.part}</strong> · written by {r.writer} ({r.writerModel}) · reviewed by {r.reviewer} ({r.reviewerModel}){r.independent ? "" : " · not an independent review"}{r.dependsOn.length ? ` · after ${r.dependsOn.join(", ")}` : ""}{r.commit ? <> · commit <code>{r.commit.slice(0, 12)}</code></> : ""}</li>)}</ul>
          <p className="quiet">{review.testedCommit ? <>Checks passed on <code>{review.testedCommit.slice(0, 12)}</code>.</> : "No check recorded a tested commit."}</p>
          {(review.testedTreeHash || review.offeredTreeHash) && (
            <p className={review.treeMatches ? "quiet" : "error"} data-testid="crew-tree-match">
              Tested tree <code>{(review.testedTreeHash ?? "none").slice(0, 12)}</code> · Offered tree <code>{(review.offeredTreeHash ?? "none").slice(0, 12)}</code> · {review.treeMatches ? "Files match verified tree" : "Files changed after check; recheck required"}
            </p>
          )}
          <label>Reviewer's decision <small>paste the one-line reply from a review packet</small>
            <span className="row"><input value={decisionText} onChange={(e) => setDecisionText(e.target.value)} placeholder="DECISION: approve · REVISION: … · NOTE: …" />
              <button type="button" className="ghost small" disabled={!decisionText.trim()} onClick={() => { const d = parseDecision(decisionText); setDecisionNote(d ? judgeDecision(job, d).message : "That reply is not in the packet's decision format."); }}>Check</button></span>
          </label>
          {decisionNote && <p className="quiet" role="status">{decisionNote}</p>}
        </div>
      )}
      {Boolean(job.verification?.length) && <><h3>Verification evidence</h3><ul>{job.verification?.map((v, i) => <li key={i}>{v.ok ? "Passed" : "Failed"} · {v.stage} · {v.durationMs} ms{v.timedOut ? " · timeout" : ""}</li>)}</ul></>}
      {job.state === "done" && !job.verificationCommand && <p className="quiet">No project test command was configured; automated checks were limited to Git diff validation.</p>}
      <h3>Log</h3>
      <ol className="job-log">{[...job.log].reverse().map((l, i) => <li key={i}><time>{new Date(l.at).toLocaleTimeString()}</time> {l.text}</li>)}</ol>
    </section>
  );
}
