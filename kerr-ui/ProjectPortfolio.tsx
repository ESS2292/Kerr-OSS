import { useState } from "react";
import { PORTFOLIO_STAGES, type PortfolioRow, type PortfolioStage } from "./project-portfolio";
import { useDialog } from "./use-dialog";
import "./project-portfolio.css";

interface Props {
  rows: readonly PortfolioRow[];
  selected: string | null;
  error?: string | null;
  onSelect: (path: string) => void;
  onStage: (path: string, stage: PortfolioStage) => void;
  onOpenSession: (id: string) => void;
  onOpenJob: (id: string) => void;
  onNew: (path: string) => void;
  onClose: () => void;
  onAdd?: () => void;
}

export function ProjectPortfolio({ rows, selected, error, onSelect, onStage, onOpenSession, onOpenJob, onNew, onClose, onAdd }: Props) {
  const [view, setView] = useState<"board" | "table">("board");
  useDialog(onClose);
  const current = rows.find(row => row.project.path === selected) ?? rows[0];
  const dateOf = (row: PortfolioRow) => row.waitingSince === undefined ? "Not recorded" : new Date(row.waitingSince).toLocaleDateString();
  const pick = (row: PortfolioRow) => <button type="button" className="portfolio-pick"
    aria-pressed={current?.project.path === row.project.path} onClick={() => onSelect(row.project.path)} title={row.project.path}>
    {row.project.name}
  </button>;
  return <div className="scrim" onMouseDown={onClose}>
    <section role="dialog" aria-modal="true" aria-label="Project portfolio" className="portfolio-sheet" onMouseDown={event => event.stopPropagation()}>
      <header>
        <h2>Project portfolio</h2>
        <div className="portfolio-actions">
          <button type="button" className="ghost small" aria-pressed={view === "board"} onClick={() => setView("board")}>Board</button>
          <button type="button" className="ghost small" aria-pressed={view === "table"} onClick={() => setView("table")}>Table</button>
          <button type="button" className="link" onClick={onClose}>Close</button>
        </div>
      </header>
      {error && <p role="status" className="quiet">Projects couldn’t refresh. {error}</p>}
      {rows.length === 0 ? <div className="portfolio-empty"><p className="quiet">No projects yet. A project is a folder, usually a git repo, that agents work in on separate copies.</p>{onAdd && <button type="button" className="primary small" onClick={onAdd}>Add a project folder</button>}</div> : (
        <div className="portfolio-columns">
          <div className="portfolio-results">
            {view === "board" ? <div className="portfolio-board" aria-label="Projects by stage">
              {PORTFOLIO_STAGES.map(stage => {
                const atStage = rows.filter(row => row.stage === stage);
                return <section key={stage}>
                  <h3>{stage}</h3>
                  {atStage.length ? <ul>{atStage.map(row => <li key={row.project.path}>
                    {pick(row)}<p className="quiet">{row.owner}</p>
                  </li>)}</ul> : <p className="quiet">No projects</p>}
                </section>;
              })}
            </div> : <table>
              <caption className="sr-only">Projects and their latest available evidence</caption>
              <thead><tr><th>Project</th><th>Stage</th><th>Owner</th><th>Waiting since</th></tr></thead>
              <tbody>{rows.map(row => <tr key={row.project.path}>
                <th scope="row">{pick(row)}</th><td>{row.stage}</td><td>{row.owner}</td>
                <td>{row.stage === "Waiting" ? dateOf(row) : "—"}</td>
              </tr>)}</tbody>
            </table>}
          </div>
          {current && <section aria-label="Selected project" className="portfolio-inspector">
            <h3>{current.project.name}</h3>
            <dl>
              <dt>Owner</dt><dd>{current.owner}</dd>
              <dt>Stage</dt><dd>{current.stage}</dd>
              {current.stage === "Waiting" && <><dt>Waiting since</dt><dd>{dateOf(current)}</dd></>}
              <dt>Goal</dt><dd>{current.goal || "No saved goal"}</dd>
              <dt>Evidence</dt><dd>{current.evidence || "No work records yet"}</dd>
            </dl>
            {!current.inferred && <label>Set stage
              <select value={current.stage} onChange={event => {
                const stage = PORTFOLIO_STAGES.find(value => value === event.target.value);
                if (stage) onStage(current.project.path, stage);
              }}>
                {PORTFOLIO_STAGES.map(stage => <option key={stage}>{stage}</option>)}
              </select>
            </label>}
            <div className="portfolio-actions" aria-label="Next action">
              {current.sessionId && <button type="button" className="ghost small" onClick={() => onOpenSession(current.sessionId!)}>Open session</button>}
              {current.jobId && <button type="button" className="ghost small" onClick={() => onOpenJob(current.jobId!)}>Open crew job</button>}
              {!current.sessionId && !current.jobId && <button type="button" className="ghost small" onClick={() => onNew(current.project.path)}>New session</button>}
            </div>
          </section>}
        </div>
      )}
    </section>
  </div>;
}
