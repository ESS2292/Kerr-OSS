import { useCallback, useEffect, useReducer, useState } from "react";
import type { Chat, ChatSummary } from "./chats-client";
import { EXPERIMENTS_CHANGED, experimentClaimKeys, readExperiments } from "./experiments";
import { EXPERIMENT_RESULT_LABEL } from "./ExperimentPanel";

interface OfflineTrialView {
  id: string;
  kind: "harness2-ablation" | "harnessmm-skip" | "autosaddler-transfer" | "harnessflow-search";
  title: string;
  status: "evaluated" | "blocked" | "adopted" | "rolled-back";
  eligibleForAdoption: boolean;
  recommendedCandidateId: string | null;
  recommendedScope: "reject" | "project-local" | "global";
  blockReasons: string[];
  rollbackTested: boolean;
  rollbackEvidence?: {
    appliedSha256: string;
    restoredSha256: string;
    expectedBaselineSha256: string;
    behaviorMatched: boolean;
  };
  adoptedBy?: string;
  adoptedScope?: string;
  contract: { model: string; maxSpendUsd: number; evaluatorHash: string; strategicLeadId: string };
}

const TRIAL_KIND_LABEL: Record<OfflineTrialView["kind"], string> = {
  "harness2-ablation": "Harness² ablation",
  "harnessmm-skip": "HarnessMM skip",
  "autosaddler-transfer": "AutoSaddler transfer",
  "harnessflow-search": "HarnessFlow search",
};

export function DecisionExperimentLedger({ rooms, chat, onSelect, onClose }: {
  rooms: readonly ChatSummary[];
  chat: Chat | null;
  onSelect: (chatId: string, questionId: string) => void;
  onClose: () => void;
}) {
  const [, refresh] = useReducer((value: number) => value + 1, 0);
  const [offlineTrials, setOfflineTrials] = useState<OfflineTrialView[]>([]);
  const [trialError, setTrialError] = useState("");

  const loadOfflineTrials = useCallback(() => {
    if (typeof fetch !== "function") return;
    fetch("/api/kerr/pilot/trials")
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { trials?: OfflineTrialView[] } | null) => {
        if (Array.isArray(body?.trials)) setOfflineTrials(body.trials);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    window.addEventListener(EXPERIMENTS_CHANGED, refresh);
    window.addEventListener("storage", refresh);
    loadOfflineTrials();
    return () => {
      window.removeEventListener(EXPERIMENTS_CHANGED, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [loadOfflineTrials]);

  const runTrialAction = async (payload: Record<string, unknown>) => {
    setTrialError("");
    try {
      const r = await fetch("/api/kerr/pilot/trials", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await r.json().catch(() => ({})) as { error?: string };
      if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
      loadOfflineTrials();
    } catch (err) {
      setTrialError(err instanceof Error ? err.message : String(err));
    }
  };

  const visible = new Map(rooms.map(room => [room.id, room.title]));
  if (chat) visible.set(chat.id, chat.title);
  const entries = Array.from(visible).flatMap(([chatId, title]) =>
    readExperiments(chatId).map(experiment => ({ ...experiment, title })),
  ).sort((a, b) => (b.revisions?.at(-1)?.at ?? b.at) - (a.revisions?.at(-1)?.at ?? a.at));
  const planned = new Set(entries.filter(record => record.chatId === chat?.id).map(record => record.questionId));
  const eligible = chat?.questions.filter(q => q.state !== "running" && !planned.has(q.id)
    && experimentClaimKeys(q.posts).length >= 2) ?? [];

  return <section className="experiment-ledger" aria-label="Decision experiments">
    <header className="experiment-ledger-head">
      <h2>Decision experiments</h2>
      <button type="button" className="link" onClick={onClose}>Close</button>
    </header>
    {entries.length ? <ol className="experiment-ledger-list">{entries.map(record => <li key={record.id}>
      <button className="link" type="button" onClick={() => onSelect(record.chatId, record.questionId)}>{record.test || "Untitled experiment"}</button>
      <small className="quiet">{record.title} · {record.owner?.trim() || "No owner"} · {EXPERIMENT_RESULT_LABEL[record.result] ?? "Unresolved"}</small>
    </li>)}</ol> : <p className="quiet">No experiments saved yet.</p>}
    {chat && eligible.length ? <section>
      <h3>Questions you can test</h3>
      <ul className="experiment-ledger-list">{eligible.map(question => <li key={question.id}>
        <button type="button" className="link" onClick={() => onSelect(chat.id, question.id)}>{question.text}</button>
      </li>)}</ul>
    </section> : <p className="quiet">Open a Chats result with two completed answers to start an experiment.</p>}
    {offlineTrials.length > 0 && (
      <section data-testid="offline-trials-ledger">
        <h3>Offline learning trials (private copy)</h3>
        {trialError && <p className="error small-text">{trialError}</p>}
        <ul className="experiment-ledger-list">
          {offlineTrials.map((trial) => (
            <li key={trial.id}>
              <div>
                <strong>{trial.title}</strong>
                <small className="quiet"> · {TRIAL_KIND_LABEL[trial.kind]} · {trial.status} · scope: {trial.adoptedScope ?? trial.recommendedScope}</small>
              </div>
              <small className="quiet">
                Frozen: {trial.contract.model} · cap ${trial.contract.maxSpendUsd.toFixed(2)} · lead {trial.contract.strategicLeadId} · rollback {trial.rollbackTested ? `verified (${trial.rollbackEvidence?.restoredSha256?.slice(0, 8) ?? "ok"})` : "untested"}
              </small>
              {trial.blockReasons.length > 0 && (
                <small className="error">{trial.blockReasons.join(" ")}</small>
              )}
              <div className="row-actions">
                {!trial.rollbackTested && trial.eligibleForAdoption && (
                  <button type="button" className="ghost small" onClick={() => void runTrialAction({ action: "test-rollback", trialId: trial.id })}>
                    Test rollback
                  </button>
                )}
                {trial.eligibleForAdoption && trial.status === "evaluated" && (
                  <button
                    type="button"
                    className="primary small"
                    disabled={!trial.rollbackTested}
                    onClick={() => void runTrialAction({ action: "adopt", trialId: trial.id, approvedBy: "owner" })}
                  >
                    Adopt ({trial.recommendedScope})
                  </button>
                )}
                {trial.status === "adopted" && (
                  <button type="button" className="ghost small" onClick={() => void runTrialAction({ action: "rollback", trialId: trial.id, reason: "Owner restored baseline from ledger" })}>
                    Rollback
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>
    )}
  </section>;
}
