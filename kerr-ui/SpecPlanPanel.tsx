import { useState } from "react";

interface SpecTask { id: string; title: string; dependsOn?: string[]; verify?: string }
interface SpecPlan { title: string; requirements: string; design: string; tasks: SpecTask[]; integrationCheck?: string; journeyCheck?: string }

async function req<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : `HTTP ${response.status}`);
  return data as T;
}

const STARTER = `# Feature title

## Requirements

Describe what must be true.

## Design

Describe the approach.

## Tasks

- id: first
  title: First task
  verify: pnpm test -- first
- id: second
  title: Second task
  depends: first

## Verification

- integration: pnpm test
`;

export function SpecPlanPanel({ defaultCwd, profiles }: { defaultCwd: string | null; profiles: readonly { id: string; name: string }[] }) {
  const [markdown, setMarkdown] = useState(STARTER);
  const [plan, setPlan] = useState<SpecPlan | null>(null);
  const [error, setError] = useState("");
  const [started, setStarted] = useState("");
  const [writer, setWriter] = useState(profiles[0]?.id ?? "");
  const [reviewer, setReviewer] = useState(profiles[1]?.id ?? profiles[0]?.id ?? "");
  const [integrationCheck, setIntegrationCheck] = useState("");
  const [journeyCheck, setJourneyCheck] = useState("");

  const parse = async () => {
    setError("");
    setStarted("");
    try {
      const body = await req<{ plan: SpecPlan }>("/api/kerr/spec-plan", { markdown });
      setPlan(body.plan);
      if (body.plan.integrationCheck && !integrationCheck.trim()) setIntegrationCheck(body.plan.integrationCheck);
      if (body.plan.journeyCheck && !journeyCheck.trim()) setJourneyCheck(body.plan.journeyCheck);
    } catch (err) {
      setPlan(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const start = async () => {
    if (!plan) return;
    setError("");
    try {
      const body = await req<{ id: string }>("/api/kerr/spec-plan/start", {
        markdown,
        repo: defaultCwd ?? "",
        writer,
        reviewer,
        ...(integrationCheck.trim() ? { verificationCommand: integrationCheck.trim() } : {}),
        ...(journeyCheck.trim() ? { journeyCommand: journeyCheck.trim() } : {}),
      });
      setStarted(body.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section className="spec-plan" aria-label="Spec-to-plan runner">
      <div className="spec-plan-head">
        <div>
          <h3>Spec-to-plan runner</h3>
          <p className="quiet small-text">Requirements, Design, and Tasks. Nothing runs until you approve the split in Crew.</p>
        </div>
        <button type="button" className="ghost small" onClick={() => void parse()}>Check spec</button>
      </div>
      <textarea className="spec-plan-editor" rows={12} value={markdown} onChange={(event) => setMarkdown(event.target.value)} aria-label="Spec markdown" spellCheck={false} />
      {error && <p className="error">{error}</p>}
      {plan && (
        <div className="spec-plan-review">
          <h4>{plan.title}</h4>
          <div className="row-fields">
            <select aria-label="Writer" value={writer} onChange={(event) => setWriter(event.target.value)}>
              {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name} writes</option>)}
            </select>
            <select aria-label="Reviewer" value={reviewer} onChange={(event) => setReviewer(event.target.value)}>
              {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name} reviews</option>)}
            </select>
          </div>
          <div className="row-fields">
            <label>
              <span>Integration check (runs on merged tree)</span>
              <input value={integrationCheck} onChange={(event) => setIntegrationCheck(event.target.value)} placeholder="e.g. pnpm test" aria-label="Integration check command" />
            </label>
            <label>
              <span>User journey replay (optional)</span>
              <input value={journeyCheck} onChange={(event) => setJourneyCheck(event.target.value)} placeholder="e.g. pnpm test:e2e" aria-label="User journey replay command" />
            </label>
          </div>
          <ol>
            {plan.tasks.map((task) => (
              <li key={task.id}>
                <strong>{task.title}</strong>
                <span className="quiet small-text">
                  {task.dependsOn?.length ? ` after ${task.dependsOn.join(", ")}` : ""}
                  {task.verify ? ` · ${task.verify}` : ""}
                </span>
              </li>
            ))}
          </ol>
          <div className="row-fields">
            <button type="button" className="primary small" disabled={!defaultCwd} onClick={() => void start()}>Approve and start</button>
            {!defaultCwd && <span className="quiet small-text">Open a project folder first.</span>}
            {started && <span className="quiet small-text">Crew job {started} is waiting in split approval.</span>}
          </div>
        </div>
      )}
    </section>
  );
}