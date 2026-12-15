// "What would settle this?": turn two disagreeing answers into one small, falsifiable test. Nothing runs and no Code
// project is made until the person sends the plan there.
import { useEffect, useState } from "react";
import type { Question } from "./chats-client";
import { discardExperiment, experimentClaimKeys, experimentPlan, experimentReady, proposeExperiment, readExperiments, recordExperimentOutcome, resultLine, saveExperiment, type Experiment, type ExperimentObservation, type ExperimentResult } from "./experiments";
import { FROM_CHATS_EVENT } from "./ops";
import "./decision-experiments.css";

export const EXPERIMENT_RESULT_LABEL: Record<ExperimentResult, string> = {
  pending: "Unresolved", "supports-a": "Favors A", "supports-b": "Favors B", inconclusive: "Inconclusive",
};

export function ExperimentPanel({ chatId, q, nameOf, openRequest = 0 }: { chatId: string; q: Question; nameOf: (key: string) => string; openRequest?: number }) {
  const answered = experimentClaimKeys(q.posts);
  const [list, setList] = useState<Experiment[]>(() => readExperiments(chatId).filter((x) => x.questionId === q.id));
  const [pair, setPair] = useState<[string, string]>([answered[0] ?? "", answered[1] ?? ""]);
  const current = list[0];
  const [expanded, setExpanded] = useState(Boolean(current));
  const [source, setSource] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [observation, setObservation] = useState<ExperimentObservation>(() => {
    const last = current?.revisions?.at(-1);
    return { result: last?.result ?? current?.result ?? "pending",
      measured: last?.measured ?? current?.note ?? "", evidence: last?.evidence ?? "", followUp: last?.followUp ?? "" };
  });
  useEffect(() => { if (openRequest) setExpanded(true); }, [openRequest]);
  if (answered.length < 2 && !current) return null;
  const put = (x: Experiment): boolean => {
    try { setList(saveExperiment(x).filter((e) => e.questionId === q.id)); setError(""); return true; }
    catch { setError("Couldn’t save the experiment on this device."); return false; }
  };
  const field = (key: "test" | "variable" | "passCondition" | "owner", label: string, hint: string) => (
    <label>{label}<input value={current![key] ?? ""} placeholder={hint} maxLength={2000} onChange={(e) => put({ ...current!, [key]: e.target.value })} /></label>
  );
  const post = source ? q.posts.find(candidate => candidate.id === source && !candidate.failed) : undefined;
  const haveEvidence = Boolean(observation.measured.trim() && observation.evidence.trim());
  return (
    <details className="experiment" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>Decision experiment</summary>
      {!current ? (
        <div className="experiment-pick">
          <p className="quiet">Pick two answers that disagree. Kerr sets up one small test; nothing runs until you send it.</p>
          {[0, 1].map((i) => (
            <select key={i} aria-label={i ? "Claim B" : "Claim A"} value={pair[i]} onChange={(e) => setPair((p) => (i ? [p[0], e.target.value] : [e.target.value, p[1]]))}>
              {answered.map((k) => <option key={k} value={k}>{nameOf(k)}</option>)}
            </select>
          ))}
          <button type="button" className="ghost small" disabled={pair[0] === pair[1]} onClick={() => { const x = proposeExperiment(chatId, q.id, q.posts, pair[0], pair[1]); if (x) put(x); }}>Set up a test</button>
        </div>
      ) : (
        <div className="experiment-body">
          <dl>
            {current.claims.map((claim, index) => <div key={claim.postId}>
              <dt>Claim {index ? "B" : "A"} · {nameOf(claim.memberKey)}</dt>
              <dd>{claim.text} <button type="button" className="link small" onClick={() => setSource(claim.postId)}>Open claim {index ? "B" : "A"} source</button></dd>
            </div>)}
          </dl>
          {source && <section aria-label="Claim source" className="experiment-source">
            <button type="button" className="link small" onClick={() => setSource(null)}>Close source</button>
            {post ? <blockquote>{post.text}</blockquote> : <p className="quiet">The original reply is unavailable.</p>}
          </section>}
          {field("owner", "Owner", "Who will check this?")}
          {field("test", "Test", "e.g. Replay the same search with rendering disabled")}
          {field("variable", "Change only", "The one variable that separates A from B")}
          {field("passCondition", "Expected result", "e.g. If disabling rendering removes the delay, B leads")}
          <fieldset className="experiment-result">
            <legend>Result</legend>
            {(Object.keys(EXPERIMENT_RESULT_LABEL) as ExperimentResult[]).map((r) => (
              <label key={r}><input type="radio" name={`x-${current.id}`} checked={observation.result === r} onChange={() => { setObservation({ ...observation, result: r }); setSaved(false); }} /> {EXPERIMENT_RESULT_LABEL[r]}</label>
            ))}
          </fieldset>
          {([["measured", "Measured result"], ["evidence", "Result evidence"], ["followUp", "Follow-up"]] as const).map(([key, label]) => <label key={key}>
            {label}<textarea aria-label={label} rows={2} maxLength={8000} value={observation[key]}
              onChange={event => { setObservation({ ...observation, [key]: event.target.value }); setSaved(false); }} />
          </label>)}
          <button type="button" className="ghost small"
            disabled={!experimentReady(current) || (observation.result !== "pending" && !haveEvidence)}
            onClick={() => setSaved(put(recordExperimentOutcome(current, observation)))}>Save outcome</button>
          {saved && <p role="status" className="quiet">Outcome saved.</p>}
          {current.revisions?.length ? <ol className="experiment-history" aria-label="Outcome history">
            {[...current.revisions].reverse().map(revision => <li key={revision.revision}>
              <strong>Revision {revision.revision} · {EXPERIMENT_RESULT_LABEL[revision.result]}</strong>
              <small className="quiet">{new Date(revision.at).toLocaleString()}{revision.owner ? ` · ${revision.owner}` : ""}</small>
              <dl><dt>Expected</dt><dd>{revision.expected || "Unrecorded"}</dd>
                <dt>Measured</dt><dd>{revision.measured || "Unrecorded"}</dd>
                <dt>Evidence</dt><dd>{revision.evidence || "Unrecorded"}</dd>
                <dt>Follow-up</dt><dd>{revision.followUp || "None"}</dd></dl>
            </li>)}
          </ol> : null}
          <p className="quiet">{resultLine(current, nameOf)}</p>
          <div className="answer-actions">
            <button type="button" className="primary small" disabled={!experimentReady(current)} title={experimentReady(current) ? "Start a Code session that runs this test" : "Fill in the test, the one variable and how to decide"}
              onClick={() => window.dispatchEvent(new CustomEvent(FROM_CHATS_EVENT, { detail: { question: q.text, answer: experimentPlan(current, nameOf), queue: false } }))}>Run this in Code</button>
            {!current.revisions?.length && <button type="button" className="ghost small" onClick={() => {
              try { setList(discardExperiment(chatId, current.id).filter(x => x.questionId === q.id)); setSource(null); setError(""); }
              catch { setError("Couldn’t discard the experiment."); }
            }}>Discard</button>}
          </div>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
