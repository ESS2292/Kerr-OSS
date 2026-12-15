import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  contractProgress,
  createGoalContract,
  MAX_GOAL_CONTRACTS,
  type GoalContract,
  type GoalContractAction,
} from "./goal-contract";
import type { WorkLedgerRecord } from "../shared/work-ledger";

interface GoalContractsPanelProps {
  contracts: GoalContract[];
  onChange: (contracts: GoalContract[]) => void;
  onStart: (contract: GoalContract, action: GoalContractAction) => void;
  workStates?: Readonly<Record<string, WorkLedgerRecord | null>>;
  initialGoalId?: string;
}

interface Draft {
  title: string;
  goal: string;
  checks: string;
  maxTurns: string;
  budget: string;
  gateCommand: string;
  freezePaths: string;
}

const EMPTY_DRAFT: Draft = { title: "", goal: "", checks: "", maxTurns: "8", budget: "0", gateCommand: "", freezePaths: "" };

function checkLabels(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-*]\s*/, "").trim())
    .filter(Boolean);
}

export function GoalContractsPanel({ contracts, onChange, onStart, workStates, initialGoalId }: GoalContractsPanelProps) {
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const id = useId();
  const initialCard = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!initialGoalId || !initialCard.current) return;
    initialCard.current.focus();
    initialCard.current.scrollIntoView?.({ block: "nearest" });
  }, [initialGoalId]);
  const labels = checkLabels(draft.checks);
  const canCreate = Boolean(draft.title.trim() && draft.goal.trim() && labels.length);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canCreate) return;
    const contract = createGoalContract({
      title: draft.title,
      goal: draft.goal,
      checks: labels,
      maxTurns: Number(draft.maxTurns),
      budget: Number(draft.budget),
      ...(draft.gateCommand.trim() ? { gateCommand: draft.gateCommand.trim() } : {}),
      ...(draft.freezePaths.trim() ? { freezePaths: draft.freezePaths.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) } : {}),
    });
    onChange([contract, ...contracts].slice(0, MAX_GOAL_CONTRACTS));
    setDraft(EMPTY_DRAFT);
  };

  return (
    <section className="goal-contracts" aria-label="Goal contracts">
      <form className="bench-form goal-contract-form" aria-label="New goal contract" onSubmit={submit}>
        <h3>New goal contract</h3>
        <label htmlFor={`${id}-title`}>Title</label>
        <input
          id={`${id}-title`}
          name="title"
          value={draft.title}
          onChange={(event) => setDraft({ ...draft, title: event.target.value })}
          dir="auto"
          required
        />
        <label htmlFor={`${id}-goal`}>Goal</label>
        <textarea
          id={`${id}-goal`}
          name="goal"
          rows={3}
          value={draft.goal}
          onChange={(event) => setDraft({ ...draft, goal: event.target.value })}
          dir="auto"
          required
        />
        <label htmlFor={`${id}-checks`}>Checks (one per line)</label>
        <textarea
          id={`${id}-checks`}
          name="checks"
          rows={4}
          value={draft.checks}
          onChange={(event) => setDraft({ ...draft, checks: event.target.value })}
          aria-describedby={`${id}-checks-hint`}
          dir="auto"
          required
        />
        <p id={`${id}-checks-hint`} className="quiet">Each check must pass before the goal is complete.</p>
        <label htmlFor={`${id}-gate`}>Verification command (optional)</label>
        <input
          id={`${id}-gate`}
          name="gateCommand"
          value={draft.gateCommand}
          onChange={(event) => setDraft({ ...draft, gateCommand: event.target.value })}
          placeholder="pnpm test -- auth"
          dir="auto"
        />
        <label htmlFor={`${id}-freeze`}>Frozen verification inputs (one per line)</label>
        <textarea
          id={`${id}-freeze`}
          name="freezePaths"
          rows={2}
          value={draft.freezePaths}
          onChange={(event) => setDraft({ ...draft, freezePaths: event.target.value })}
          placeholder={"tests/auth.test.ts\ntests/fixtures"}
          dir="auto"
        />
        <p className="quiet">The goal cannot complete until this command passes. Frozen inputs are checked for changes.</p>
        <div className="row-fields">
          <label htmlFor={`${id}-turns`}>Max turns</label>
          <input
            id={`${id}-turns`}
            name="maxTurns"
            type="number"
            min={1}
            step={1}
            value={draft.maxTurns}
            onChange={(event) => setDraft({ ...draft, maxTurns: event.target.value })}
          />
          <label htmlFor={`${id}-budget`}>Budget (USD)</label>
          <input
            id={`${id}-budget`}
            name="budget"
            type="number"
            min={0}
            step={0.01}
            value={draft.budget}
            onChange={(event) => setDraft({ ...draft, budget: event.target.value })}
          />
        </div>
        <button type="submit" className="primary small" disabled={!canCreate}>Create contract</button>
      </form>

      {contracts.length === 0 ? (
        <p className="quiet">No goal contracts yet.</p>
      ) : (
        <ul className="goal-contract-list">
          {contracts.map((contract) => {
            const progress = contractProgress(contract);
            return (
              <li key={contract.id}>
                <article className="goal-contract-card" aria-label={contract.title} tabIndex={-1}
                  ref={contract.id === initialGoalId ? initialCard : undefined}>
                  <header>
                    <h3>{contract.title}</h3>
                    <span className="tabular-nums">{progress}%</span>
                  </header>
                  <p dir="auto">{contract.goal}</p>
                  <progress max={100} value={progress} aria-label={`${contract.title} progress`}>
                    {progress}%
                  </progress>
                  {contract.checks.length ? (
                    <ul className="goal-check-list">
                      {contract.checks.map((check) => (
                        <li key={check.id} data-status={check.status}>
                          <span dir="auto">{check.label}</span>
                          <span className="quiet">{check.status}</span>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="quiet">No checks.</p>}
                  {contract.gateCommand && (
                    <div className="goal-gate-summary">
                      <span className="quiet">Gate</span>
                      <code>{contract.gateCommand}</code>
                      {contract.freezePaths?.length ? <span className="quiet">Frozen: {contract.freezePaths.join(", ")}</span> : null}
                    </div>
                  )}
                  {contract.threadId && workStates?.[contract.threadId] && (
                    <div className="goal-work-state">
                      <span className="quiet">Phase</span>
                      <strong>{workStates[contract.threadId]!.phase || "working"}</strong>
                      <span className="quiet">Next</span>
                      <span>{workStates[contract.threadId]!.next || "No next step recorded."}</span>
                      {workStates[contract.threadId]!.rejected.length > 0 && (
                        <span className="quiet">Rejected: {workStates[contract.threadId]!.rejected.join(" · ")}</span>
                      )}
                    </div>
                  )}
                  <div className="row-fields" role="group" aria-label={`Actions for ${contract.title}`}>
                    <button type="button" className="primary small" onClick={() => onStart(contract, "start")}>Start</button>
                    <button type="button" className="ghost small" onClick={() => onStart(contract, "pause")}>Pause</button>
                    <button type="button" className="ghost small" onClick={() => onStart(contract, "stop")}>Stop</button>
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
