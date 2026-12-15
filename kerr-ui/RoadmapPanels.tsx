// Dedicated Luxury Noir Work Hub screens for Kerr's Roadmap features:
// - ChartersPanel: Department Charters & governance gaps (Upgrade 01)
// - OpsIntakePanel: Recurring business operations intake, dedupe, missing details & deadlines (Upgrade 06)
// - ToolBundlesPanel: Sanitized private business tool packager (Upgrade 05)
// - RegressionsPanel: Failure-to-Regression test tracker & goal reopen flow (Upgrade 04)
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Profile } from "./client";
import { toast } from "./Toasts";
import { displayName } from "@/lib/display-name";
import "./founderos.css";

// ---------- Shared HTTP helper ----------

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(typeof body?.error === "string" ? body.error : `HTTP ${res.status}`);
  return body;
}

// ---------- 1. Department Charters (Upgrade 01) ----------

interface DepartmentCharter {
  department: string;
  goal: string;
  ownerBotId: string | null;
  budgetUsd: number;
  spentUsd: number;
  allowedActions: string[];
  progressNote: string;
  status: "active" | "paused";
  updatedAt: number;
}

interface CharterGap {
  department: string;
  ownerBotId: string | null;
  kind: "missing-owner" | "over-budget" | "stale-progress" | "missing-goal";
  detail: string;
  updatedAt: number;
}

