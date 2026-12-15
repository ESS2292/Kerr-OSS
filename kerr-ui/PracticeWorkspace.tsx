import { Suspense, useState } from "react";
import type { BrainNode } from "./brain-nodes";
import { Brain } from "./lazy-tabs";
import { useDialog } from "./use-dialog";

const NODES: BrainNode[] = [
  { profile: { id: "practice-editor", name: "Avery", title: "Editor", description: "Prepared the handoff",
    engine: "", model: "", approvalMode: "", chief: false, section: "Product", mainThread: "", preview: "", look: { color: "blue" } },
    running: 0, needsYou: true },
  { profile: { id: "practice-reviewer", name: "Morgan", title: "Reviewer", description: "Checked the output",
    engine: "", model: "", approvalMode: "", chief: false, section: "Product", mainThread: "", preview: "", look: { color: "teal" } },
    running: 0, needsYou: false },
];
const STEPS = ["Brain", "Decision", "Output", "Receipt"] as const;
type Step = typeof STEPS[number];

export function PracticeWorkspace({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<Step>("Brain");
  const [mode, setMode] = useState<"2d" | "3d">("3d");
  const [selected, select] = useState<string | null>(null);
  const [model, setModel] = useState("Local sample");
  const [decision, setDecision] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [fallback, setFallback] = useState(false);
  const agent = NODES.find(node => node.profile.id === selected)?.profile;
  useDialog(onClose);

  return <div className="scrim" onMouseDown={onClose}>
    <section className="founder-sheet" role="dialog" aria-modal="true" aria-label="Practice workspace" onMouseDown={event => event.stopPropagation()}>
      <header className="founder-sheet-head"><h2>Practice workspace</h2><button type="button" className="link" onClick={onClose}>Exit sample</button></header>
      <nav className="practice-nav" aria-label="Sample steps">{STEPS.map(item => <button type="button" key={item} className="ghost small"
        aria-current={item === step ? "step" : undefined} onClick={() => setStep(item)}>{item}</button>)}</nav>
      {step === "Brain" ? <div className="founder-split">
        <div className="founder-list-pane">
          <h3>Product team</h3>
          <p className="quiet">Sample agents</p>
          <div role="group" className="founder-actions" aria-label="Sample Brain view">
            {(["3d", "2d"] as const).map(item => <button type="button" className="ghost small" key={item} onClick={() => setMode(item)}
              aria-pressed={item === mode}>{item.toUpperCase()}</button>)}
          </div>
          {fallback && <p role="status" className="quiet">3D is unavailable here. You can explore the same agents in 2D.</p>}
          <div className="practice-brain">
            <Suspense fallback={<p role="status">Loading sample Brain…</p>}>
              <Brain practice nodes={NODES} mode={mode} selectedId={selected} onPick={select}
                onRendererUnavailable={() => { setMode("2d"); setFallback(true); }} />
            </Suspense>
          </div>
        </div>
        <div className="founder-reader">
          {agent ? <section>
            <h3>{agent.name} · {agent.title}</h3>
            <p>{agent.description}. The release notes are ready for a decision.</p>
            <button type="button" className="primary small" onClick={() => setStep("Decision")}>Open sample handoff</button>
          </section> : <section><h3>Release notes handoff</h3><p>Pick Avery or Morgan in the Brain to inspect the handoff.</p></section>}
        </div>
      </div> : <div className="founder-reader">
        {step === "Decision" && <section>
          <h3>Which release notes should the team use?</h3>
          <p>The sample draft separates customer changes from internal notes.</p>
          <div className="founder-actions">
            <label>Sample model{" "}<select value={model} onChange={event => setModel(event.target.value)}>
              <option>Local sample</option><option>Subscription sample</option>
            </select></label>
            <button type="button" className="ghost small" aria-pressed={decision === "Use the draft"} onClick={() => setDecision("Use the draft")}>Use the draft</button>
            <button type="button" className="ghost small" aria-pressed={decision === "Request an edit"} onClick={() => setDecision("Request an edit")}>Request an edit</button>
          </div>
          <p className="quiet" role="status">{decision || "Decision pending"}</p>
          <button type="button" className="primary small" onClick={() => setStep("Output")}>Open sample output</button>
        </section>}
        {step === "Output" && <section>
          <h3>release-notes.md</h3>
          <pre className="practice-file">{"# Release notes\n\n- Added a clearer project overview.\n- Improved keyboard access to the project tools."}</pre>
          <button type="button" className="primary small" disabled={reviewed} onClick={() => setReviewed(true)}>
            {reviewed ? "Version reviewed" : "Mark this version reviewed"}
          </button>
        </section>}
        {step === "Receipt" && <section>
          <h3>Release notes receipt</h3>
          <dl className="usage-grid">
            <dt>Sample model</dt><dd>{model}</dd><dt>Decision</dt><dd>{decision || "Pending"}</dd>
            <dt>Output</dt><dd>release-notes.md · {reviewed ? "Reviewed" : "Unreviewed"}</dd>
            <dt>Model calls</dt><dd>0</dd><dt>Workspace writes</dt><dd>0</dd>
          </dl>
        </section>}
      </div>}
    </section>
  </div>;
}
