// Project rules: one file every coder reads, whatever engine it runs on (AGENTS.md, imported by CLAUDE.md).
import { useEffect, useState } from "react";
import { RulesWizard } from "./UxMore";

type Rules = { text: string; exists: boolean; claude: "linked" | "missing" | "own-content" };

export function RulesPane({ cwd }: { cwd: string | null }) {
  const [rules, setRules] = useState<Rules | null>(null);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!cwd) return;
    fetch(`/api/kerr/rules?cwd=${encodeURIComponent(cwd)}`).then((r) => r.json()).then((b: { rules?: Rules; error?: string }) => {
      if (b.rules) { setRules(b.rules); setDraft(b.rules.text); } else setNote(b.error ?? "Could not read the rules");
    }, (e: Error) => setNote(e.message));
  }, [cwd]);

  if (!cwd) return <p className="quiet">Project rules are for sessions in a project folder.</p>;
  if (!rules) return <p className="quiet">{note ?? "Reading rules"}</p>;

  const save = async () => {
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch("/api/kerr/rules", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd, text: draft }) });
      const body = await res.json() as { rules?: Rules; error?: string };
      if (!res.ok || !body.rules) throw new Error(body.error ?? `${res.status}`);
      setRules(body.rules);
      setDraft(body.rules.text);
      setNote("Saved. Every coder in this project reads it from its next turn.");
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rules">
      <p className="quiet">One set of rules for every coder in this project, on any engine. Saved as <code>AGENTS.md</code>; <code>CLAUDE.md</code> imports it{rules.claude === "own-content" ? " (its own notes stay)" : ""}.</p>
      <RulesWizard key={rules.text} text={draft} onApply={(next) => { setDraft(next); setNote("Added to the rules below. Save to apply."); }} />
      <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={18} spellCheck={false}
        placeholder={"How to build and test, conventions, what not to touch.\nTip: type /init in the composer to have the agent draft this."} />
      <div className="row">
        {note && <span className="quiet">{note}</span>}
        <button className="primary small" disabled={busy || draft === rules.text} onClick={() => void save()}>{busy ? "Saving" : "Save rules"}</button>
      </div>
    </div>
  );
}
