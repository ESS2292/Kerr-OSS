// Team memory rules: standing rules and scoped exceptions, each with its source, owner, scope and expiry. A new rule that
// contradicts a live one on the same setting waits for the person to choose how it applies.
import { useState } from "react";
import { effectiveRules, findConflicts, readRules, scopeLabel, writeRules, type Conflict, type MemoryRule, type RuleScope } from "./memory-rules";

const DAY = 24 * 60 * 60 * 1000;

export function MemoryRulesPanel({ owner }: { owner: string }) {
  const [rules, setRules] = useState<MemoryRule[]>(readRules);
  const [draft, setDraft] = useState({ setting: "", value: "", scope: "team" as RuleScope["kind"], project: "", task: "", days: "" });
  const [pending, setPending] = useState<Conflict[]>([]);
  const save = (next: MemoryRule[]) => { writeRules(next); setRules(next); };
  const now = Date.now();
  const add = () => {
    const scope: RuleScope = draft.scope === "team" ? { kind: "team" } : draft.scope === "project" ? { kind: "project", project: draft.project.trim() } : { kind: "task", project: draft.project.trim(), task: draft.task.trim() };
    const days = Number(draft.days);
    const rule: MemoryRule = { id: `m${now.toString(36)}`, setting: draft.setting.trim(), value: draft.value.trim(), scope, source: { kind: "person", id: owner }, owner, at: now, ...(days > 0 ? { expiresAt: now + days * DAY } : {}) };
    const conflicts = findConflicts(rules, rule, now);
    if (conflicts.length) { setPending(conflicts); return; }
    save([...rules, rule]);
    setDraft({ ...draft, setting: "", value: "" });
  };
  const resolve = (keep: "both" | "replace" | "discard") => {
    const incoming = pending[0]?.incoming;
    if (!incoming) return;
    if (keep === "both") save([...rules, incoming]);
    if (keep === "replace") save([...rules.filter((r) => !pending.some((c) => c.existing.id === r.id)), incoming]);
    setPending([]);
  };
  const live = effectiveRules(rules, { now }).map((r) => r.id);
  return (
    <div className="memory-rules">
      <strong>Team memory rules</strong>
      {pending.length > 0 && (
        <div className="memory-conflict" role="alert">
          <p><strong>Two instructions disagree.</strong></p>
          {pending.map((c) => <p key={c.existing.id}>Existing · {scopeLabel(c.existing.scope)}: {c.existing.value}<br />Incoming · {scopeLabel(c.incoming.scope)}: {c.incoming.value}</p>)}
          <div className="answer-actions">
            <button type="button" className="primary small" disabled={pending[0]!.incoming.scope.kind === "team"} title="The narrower rule wins only where it applies" onClick={() => resolve("both")}>Keep as a local exception</button>
            <button type="button" className="ghost small" onClick={() => resolve("replace")}>Replace the existing rule</button>
            <button type="button" className="ghost small" onClick={() => resolve("discard")}>Discard the new one</button>
          </div>
        </div>
      )}
      <ul className="memory-rule-list">
        {rules.map((r) => (
          <li key={r.id} className={r.expiresAt !== undefined && r.expiresAt <= now ? "expired" : live.includes(r.id) ? "live" : ""}>
            <strong>{r.setting}</strong>: {r.value}
            <span className="quiet"> · {scopeLabel(r.scope)} · {r.owner} · from {r.source.kind}{r.expiresAt ? ` · ${r.expiresAt <= now ? "expired" : `expires ${new Date(r.expiresAt).toLocaleDateString()}`}` : ""}</span>
            <button type="button" className="link" onClick={() => save(rules.filter((x) => x.id !== r.id))}>Remove</button>
          </li>
        ))}
        {!rules.length && <li className="quiet">No rules yet. Name a setting and its value; exceptions can be scoped to a project or task and expire.</li>}
      </ul>
      <form className="memory-rule-form" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input aria-label="Setting" placeholder="Setting, e.g. dependency review" value={draft.setting} onChange={(e) => setDraft({ ...draft, setting: e.target.value })} />
        <input aria-label="Value" placeholder="Value, e.g. review every change" value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })} />
        <select aria-label="Scope" value={draft.scope} onChange={(e) => setDraft({ ...draft, scope: e.target.value as RuleScope["kind"] })}><option value="team">Whole team</option><option value="project">One project</option><option value="task">One task</option></select>
        {draft.scope !== "team" && <input aria-label="Project" placeholder="Project" value={draft.project} onChange={(e) => setDraft({ ...draft, project: e.target.value })} />}
        {draft.scope === "task" && <input aria-label="Task" placeholder="Task" value={draft.task} onChange={(e) => setDraft({ ...draft, task: e.target.value })} />}
        <input aria-label="Expires after days" placeholder="Expires in days (optional)" inputMode="numeric" value={draft.days} onChange={(e) => setDraft({ ...draft, days: e.target.value })} />
        <button className="ghost small" disabled={!draft.setting.trim() || !draft.value.trim() || (draft.scope !== "team" && !draft.project.trim()) || (draft.scope === "task" && !draft.task.trim())}>Add rule</button>
      </form>
    </div>
  );
}
