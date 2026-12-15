import { useId, useState } from "react";
import { skillMarkdown, type SkillSuggestion, type SkillSuggestionStatus } from "./learning-review";
import { useDialog } from "./use-dialog";

interface LearningReviewPanelProps {
  suggestions: SkillSuggestion[];
  onReview: (id: string) => void;
  onReject: (id: string) => void;
  onCopy: (suggestion: SkillSuggestion) => void;
}

const SECTIONS: { status: SkillSuggestionStatus; title: string; empty: string }[] = [
  { status: "pending", title: "Pending review", empty: "No skills are waiting for review." },
  { status: "approved", title: "Approved", empty: "No approved skills yet." },
  { status: "rejected", title: "Rejected", empty: "No rejected skills." },
];

function preview(body: string): string {
  const firstLine = body.split(/\r?\n/).find((line) => line.trim())?.trim();
  if (!firstLine) return "No draft yet.";
  return firstLine.length > 160 ? `${firstLine.slice(0, 157)}…` : firstLine;
}

export function LearningReviewPanel({ suggestions, onReview, onReject, onCopy }: LearningReviewPanelProps) {
  const [reviewId, setReviewId] = useState<string | null>(null);
  const titleId = useId();
  const reviewing = suggestions.find((suggestion) => suggestion.id === reviewId) ?? null;
  const close = () => setReviewId(null);
  useDialog(close, Boolean(reviewing));

  return (
    <section className="learning-review" aria-label="Learning review">
      {SECTIONS.map((section) => {
        const items = suggestions.filter((suggestion) => suggestion.status === section.status);
        return (
          <section key={section.status} aria-label={section.title}>
            <h3>{section.title} <span className="quiet">{items.length}</span></h3>
            {items.length ? (
              <ul className="skill-suggestion-list">
                {items.map((suggestion) => (
                  <li key={suggestion.id} className={suggestion.status}>
                    <div>
                      <strong>{suggestion.title}</strong>
                      <p className="quiet" dir="auto">{preview(suggestion.body)}</p>
                    </div>
                    <button type="button" className="ghost small" onClick={() => setReviewId(suggestion.id)}>
                      Review
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="quiet">{section.empty}</p>}
          </section>
        );
      })}

      {reviewing && (
        <div className="scrim" onMouseDown={close}>
          <section
            className="palette sheet skill-review-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby={`${titleId}-title`}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <h2 id={`${titleId}-title`}>Review skill</h2>
              <button type="button" className="toast-x" aria-label="Close review" onClick={close}>×</button>
            </header>
            <p><strong>{reviewing.title}</strong> <span className="quiet">{reviewing.status}</span></p>
            <pre className="skill-draft" tabIndex={0}>{skillMarkdown(reviewing)}</pre>
            <div className="row-fields">
              <button type="button" className="ghost small" onClick={() => onCopy(reviewing)}>Copy SKILL.md</button>
              {reviewing.status === "pending" && (
                <>
                  <button
                    type="button"
                    className="ghost small"
                    onClick={() => {
                      onReject(reviewing.id);
                      close();
                    }}
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    className="primary small"
                    onClick={() => {
                      onReview(reviewing.id);
                      close();
                    }}
                  >
                    Approve
                  </button>
                </>
              )}
            </div>
          </section>
        </div>
      )}
    </section>
  );
}