export function ChartersPanel({
  profiles,
  initialDepartment,
}: {
  profiles: readonly Profile[];
  initialDepartment?: string;
}) {
  const [charters, setCharters] = useState<DepartmentCharter[]>([]);
  const [gaps, setGaps] = useState<CharterGap[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [department, setDepartment] = useState(initialDepartment ?? "");
  const [goal, setGoal] = useState("");
  const [ownerBotId, setOwnerBotId] = useState("");
  const [budgetUsd, setBudgetUsd] = useState("0");
  const [spentUsd, setSpentUsd] = useState("0");
  const [allowedActions, setAllowedActions] = useState("");
  const [progressNote, setProgressNote] = useState("");
  const [status, setStatus] = useState<"active" | "paused">("active");

  const loadIntoForm = useCallback((c: DepartmentCharter) => {
    setDepartment(c.department);
    setGoal(c.goal);
    setOwnerBotId(c.ownerBotId ?? "");
    setBudgetUsd(String(c.budgetUsd));
    setSpentUsd(String(c.spentUsd));
    setAllowedActions(c.allowedActions.join(", "));
    setProgressNote(c.progressNote);
    setStatus(c.status);
  }, []);

  const clearForm = () => {
    setDepartment("");
    setGoal("");
    setOwnerBotId("");
    setBudgetUsd("0");
    setSpentUsd("0");
    setAllowedActions("");
    setProgressNote("");
    setStatus("active");
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiJson<{ charters: DepartmentCharter[]; gaps: CharterGap[] }>("/api/kerr/departments/charters");
      setCharters(data.charters ?? []);
      setGaps(data.gaps ?? []);
      if (initialDepartment) {
        const hit = data.charters?.find((c) => c.department.toLowerCase() === initialDepartment.toLowerCase());
        if (hit) loadIntoForm(hit);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [initialDepartment, loadIntoForm]);

  useEffect(() => { void load(); }, [load]);

  const ownerName = useMemo(() => {
    const map = new Map(profiles.map((p) => [p.id, displayName(p.name)]));
    return (id: string | null) => (id ? map.get(id) ?? id : "Unassigned");
  }, [profiles]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!department.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      const actions = allowedActions.split(",").map((s) => s.trim()).filter(Boolean);
      const data = await apiJson<{ charter: DepartmentCharter; gaps: CharterGap[] }>("/api/kerr/departments/charters", {
        method: "PUT",
        body: JSON.stringify({
          department: department.trim(),
          goal: goal.trim(),
          ownerBotId: ownerBotId || null,
          budgetUsd: Number(budgetUsd) || 0,
          spentUsd: Number(spentUsd) || 0,
          allowedActions: actions,
          progressNote: progressNote.trim(),
          status,
        }),
      });
      setCharters((prev) => [data.charter, ...prev.filter((c) => c.department.toLowerCase() !== data.charter.department.toLowerCase())]);
      setGaps(data.gaps ?? []);
      toast(`Saved charter for ${data.charter.department}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (dept: string) => {
    setSaving(true);
    try {
      await apiJson(`/api/kerr/departments/charters/${encodeURIComponent(dept)}`, { method: "DELETE" });
      await load();
      if (department.toLowerCase() === dept.toLowerCase()) clearForm();
      toast(`Removed charter for ${dept}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="roadmap-panel" data-testid="charters-panel">
      <div className="roadmap-panel-head">
        <div>
          <h3>Department charters</h3>
          <p className="quiet">Give each department a lasting goal, owner, budget and allowed actions that survive restarts.</p>
        </div>
        <button type="button" className="ghost small" onClick={clearForm}>New charter</button>
      </div>
      {error && <p className="roadmap-alert" role="alert">{error}</p>}
      {gaps.length > 0 && (
        <section className="roadmap-callout warn" aria-label="Charter gaps">
          <strong>{gaps.length} governance {gaps.length === 1 ? "gap" : "gaps"} flagged for Brain</strong>
          <ul>
            {gaps.map((g, i) => (
              <li key={`${g.department}-${g.kind}-${i}`}><span>{g.department}:</span> {g.detail}</li>
            ))}
          </ul>
        </section>
      )}
      <div className="founder-split roadmap-split">
        <div className="founder-list-pane">
          <h4>Saved departments ({charters.length})</h4>
          {loading ? (
            <p className="quiet">Loading charters…</p>
          ) : charters.length === 0 ? (
            <p className="quiet">No department charters saved yet. Create one on the right.</p>
          ) : (
            <ul className="founder-list">
              {charters.map((c) => {
                const deptGaps = gaps.filter((g) => g.department.toLowerCase() === c.department.toLowerCase());
                const selected = c.department.toLowerCase() === department.trim().toLowerCase();
                return (
                  <li key={c.department}>
                    <button type="button" className="founder-row" aria-pressed={selected} onClick={() => loadIntoForm(c)}>
                      <span className="roadmap-row-top">
                        <strong>{c.department}</strong>
                        <span className={`roadmap-pill ${c.status === "paused" ? "muted" : deptGaps.length ? "warn" : "ok"}`}>
                          {c.status === "paused" ? "Paused" : deptGaps.length ? `${deptGaps.length} gap${deptGaps.length === 1 ? "" : "s"}` : "On track"}
                        </span>
                      </span>
                      <small className="quiet">
                        Owner: {ownerName(c.ownerBotId)} · Budget: ${c.spentUsd.toFixed(2)} / ${c.budgetUsd.toFixed(2)}
                      </small>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <form className="founder-reader roadmap-form" onSubmit={(e) => void save(e)}>
          <h4>{charters.some((c) => c.department.toLowerCase() === department.trim().toLowerCase()) ? `Edit ${department}` : "Create charter"}</h4>
          <label>
            <span>Department name</span>
            <input value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="e.g. Operations, Engineering, Sales" required />
          </label>
          <label>
            <span>Lasting goal</span>
            <textarea rows={2} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="What this department owns across restarts" />
          </label>
          <div className="roadmap-grid-2">
            <label>
              <span>Owner agent</span>
              <select value={ownerBotId} onChange={(e) => setOwnerBotId(e.target.value)}>
                <option value="">Unassigned</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>{displayName(p.name)}</option>
                ))}
              </select>
            </label>
            <label>
              <span>Status</span>
              <select value={status} onChange={(e) => setStatus(e.target.value === "paused" ? "paused" : "active")}>
                <option value="active">Active</option>
                <option value="paused">Paused</option>
              </select>
            </label>
          </div>
          <div className="roadmap-grid-2">
            <label>
              <span>Budget cap (USD)</span>
              <input type="number" min="0" step="0.5" value={budgetUsd} onChange={(e) => setBudgetUsd(e.target.value)} />
            </label>
            <label>
              <span>Spent so far (USD)</span>
              <input type="number" min="0" step="0.5" value={spentUsd} onChange={(e) => setSpentUsd(e.target.value)} />
            </label>
          </div>
          <label>
            <span>Allowed actions (comma separated)</span>
            <input value={allowedActions} onChange={(e) => setAllowedActions(e.target.value)} placeholder="draft-reply, flag-missing-dims, run-tests" />
          </label>
          <label>
            <span>Progress note</span>
            <textarea rows={2} value={progressNote} onChange={(e) => setProgressNote(e.target.value)} placeholder="Latest checkpoint for Chief of Staff" />
          </label>
          <div className="founder-actions">
            <button type="submit" className="primary small" disabled={saving || !department.trim()}>
              {saving ? "Saving…" : "Save charter"}
            </button>
            {charters.some((c) => c.department.toLowerCase() === department.trim().toLowerCase()) && (
              <button type="button" className="ghost small" disabled={saving} onClick={() => void remove(department.trim())}>
                Delete
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}

// ---------- 2. Recurring Operations Intake Queue (Upgrade 06) ----------

type OpsStatus = "new" | "drafted" | "needs-approval" | "duplicate" | "overdue" | "completed";
type OpsReviewAction = "review-duplicate" | "request-details" | "review-revision" | "review-draft";

interface OpsDrawingRef {
  id: string;
  name: string;
  label?: string;
  widthIn?: number;
  heightIn?: number;
  depthIn?: number;
  unit?: string;
  hash?: string;
  note?: string;
}

export interface OpsIntakeFormValues {
  subject: string;
  source?: string;
  jobId?: string;
  externalRef?: string;
  customer?: string;
  target?: string;
  address?: string;
  unit?: string;
  opening?: string;
  body: string;
  requiredFields: string;
  extractedText: string;
  deadlineHours?: string;
  deadlineAt?: number;
  drawingName?: string;
  drawingLabel?: string;
  drawingWidth?: string;
  drawingHeight?: string;
  drawingDepth?: string;
  drawingUnit?: string;
  drawingHash?: string;
}

/**
 * Serializes desktop quote-desk intake form fields into the exact payload accepted by /api/kerr/ops-intake.
 * Preserves source ID, business job number, address, unit, opening, reply target, and original drawing
 * without ever inferring missing dimensions.
 */
export function buildOpsIntakePayload(form: OpsIntakeFormValues, now = Date.now()): Record<string, unknown> {
  const reqList = form.requiredFields.split(",").map((s) => s.trim()).filter(Boolean);
  const extractedFields: Record<string, string> = {};
  for (const line of form.extractedText.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx > 0) {
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k && v) extractedFields[k] = v;
    }
  }
  const parsePos = (raw?: string): number | undefined => {
    const trimmed = raw?.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const drawingName = form.drawingName?.trim();
  const widthIn = parsePos(form.drawingWidth);
  const heightIn = parsePos(form.drawingHeight);
  const depthIn = parsePos(form.drawingDepth);
  const drawingUnit = form.drawingUnit?.trim() || "in";
  const drawingHash = form.drawingHash?.trim() || undefined;
  const drawing = drawingName
    ? {
        name: drawingName,
        ...(form.drawingLabel?.trim() ? { label: form.drawingLabel.trim() } : {}),
        ...(widthIn !== undefined ? { widthIn } : {}),
        ...(heightIn !== undefined ? { heightIn } : {}),
        ...(depthIn !== undefined ? { depthIn } : {}),
        unit: drawingUnit,
        ...(drawingHash ? { hash: drawingHash } : {}),
      }
    : undefined;
  const hours = form.deadlineHours !== undefined ? Number(form.deadlineHours) : NaN;
  const deadlineAt = typeof form.deadlineAt === "number"
    ? form.deadlineAt
    : (Number.isFinite(hours) && hours > 0 ? now + hours * 3_600_000 : undefined);
  return {
    subject: form.subject.trim(),
    ...(form.source?.trim() ? { source: form.source.trim() } : {}),
    ...(form.jobId?.trim() ? { jobId: form.jobId.trim() } : {}),
    ...(form.externalRef?.trim() ? { externalRef: form.externalRef.trim() } : {}),
    ...(form.customer?.trim() ? { customer: form.customer.trim() } : {}),
    ...(form.target?.trim() ? { target: form.target.trim() } : {}),
    ...(form.address?.trim() ? { address: form.address.trim() } : {}),
    ...(form.unit?.trim() ? { unit: form.unit.trim() } : {}),
    ...(form.opening?.trim() ? { opening: form.opening.trim() } : {}),
    body: form.body.trim(),
    requiredFields: reqList,
    extractedFields,
    ...(drawing ? { drawing } : {}),
    ...(deadlineAt !== undefined ? { deadlineAt } : {}),
  };
}

interface OpsRequest {
  id: string;
  source?: string;
  jobId?: string;
  externalRef?: string;
  customer?: string;
  target?: string;
  address?: string;
  unit?: string;
  opening?: string;
  subject: string;
  body: string;
  requiredFields: string[];
  extractedFields: Record<string, string>;
  missingFields: string[];
  drawing?: OpsDrawingRef;
  drawings?: OpsDrawingRef[];
  duplicateOfId?: string;
  suppressedDuplicates?: number;
  revisionCandidateOfId?: string;
  revisionDiffSummary?: string;
  revisionConfirmed?: boolean;
  incompleteIdentifiers?: boolean;
  reviewAction?: OpsReviewAction;
  pricePolicy?: "owner-only";
  revision?: number;
  contentHash?: string;
  locallyApprovedAt?: number;
  delivery?: "unsent" | "sent";
  deadlineAt?: number;
  status: OpsStatus;
  draftReply: string;
  escalationReason?: string;
  createdAt: number;
  updatedAt: number;
}

interface OpsEscalation {
  requestId: string;
  jobId?: string;
  subject: string;
  customer?: string;
  reviewAction?: OpsReviewAction;
  kind: "duplicate" | "missing-details" | "overdue" | "due-soon" | "needs-approval" | "revision";
  reason: string;
  deadlineAt?: number;
  updatedAt: number;
}

const REVIEW_ACTION_LABEL: Record<OpsReviewAction, string> = {
  "review-duplicate": "Review duplicate",
  "request-details": "Request details",
  "review-revision": "Review revision",
  "review-draft": "Review draft",
};

export function OpsIntakePanel({ initialRequestId }: { initialRequestId?: string }) {
  const [requests, setRequests] = useState<OpsRequest[]>([]);
  const [escalations, setEscalations] = useState<OpsEscalation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialRequestId ?? null);
  const [filter, setFilter] = useState<"all" | "needs-approval" | "duplicate" | "overdue" | "completed">("all");
  const [draftEdit, setDraftEdit] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // New request intake form (includes all revision-matching & provenance fields)
  const [subject, setSubject] = useState("");
  const [source, setSource] = useState("");
  const [jobId, setJobId] = useState("");
  const [customer, setCustomer] = useState("");
  const [target, setTarget] = useState("");
  const [externalRef, setExternalRef] = useState("");
  const [address, setAddress] = useState("");
  const [unit, setUnit] = useState("");
  const [opening, setOpening] = useState("");
  const [drawingName, setDrawingName] = useState("");
  const [drawingWidth, setDrawingWidth] = useState("");
  const [drawingHeight, setDrawingHeight] = useState("");
  const [drawingDepth, setDrawingDepth] = useState("");
  const [drawingUnit, setDrawingUnit] = useState("in");
  const [drawingHash, setDrawingHash] = useState("");
  const [body, setBody] = useState("");
  const [requiredFields, setRequiredFields] = useState("width, height");
  const [extractedText, setExtractedText] = useState("");
  const [deadlineHours, setDeadlineHours] = useState("24");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiJson<{ requests: OpsRequest[]; escalations: OpsEscalation[] }>("/api/kerr/ops-intake");
      setRequests(data.requests ?? []);
      setEscalations(data.escalations ?? []);
      setSelectedId((prev) => {
        if (prev && data.requests?.some((r) => r.id === prev)) return prev;
        return data.requests?.[0]?.id ?? null;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => {
    if (filter === "all") return requests;
    return requests.filter((r) => r.status === filter);
  }, [requests, filter]);

  const selected = useMemo(
    () => requests.find((r) => r.id === selectedId) ?? filtered[0] ?? null,
    [requests, selectedId, filtered],
  );

  useEffect(() => {
    setDraftEdit(selected?.draftReply ?? "");
  }, [selected?.id, selected?.draftReply]);

  const sweep = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiJson<{ updated: number; escalations: OpsEscalation[] }>("/api/kerr/ops-intake/sweep", { method: "POST" });
      await load();
      toast(res.updated > 0 ? `Deadline sweep escalated ${res.updated} overdue item${res.updated === 1 ? "" : "s"}.` : "Deadline sweep complete: no new overdue items.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const ingest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subject.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const payload = buildOpsIntakePayload({
        subject,
        source,
        jobId,
        externalRef,
        customer,
        target,
        address,
        unit,
        opening,
        body,
        requiredFields,
        extractedText,
        deadlineHours,
        drawingName,
        drawingWidth,
        drawingHeight,
        drawingDepth,
        drawingUnit,
        drawingHash,
      });
      const res = await apiJson<{ request: OpsRequest; duplicate: boolean; escalations: OpsEscalation[] }>("/api/kerr/ops-intake", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setRequests((prev) => [res.request, ...prev.filter((r) => r.id !== res.request.id)]);
      setEscalations(res.escalations ?? []);
      setSelectedId(res.request.id);
      setShowNew(false);
      setSubject("");
      setSource("");
      setJobId("");
      setCustomer("");
      setTarget("");
      setExternalRef("");
      setAddress("");
      setUnit("");
      setOpening("");
      setDrawingName("");
      setDrawingWidth("");
      setDrawingHeight("");
      setDrawingDepth("");
      setDrawingUnit("in");
      setDrawingHash("");
      setBody("");
      setExtractedText("");
      toast(res.duplicate ? "Flagged as duplicate and held for review." : res.request.missingFields.length ? `Missing details flagged: ${res.request.missingFields.join(", ")}.` : "Request queued for human approval.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const setStatus = async (
    reqItem: OpsRequest,
    nextStatus: OpsStatus,
    extra?: { locallyApproved?: boolean; confirmRevision?: boolean; delivery?: "unsent" | "sent"; confirmSend?: boolean },
  ) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiJson<{ request: OpsRequest }>(`/api/kerr/ops-intake/${encodeURIComponent(reqItem.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          status: nextStatus,
          draftReply: draftEdit,
          ...(reqItem.revision ? { expectedRevision: reqItem.revision } : {}),
          ...(reqItem.contentHash ? { expectedContentHash: reqItem.contentHash } : {}),
          ...extra,
        }),
      });
      setRequests((prev) => prev.map((r) => (r.id === reqItem.id ? res.request : r)));
      await load();
      toast(
        extra?.delivery === "sent"
          ? "Marked as sent."
          : extra?.locallyApproved
            ? "Approved locally (still Unsent; sending stays with you)."
            : nextStatus === "completed"
              ? "Approved locally (delivery: unsent)."
              : `Updated status to ${nextStatus}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="roadmap-panel" data-testid="ops-intake-panel">
      <div className="roadmap-panel-head">
        <div>
          <h3>Recurring operations queue</h3>
          <p className="quiet">Catch duplicates, flag missing details, track deadlines and keep replies under human approval.</p>
        </div>
        <div className="founder-actions">
          <button type="button" className="ghost small" disabled={busy} onClick={() => void sweep()}>Sweep deadlines</button>
          <button type="button" className="primary small" onClick={() => setShowNew((v) => !v)}>{showNew ? "Cancel" : "Log request"}</button>
        </div>
      </div>
      {error && <p className="roadmap-alert" role="alert">{error}</p>}
      {escalations.length > 0 && (
        <section className="roadmap-callout warn" aria-label="Active ops escalations">
          <strong>{escalations.length} active {escalations.length === 1 ? "escalation" : "escalations"} waiting for review</strong>
        </section>
      )}
      {showNew && (
        <form className="roadmap-form roadmap-card" onSubmit={(e) => void ingest(e)}>
          <h4>Log incoming request</h4>
          <div className="roadmap-grid-2">
            <label>
              <span>Subject</span>
              <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="e.g. North Street Apt 2A Opening 3" required />
            </label>
            <label>
              <span>Source ID</span>
              <input value={source} onChange={(e) => setSource(e.target.value)} placeholder="e.g. email:msg-001" />
            </label>
          </div>
          <div className="roadmap-grid-2">
            <label>
              <span>Business job number</span>
              <input value={jobId} onChange={(e) => setJobId(e.target.value)} placeholder="e.g. Q-184" />
            </label>
            <label>
              <span>External reference</span>
              <input value={externalRef} onChange={(e) => setExternalRef(e.target.value)} placeholder="e.g. Q-184-2A-OP3" />
            </label>
          </div>
          <div className="roadmap-grid-2">
            <label>
              <span>Customer</span>
              <input value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="e.g. Alice Vance" />
            </label>
            <label>
              <span>Reply target</span>
              <input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="e.g. alice@northst.example" />
            </label>
          </div>
          <div className="roadmap-grid-2">
            <label>
              <span>Street address</span>
              <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="e.g. 142 North Street" />
            </label>
            <label>
              <span>Unit / apartment</span>
              <input value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="e.g. Apt 2A" />
            </label>
          </div>
          <div className="roadmap-grid-2">
            <label>
              <span>Opening</span>
              <input value={opening} onChange={(e) => setOpening(e.target.value)} placeholder="e.g. Opening 3" />
            </label>
            <label>
              <span>Deadline (hours from now)</span>
              <input type="number" min="1" value={deadlineHours} onChange={(e) => setDeadlineHours(e.target.value)} />
            </label>
          </div>
          <div className="roadmap-grid-2">
            <label>
              <span>Original drawing file</span>
              <input value={drawingName} onChange={(e) => setDrawingName(e.target.value)} placeholder="e.g. Q184-OP3-v1.pdf" />
            </label>
            <label>
              <span>Drawing hash (optional)</span>
              <input value={drawingHash} onChange={(e) => setDrawingHash(e.target.value)} placeholder="Auto-hashed if left blank" />
            </label>
          </div>
          <div className="roadmap-grid-2">
            <label>
              <span>Drawing width / height / depth (never inferred)</span>
              <div className="founder-actions">
                <input type="number" min="0" step="any" value={drawingWidth} onChange={(e) => setDrawingWidth(e.target.value)} placeholder="W" aria-label="Drawing width" />
                <input type="number" min="0" step="any" value={drawingHeight} onChange={(e) => setDrawingHeight(e.target.value)} placeholder="H" aria-label="Drawing height" />
                <input type="number" min="0" step="any" value={drawingDepth} onChange={(e) => setDrawingDepth(e.target.value)} placeholder="D" aria-label="Drawing depth" />
              </div>
            </label>
            <label>
              <span>Drawing unit</span>
              <input value={drawingUnit} onChange={(e) => setDrawingUnit(e.target.value)} placeholder="in" />
            </label>
          </div>
          <label>
            <span>Required fields (comma separated)</span>
            <input value={requiredFields} onChange={(e) => setRequiredFields(e.target.value)} />
          </label>
          <label>
            <span>Extracted fields (one key: value per line)</span>
            <textarea rows={2} value={extractedText} onChange={(e) => setExtractedText(e.target.value)} placeholder={"width: 36 in\nheight: 80 in"} />
          </label>
          <label>
            <span>Original request notes</span>
            <textarea rows={2} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Paste the incoming request summary" />
          </label>
          <div className="founder-actions">
            <button type="submit" className="primary small" disabled={busy || !subject.trim()}>Run intake check</button>
          </div>
        </form>
      )}
      <div className="list-filters" role="group" aria-label="Filter operations requests">
        {(["all", "needs-approval", "duplicate", "overdue", "completed"] as const).map((f) => (
          <button key={f} type="button" className={filter === f ? "on" : ""} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {{ all: "All", "needs-approval": "Needs approval", duplicate: "Duplicates", overdue: "Overdue", completed: "Completed" }[f]}
          </button>
        ))}
      </div>
      <div className="founder-split roadmap-split">
        <div className="founder-list-pane">
          {loading ? (
            <p className="quiet">Loading intake queue…</p>
          ) : filtered.length === 0 ? (
            <p className="quiet">No requests match this filter.</p>
          ) : (
            <ul className="founder-list">
              {filtered.map((r) => (
                <li key={r.id}>
                  <button type="button" className="founder-row" aria-pressed={selected?.id === r.id} onClick={() => setSelectedId(r.id)}>
                    <span className="roadmap-row-top">
                      <strong>{r.subject}</strong>
                      <span className={`roadmap-pill ${r.status === "completed" ? "ok" : r.status === "overdue" || r.status === "duplicate" ? "err" : "warn"}`}>
                        {r.status}
                      </span>
                    </span>
                    <small className="quiet">
                      {r.jobId ? `${r.jobId} · ` : ""}
                      {r.customer ?? "Unknown customer"}
                      {r.unit ? ` · ${r.unit}` : ""}
                      {r.opening ? ` · ${r.opening}` : ""}
                      {r.reviewAction ? ` · ${REVIEW_ACTION_LABEL[r.reviewAction]}` : ""}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="founder-reader">
          {!selected ? (
            <p className="quiet">Select a request to inspect its checks and draft reply.</p>
          ) : (
            <div className="roadmap-form">
              <div className="roadmap-row-top">
                <h4>{selected.subject}</h4>
                <span className="quiet">
                  {selected.jobId ? `${selected.jobId} · ` : ""}{selected.id}
                  {selected.revision ? ` · r${selected.revision}` : ""}
                </span>
              </div>
              <div className="quote-desk-meta">
                {selected.reviewAction && <span className="roadmap-pill warn">{REVIEW_ACTION_LABEL[selected.reviewAction]}</span>}
                {selected.address && <span>{selected.address}</span>}
                {selected.unit && <span>{selected.unit}</span>}
                {selected.opening && <span>{selected.opening}</span>}
                {selected.source && <span>Source: {selected.source}</span>}
                <span>Draft only · No price · {selected.delivery === "sent" ? "Sent" : "Unsent"}</span>
                {selected.locallyApprovedAt && <span className="roadmap-pill ok">Approved locally</span>}
                {selected.suppressedDuplicates ? <span>{selected.suppressedDuplicates} exact duplicate(s) suppressed</span> : null}
              </div>
              {selected.escalationReason && <p className="roadmap-callout warn">{selected.escalationReason}</p>}
              {selected.drawings && selected.drawings.length > 0 && (
                <section className="quote-drawings-compare" aria-label="Drawings comparison" data-testid="quote-drawings-compare">
                  <div className="quote-drawings-grid">
                    {selected.drawings.map((d) => (
                      <div key={d.id} className="quote-drawing-box">
                        <strong>{d.label ?? "Drawing"}: {d.name}</strong>
                        <span className="quiet">
                          {[
                            d.widthIn !== undefined ? `W ${d.widthIn} ${d.unit ?? "in"}` : null,
                            d.heightIn !== undefined ? `H ${d.heightIn} ${d.unit ?? "in"}` : null,
                            d.depthIn !== undefined ? `D ${d.depthIn} ${d.unit ?? "in"}` : null,
                          ].filter(Boolean).join(" × ") || "Dimensions unspecified"}
                          {d.hash ? ` · #${d.hash.slice(0, 10)}` : ""}
                        </span>
                      </div>
                    ))}
                  </div>
                  {selected.revisionCandidateOfId && !selected.revisionConfirmed && (
                    <div className="founder-actions">
                      <button type="button" className="ghost small" disabled={busy} onClick={() => void setStatus(selected, "needs-approval", { confirmRevision: true })}>
                        Confirm replaces original
                      </button>
                      <button type="button" className="ghost small" disabled={busy} onClick={() => void setStatus(selected, "needs-approval", { confirmRevision: false })}>
                        Keep both separate
                      </button>
                    </div>
                  )}
                </section>
              )}
              {selected.body && <pre className="founder-literal">{selected.body}</pre>}
              {selected.missingFields.length > 0 && (
                <p><strong>Missing details:</strong> {selected.missingFields.join(", ")}</p>
              )}
              {selected.duplicateOfId && (
                <p><strong>Duplicate of:</strong> {selected.duplicateOfId}</p>
              )}
              {selected.deadlineAt && (
                <p className="quiet">Deadline: {new Date(selected.deadlineAt).toLocaleString()}</p>
              )}
              <label>
                <span>Draft reply · Target: {selected.target ?? "Local draft"} (approval is local; sending is separate)</span>
                <textarea rows={4} value={draftEdit} onChange={(e) => setDraftEdit(e.target.value)} />
              </label>
              <div className="founder-actions">
                <button type="button" className="primary small" disabled={busy || selected.status === "completed"} onClick={() => void setStatus(selected, "completed", { locallyApproved: true })}>
                  Approve locally (keep unsent)
                </button>
                <button type="button" className="ghost small" disabled={busy} onClick={() => void setStatus(selected, "needs-approval")}>
                  Save draft
                </button>
                {selected.status === "completed" && selected.delivery !== "sent" && (
                  <button type="button" className="ghost small" disabled={busy} onClick={() => void setStatus(selected, "completed", { delivery: "sent", confirmSend: true })}>
                    Confirm outbound sent
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- 3. Sanitized Business Tool Bundles (Upgrade 05) ----------

interface ToolBundle {
  id: string;
  name: string;
  description: string;
  rules: string[];
  checks: string[];
  permissionSettings: { approvalMode: "ask" | "auto" | "full"; requireHumanApprovalFor: string[] };
  files: { path: string; content: string }[];
  excludedFiles: string[];
  redactedCount: number;
  version: number;
  createdAt: number;
}

export function ToolBundlesPanel() {
  const [bundles, setBundles] = useState<ToolBundle[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [rulesText, setRulesText] = useState("Never invent pricing\nAlways link source drawings");
  const [checksText, setChecksText] = useState("Verify dimensions present\nDetect duplicate RFQs");
  const [approvalGates, setApprovalGates] = useState("pricing, sending, spending, deployment");
  const [templatePath, setTemplatePath] = useState("app/review.tsx");
  const [templateContent, setTemplateContent] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiJson<{ bundles: ToolBundle[] }>("/api/kerr/tool-bundles");
      setBundles(data.bundles ?? []);
      setSelectedId((prev) => (prev && data.bundles?.some((b) => b.id === prev) ? prev : data.bundles?.[0]?.id ?? null));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const selected = useMemo(() => bundles.find((b) => b.id === selectedId) ?? bundles[0] ?? null, [bundles, selectedId]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const files = templatePath.trim() && templateContent.trim()
        ? [{ path: templatePath.trim(), content: templateContent }]
        : [];
      const res = await apiJson<{ bundle: ToolBundle }>("/api/kerr/tool-bundles", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim(),
          rules: rulesText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
          checks: checksText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
          permissionSettings: {
            approvalMode: "ask",
            requireHumanApprovalFor: approvalGates.split(",").map((s) => s.trim()).filter(Boolean),
          },
          files,
        }),
      });
      setBundles((prev) => [res.bundle, ...prev]);
      setSelectedId(res.bundle.id);
      setShowNew(false);
      setName("");
      setDescription("");
      setTemplateContent("");
      toast(`Packaged "${res.bundle.name}" (${res.bundle.redactedCount} PII item${res.bundle.redactedCount === 1 ? "" : "s"} redacted, ${res.bundle.excludedFiles.length} data file${res.bundle.excludedFiles.length === 1 ? "" : "s"} excluded).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    try {
      await apiJson(`/api/kerr/tool-bundles/${encodeURIComponent(id)}`, { method: "DELETE" });
      await load();
      toast("Removed tool bundle.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const copyManifest = (bundle: ToolBundle) => {
    void navigator.clipboard.writeText(JSON.stringify(bundle, null, 2)).then(
      () => toast("Copied sanitized bundle JSON to clipboard."),
      () => toast("Could not reach the clipboard.", { tone: "error" }),
    );
  };

  return (
    <div className="roadmap-panel" data-testid="tool-bundles-panel">
      <div className="roadmap-panel-head">
        <div>
          <h3>Private business tool bundles</h3>
          <p className="quiet">Package review apps, rules, checks and approval gates for reuse while stripping customer data and secrets.</p>
        </div>
        <button type="button" className="primary small" onClick={() => setShowNew((v) => !v)}>{showNew ? "Cancel" : "Package tool"}</button>
      </div>
      {error && <p className="roadmap-alert" role="alert">{error}</p>}
      {showNew && (
        <form className="roadmap-form roadmap-card" onSubmit={(e) => void create(e)}>
          <h4>Package reusable tool</h4>
          <label>
            <span>Tool bundle name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Quote Review Desk" required />
          </label>
          <label>
            <span>Description (PII is automatically redacted)</span>
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Review incoming quote requests beside drawings" />
          </label>
          <div className="roadmap-grid-2">
            <label>
              <span>Rules (one per line)</span>
              <textarea rows={3} value={rulesText} onChange={(e) => setRulesText(e.target.value)} />
            </label>
            <label>
              <span>Checks (one per line)</span>
              <textarea rows={3} value={checksText} onChange={(e) => setChecksText(e.target.value)} />
            </label>
          </div>
          <label>
            <span>Require human approval for (comma separated)</span>
            <input value={approvalGates} onChange={(e) => setApprovalGates(e.target.value)} />
          </label>
          <div className="roadmap-grid-2">
            <label>
              <span>Template file path (data/csv/.env files auto-excluded)</span>
              <input value={templatePath} onChange={(e) => setTemplatePath(e.target.value)} />
            </label>
            <label>
              <span>Template snippet (optional)</span>
              <textarea rows={2} value={templateContent} onChange={(e) => setTemplateContent(e.target.value)} placeholder="Reusable template code" />
            </label>
          </div>
          <div className="founder-actions">
            <button type="submit" className="primary small" disabled={busy || !name.trim()}>Sanitize and package</button>
          </div>
        </form>
      )}
      <div className="founder-split roadmap-split">
        <div className="founder-list-pane">
          {loading ? (
            <p className="quiet">Loading bundles…</p>
          ) : bundles.length === 0 ? (
            <p className="quiet">No tool bundles packaged yet.</p>
          ) : (
            <ul className="founder-list">
              {bundles.map((b) => (
                <li key={b.id}>
                  <button type="button" className="founder-row" aria-pressed={selected?.id === b.id} onClick={() => setSelectedId(b.id)}>
                    <span className="roadmap-row-top">
                      <strong>{b.name}</strong>
                      <span className="roadmap-pill ok">v{b.version}</span>
                    </span>
                    <small className="quiet">{b.rules.length} rules · {b.checks.length} checks · {b.redactedCount} redacted</small>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="founder-reader">
          {!selected ? (
            <p className="quiet">Select a bundle to inspect its sanitized manifest and approval gates.</p>
          ) : (
            <div className="roadmap-form">
              <div className="roadmap-row-top">
                <h4>{selected.name}</h4>
                <span className="quiet">{selected.id}</span>
              </div>
              {selected.description && <p>{selected.description}</p>}
              <p className="quiet">
                Approval mode: <strong>{selected.permissionSettings.approvalMode}</strong> · Human gates: {selected.permissionSettings.requireHumanApprovalFor.join(", ")}
              </p>
              <p className="quiet">
                Sanitization audit: {selected.redactedCount} PII/secret item{selected.redactedCount === 1 ? "" : "s"} redacted · {selected.excludedFiles.length} customer data file{selected.excludedFiles.length === 1 ? "" : "s"} excluded
              </p>
              {selected.rules.length > 0 && (
                <div>
                  <strong>Rules</strong>
                  <ul className="roadmap-bullets">{selected.rules.map((r, i) => <li key={i}>{r}</li>)}</ul>
                </div>
              )}
              {selected.checks.length > 0 && (
                <div>
                  <strong>Checks</strong>
                  <ul className="roadmap-bullets">{selected.checks.map((c, i) => <li key={i}>{c}</li>)}</ul>
                </div>
              )}
              <div className="founder-actions">
                <button type="button" className="primary small" onClick={() => copyManifest(selected)}>Copy sanitized JSON</button>
                <button type="button" className="ghost small" disabled={busy} onClick={() => void remove(selected.id)}>Delete</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- 4. Failure-to-Regression Tracker (Upgrade 04) ----------

interface RegressionCase {
  id: string;
  title: string;
  detail: string;
  sourceThreadId?: string;
  goalId?: string;
  undoCheckpointHash?: string;
  status: "open" | "verified" | "reopened";
  createdAt: number;
  updatedAt: number;
  verifiedAt?: number;
  reopenedAt?: number;
  runCount: number;
}

export function RegressionsPanel({
  initialRegressionId,
  onOpen,
}: {
  initialRegressionId?: string;
  onOpen?: (threadId: string) => void;
}) {
  const [items, setItems] = useState<RegressionCase[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialRegressionId ?? null);
  const [showNew, setShowNew] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [goalId, setGoalId] = useState("");
  const [undoHash, setUndoHash] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiJson<{ regressions: RegressionCase[] }>("/api/kerr/regressions");
      setItems(data.regressions ?? []);
      setSelectedId((prev) => (prev && data.regressions?.some((r) => r.id === prev) ? prev : data.regressions?.[0]?.id ?? null));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const selected = useMemo(() => items.find((r) => r.id === selectedId) ?? items[0] ?? null, [items, selectedId]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiJson<{ regression: RegressionCase }>("/api/kerr/regressions", {
        method: "POST",
        body: JSON.stringify({
          title: title.trim(),
          detail: detail.trim(),
          goalId: goalId.trim() || undefined,
          undoCheckpointHash: undoHash.trim() || undefined,
        }),
      });
      setItems((prev) => [res.regression, ...prev]);
      setSelectedId(res.regression.id);
      setShowNew(false);
      setTitle("");
      setDetail("");
      setGoalId("");
      setUndoHash("");
      toast("Saved failure as a regression case.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const recordCheck = async (id: string, passed: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiJson<{ regression: RegressionCase; reopenedGoalId?: string; autoRevertedProposalIds?: string[] }>(`/api/kerr/regressions/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ passed }),
      });
      setItems((prev) => prev.map((r) => (r.id === id ? res.regression : r)));
      if (res.reopenedGoalId || res.autoRevertedProposalIds?.length) {
        const parts: string[] = ["Regression reopened"];
        if (res.reopenedGoalId) parts.push(`linked goal ${res.reopenedGoalId} reopened`);
        if (res.autoRevertedProposalIds?.length) parts.push(`auto-reverted ${res.autoRevertedProposalIds.length} proposal(s)`);
        toast(`${parts.join("; ")}.`, { tone: "error" });
      } else {
        toast(passed ? "Regression check passed and verified." : "Regression marked failed.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="roadmap-panel" data-testid="regressions-panel">
      <div className="roadmap-panel-head">
        <div>
          <h3>Failure regressions</h3>
          <p className="quiet">Save failures as lasting checks, track undo checkpoints, and reopen goals if a problem returns.</p>
        </div>
        <button type="button" className="primary small" onClick={() => setShowNew((v) => !v)}>{showNew ? "Cancel" : "Save failure case"}</button>
      </div>
      {error && <p className="roadmap-alert" role="alert">{error}</p>}
      {showNew && (
        <form className="roadmap-form roadmap-card" onSubmit={(e) => void create(e)}>
          <h4>Save failure as a regression test case</h4>
          <label>
            <span>Failure title</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Reply landed in Main instead of selected chat" required />
          </label>
          <label>
            <span>Expected behavior / verification steps</span>
            <textarea rows={2} value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="Two chats on one agent; follow-up lands only in selected chat" />
          </label>
          <div className="roadmap-grid-2">
            <label>
              <span>Linked goal ID (optional)</span>
              <input value={goalId} onChange={(e) => setGoalId(e.target.value)} placeholder="e.g. goal-handoff" />
            </label>
            <label>
              <span>Undo checkpoint hash (optional)</span>
              <input value={undoHash} onChange={(e) => setUndoHash(e.target.value)} placeholder="e.g. 7b2d18a" />
            </label>
          </div>
          <div className="founder-actions">
            <button type="submit" className="primary small" disabled={busy || !title.trim()}>Save regression</button>
          </div>
        </form>
      )}
      <div className="founder-split roadmap-split">
        <div className="founder-list-pane">
          {loading ? (
            <p className="quiet">Loading regressions…</p>
          ) : items.length === 0 ? (
            <p className="quiet">No saved regression cases yet.</p>
          ) : (
            <ul className="founder-list">
              {items.map((r) => (
                <li key={r.id}>
                  <button type="button" className="founder-row" aria-pressed={selected?.id === r.id} onClick={() => setSelectedId(r.id)}>
                    <span className="roadmap-row-top">
                      <strong>{r.title}</strong>
                      <span className={`roadmap-pill ${r.status === "verified" ? "ok" : r.status === "reopened" ? "err" : "warn"}`}>
                        {r.status}
                      </span>
                    </span>
                    <small className="quiet">Runs: {r.runCount}{r.undoCheckpointHash ? ` · Undo ${r.undoCheckpointHash.slice(0, 7)}` : ""}</small>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="founder-reader">
          {!selected ? (
            <p className="quiet">Select a regression case to verify or reopen it.</p>
          ) : (
            <div className="roadmap-form">
              <div className="roadmap-row-top">
                <h4>{selected.title}</h4>
                <span className={`roadmap-pill ${selected.status === "verified" ? "ok" : selected.status === "reopened" ? "err" : "warn"}`}>
                  {selected.status}
                </span>
              </div>
              {selected.detail && <p>{selected.detail}</p>}
              <p className="quiet">
                Checks run: {selected.runCount}
                {typeof (selected as RegressionCase & { reopenCount?: number }).reopenCount === "number" && (selected as RegressionCase & { reopenCount?: number }).reopenCount! > 0
                  ? ` · Reopened ${(selected as RegressionCase & { reopenCount?: number }).reopenCount}x`
                  : ""}
                {Array.isArray((selected as RegressionCase & { evidenceHistory?: unknown[] }).evidenceHistory)
                  ? ` · ${(selected as RegressionCase & { evidenceHistory?: unknown[] }).evidenceHistory!.length} evidence record(s)`
                  : ""}
                {selected.verifiedAt ? ` · Last verified ${new Date(selected.verifiedAt).toLocaleString()}` : " · Not verified"}
                {selected.undoCheckpointHash ? ` · Undo checkpoint ${selected.undoCheckpointHash.slice(0, 7)}` : ""}
              </p>
              <div className="founder-actions">
                <button type="button" className="primary small" disabled={busy} onClick={() => void recordCheck(selected.id, true)}>
                  Mark check passed
                </button>
                <button type="button" className="ghost small" disabled={busy} onClick={() => void recordCheck(selected.id, false)}>
                  Mark failed (reopen)
                </button>
                {selected.sourceThreadId && onOpen && (
                  <button type="button" className="link small" onClick={() => onOpen(selected.sourceThreadId!)}>
                    Open source thread
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
