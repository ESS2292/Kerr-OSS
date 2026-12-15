// Designed empty and loading states: a quiet version of Kerr's mark with a line of what will appear here, and a shimmer
// in the shape of what is loading instead of the word "Loading".
import { useId, type ReactNode } from "react";

export function Mark() {
  const gradId = useId();
  return (
    <svg viewBox="0 0 96 96" aria-hidden className="empty-mark">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" style={{ stopColor: "var(--ice-deep)", stopOpacity: 0 }} />
          <stop offset="0.5" style={{ stopColor: "var(--ice)", stopOpacity: 0.9 }} />
          <stop offset="1" style={{ stopColor: "var(--ice-deep)", stopOpacity: 0 }} />
        </linearGradient>
      </defs>
      <circle cx="48" cy="48" r="40" fill="none" stroke="var(--hair-strong)" strokeDasharray="1 5" />
      <ellipse cx="48" cy="48" rx="38" ry="10" fill="none" stroke={`url(#${gradId})`} strokeWidth="2" transform="rotate(-18 48 48)" />
      <circle cx="48" cy="48" r="16" fill="var(--l0)" stroke="var(--amber)" strokeOpacity="0.55" strokeWidth="1" />
    </svg>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <Mark />
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

/** A shimmer in the shape of text that is loading. `label` is read out to screen readers. */
export function Skeleton({ label, lines = 4, block = false }: { label: string; lines?: number; block?: boolean }) {
  return (
    <div className="skeleton-lines" role="status" aria-label={label}>
      {block && <span className="skeleton block" />}
      {Array.from({ length: lines }, (_, i) => <span key={i} className="skeleton" />)}
    </div>
  );
}
