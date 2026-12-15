// Dedicated Luxury Noir Work Hub screens for Kerr's Phase C2 & C3 workflow suite (Proposals 17-39):
// - CaptureSharePanel: Windows Share / Send To hooks, on-demand single-window capture, isolated drafts & dictation (17-20)
// - DebugComparatorPanel: Saved project actions, competing hypotheses, before/after replay & multi-repo links (21-24)
// - SelectiveReviewPanel: Private comment forks, multi-selection edits, safe inverse-preview undo & editable queue (25-28)
// - DelegationInboxPanel: Read-only advisors, QA-to-builder direct follow-up, discoveries & reserved handoff budget (29-32)
// - QuietWorkspacePanel: Quiet routines, partial coverage, field guides, past-event preview, plain-language layouts & session parking (33-39)
import { useCallback, useEffect, useState } from "react";
import type { Profile } from "./client";
import { toast } from "./Toasts";
import { displayName } from "@/lib/display-name";
import type { FocusBookmark, ScreenSizeBucket, WorkspaceLayoutSpec } from "../shared/workspace-pilot";
import "./founderos.css";

async function pilotApi<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(typeof data?.error === "string" ? data.error : `HTTP ${res.status}`);
  return data;
}

function splitCsv(text: string): string[] {
  return text.split(",").map((s) => s.trim()).filter(Boolean);
}

// ============================================================================
// 1. Capture & Share Panel (Proposals 17, 18, 19, 20 + Native Windows Capture)
// ============================================================================

interface NativeWindowInfo {
  hwnd: string;
  title: string;
  processName: string;
  width: number;
  height: number;
}

interface WindowsShareStatus {
  platformSupported: boolean;
  protocolRegistered: boolean;
  sendToShortcutPath: string;
  sendToRegistered: boolean;
  helperScriptPath: string;
  executablePath: string;
}

interface StagedAttachmentView {
  id: string;
  kind: string;
  via: string;
  label: string;
  content?: string;
  path?: string;
  url?: string;
  windowTitle?: string;
  accessibilityText?: string | null;
  includeAccessibilityText?: boolean;
  stagedLocally: true;
  uploaded: false;
  sent: false;
  at: number;
}

interface QuestionDraftView {
  key: string;
  projectId: string;
  jobId: string;
  questionId: string;
  text: string;
  attachments: StagedAttachmentView[];
  status: "draft" | "sent" | "unresolved";
  recommendation?: string;
  updatedAt: number;
}

interface CapturePreviewView {
  id: string;
  projectId: string;
  jobId: string;
  questionId: string;
  windowTitle: string;
  imageRef: string;
  imageDataUrl?: string;
  rawAccessibilityText: string;
  accessibilityText: string | null;
  includeAccessibilityText: boolean;
  maskedTextPatterns: string[];
  continuous: false;
  state: "previewing" | "attached" | "discarded";
  at: number;
}

interface DictationDraftView {
  id: string;
  workerId: string;
  transcript: string;
  editableInstruction: string;
  mode: "dictation";
  sent: false;
  at: number;
}

interface CaptureStateView {
  drafts: Record<string, QuestionDraftView>;
  activeProjectId: string;
  captures: Record<string, CapturePreviewView>;
  micState: "idle" | "dictating" | "voice-session" | "muted";
  dictations: DictationDraftView[];
  uploadCount: number;
}

export function CaptureSharePanel({ profiles }: { profiles: readonly Profile[] }) {
  const [state, setState] = useState<CaptureStateView | null>(null);
  const [shareStatus, setShareStatus] = useState<WindowsShareStatus | null>(null);
  const [windows, setWindows] = useState<NativeWindowInfo[]>([]);
  const [selectedHwnd, setSelectedHwnd] = useState("");
  const [includeA11y, setIncludeA11y] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [projectId, setProjectId] = useState("default");
  const [jobId, setJobId] = useState("quick-ask");
  const [questionId, setQuestionId] = useState("main");
  const [shareKind, setShareKind] = useState<"selection" | "link" | "file" | "image">("selection");
  const [shareVia, setShareVia] = useState<"windows-share" | "paste">("windows-share");
  const [shareLabel, setShareLabel] = useState("");
  const [shareValue, setShareValue] = useState("");
  const [draftText, setDraftText] = useState("");
  const [maskInputs, setMaskInputs] = useState<Record<string, string>>({});
  const [dictWorker, setDictWorker] = useState(profiles[0]?.id ?? "lead");
  const [dictText, setDictText] = useState("");

  const load = useCallback(async () => {
    setError(null);
    try {
      const [cap, statusRes] = await Promise.all([
        pilotApi<CaptureStateView>("/api/kerr/pilot/capture"),
        pilotApi<{ status: WindowsShareStatus }>("/api/kerr/pilot/capture", { action: "share-status" }),
      ]);
      setState(cap);
      setProjectId(cap.activeProjectId || "default");
      setShareStatus(statusRes.status);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const refreshWindows = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await pilotApi<{ ok: true; windows: NativeWindowInfo[] }>("/api/kerr/pilot/capture", { action: "list-windows" });
      setWindows(res.windows ?? []);
      if (res.windows?.length && !res.windows.some((w) => w.hwnd === selectedHwnd)) {
        setSelectedHwnd(res.windows[0]!.hwnd);
      }
      toast(`Found ${res.windows?.length ?? 0} open Windows desktop window(s).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const previews = Object.values(state?.captures ?? {}).filter((c) => c.state === "previewing");
  const drafts = Object.values(state?.drafts ?? {}).sort((a, b) => b.updatedAt - a.updatedAt);

  return (
    <section className="roadmap-panel" aria-label="Capture and Share">
      <header className="roadmap-panel-head">
        <div>
          <h3>Capture &amp; Share</h3>
          <p className="quiet">On-demand single-window capture, Windows Share staging, isolated question drafts, and separate dictation.</p>
        </div>
        <div className="founder-actions">
          <span className="roadmap-pill ok">0 uploads: {state?.uploadCount ?? 0}</span>
          <span className="roadmap-pill muted">Mic: {state?.micState ?? "idle"}</span>
          <button type="button" className="ghost small" disabled={busy} onClick={() => void load()}>Refresh</button>
        </div>
      </header>
      {error && <p className="roadmap-alert" role="alert">{error}</p>}

      <div className="pilot-grid-2">
        {/* Windows Share & Send To Hooks (Proposal 17) */}
        <article className="roadmap-card pilot-stack">
          <div className="roadmap-row-top">
            <h4>Windows Share &amp; Send To</h4>
            <span className={`roadmap-pill ${shareStatus?.sendToRegistered || shareStatus?.protocolRegistered ? "ok" : "muted"}`}>
              {shareStatus?.sendToRegistered || shareStatus?.protocolRegistered ? "Enabled" : "Not enabled"}
            </span>
          </div>
          <p className="quiet">
            Opt-in user-scoped registration (HKCU protocol <code>kerr-share://</code> and Explorer <code>Send To</code>).
            Shared items land locally in a draft and never upload or send automatically.
          </p>
          <div className="founder-actions">
            <span className={`roadmap-pill ${shareStatus?.protocolRegistered ? "ok" : "muted"}`}>
              Protocol: {shareStatus?.protocolRegistered ? "Registered" : "Off"}
            </span>
            <span className={`roadmap-pill ${shareStatus?.sendToRegistered ? "ok" : "muted"}`}>
              Send To: {shareStatus?.sendToRegistered ? "Registered" : "Off"}
            </span>
          </div>
          <div className="founder-actions">
            <button
              type="button"
              className="primary small"
              disabled={busy || shareStatus?.platformSupported === false}
              onClick={() => void runAction(async () => {
                await pilotApi("/api/kerr/pilot/capture", { action: "register-share" });
                toast("Registered Windows Send To and kerr-share:// target.");
              })}
            >
              Enable Windows Share / Send To
            </button>
            <button
              type="button"
              className="ghost small"
              disabled={busy || (!shareStatus?.protocolRegistered && !shareStatus?.sendToRegistered)}
              onClick={() => void runAction(async () => {
                await pilotApi("/api/kerr/pilot/capture", { action: "unregister-share" });
                toast("Removed Windows Share and Send To hooks.");
              })}
            >
              Unregister
            </button>
          </div>

          <form
            className="roadmap-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!shareLabel.trim() && !shareValue.trim()) return;
              void runAction(async () => {
                await pilotApi("/api/kerr/pilot/capture", {
                  action: "stage-share",
                  projectId,
                  jobId,
                  questionId,
                  kind: shareKind,
                  via: shareVia,
                  label: shareLabel.trim() || shareValue.trim().slice(0, 60) || "Shared item",
                  ...(shareKind === "link" ? { url: shareValue.trim() } : shareKind === "file" ? { path: shareValue.trim() } : { content: shareValue }),
                });
                setShareLabel("");
                setShareValue("");
                toast("Staged locally in draft (0 uploads, 0 sends).");
              });
            }}
          >
            <div className="roadmap-grid-2">
              <label>
                Payload kind
                <select value={shareKind} onChange={(e) => setShareKind(e.target.value as typeof shareKind)}>
                  <option value="selection">Selection / note</option>
                  <option value="link">Link URL</option>
                  <option value="file">File path</option>
                  <option value="image">Image ref</option>
                </select>
              </label>
              <label>
                Source
                <select value={shareVia} onChange={(e) => setShareVia(e.target.value as typeof shareVia)}>
                  <option value="windows-share">Windows Share</option>
                  <option value="paste">Paste fallback</option>
                </select>
              </label>
            </div>
            <label>
              Label
              <input value={shareLabel} onChange={(e) => setShareLabel(e.target.value)} placeholder="Spec snippet or screenshot" />
            </label>
            <label>
              Content / URL / File path
              <input value={shareValue} onChange={(e) => setShareValue(e.target.value)} placeholder="Paste link, path, or excerpt" />
            </label>
            <div className="founder-actions">
              <button type="submit" className="ghost small" disabled={busy}>Stage into draft</button>
            </div>
          </form>
        </article>

        {/* On-Demand Single-Window Capture (Proposal 18) */}
        <article className="roadmap-card pilot-stack">
          <div className="roadmap-row-top">
            <h4>On-Demand Window Capture</h4>
            <span className="roadmap-pill ok">Single shot · never continuous</span>
          </div>
          <p className="quiet">
            Pick one open Windows window to capture once. Review the image, redact text if needed, attach to the target draft, or cancel to delete the PNG from disk.
          </p>
          <div className="founder-actions">
            <button type="button" className="ghost small" disabled={busy} onClick={() => void refreshWindows()}>
              List open windows
            </button>
            <label className="pilot-inline-check">
              <input type="checkbox" checked={includeA11y} onChange={(e) => setIncludeA11y(e.target.checked)} />
              Include Windows accessibility text
            </label>
          </div>
          <div className="roadmap-form">
            <label>
              Target open window ({windows.length})
              <select value={selectedHwnd} onChange={(e) => setSelectedHwnd(e.target.value)}>
                <option value="">{windows.length ? "Choose a window" : "Click 'List open windows' first"}</option>
                {windows.map((w) => (
                  <option key={w.hwnd} value={w.hwnd}>
                    {w.title} ({w.processName || "win32"} · {w.width}x{w.height})
                  </option>
                ))}
              </select>
            </label>
            <div className="founder-actions">
              <button
                type="button"
                className="primary small"
                disabled={busy || !selectedHwnd}
                onClick={() => void runAction(async () => {
                  await pilotApi("/api/kerr/pilot/capture", {
                    action: "capture-live-window",
                    hwnd: selectedHwnd,
                    projectId,
                    jobId,
                    questionId,
                    includeAccessibilityText: includeA11y,
                  });
                  toast("Captured window preview locally.");
                })}
              >
                Capture window once
              </button>
            </div>
          </div>

          {previews.length > 0 && (
            <div className="pilot-stack">
              {previews.map((cap) => (
                <div key={cap.id} className="pilot-subcard">
                  <div className="roadmap-row-top">
                    <strong>{cap.windowTitle}</strong>
                    <span className="roadmap-pill muted">continuous: false</span>
                  </div>
                  {cap.imageDataUrl && (
                    <img className="pilot-capture-img" src={cap.imageDataUrl} alt={`Capture preview of ${cap.windowTitle}`} />
                  )}
                  <div className="pilot-stack">
                    <label className="pilot-inline-check">
                      <input
                        type="checkbox"
                        checked={cap.includeAccessibilityText}
                        onChange={(e) => void runAction(async () => {
                          await pilotApi("/api/kerr/pilot/capture", {
                            action: "edit-capture",
                            captureId: cap.id,
                            includeAccessibilityText: e.target.checked,
                          });
                        })}
                      />
                      Keep accessibility text ({cap.rawAccessibilityText.length} chars)
                    </label>
                    {cap.includeAccessibilityText && (
                      <>
                        <div className="founder-actions">
                          <input
                            className="pilot-flex-input"
                            value={maskInputs[cap.id] ?? cap.maskedTextPatterns.join(", ")}
                            onChange={(e) => setMaskInputs((prev) => ({ ...prev, [cap.id]: e.target.value }))}
                            placeholder="Text patterns to redact (comma-separated)"
                          />
                          <button
                            type="button"
                            className="ghost small"
                            disabled={busy}
                            onClick={() => void runAction(async () => {
                              await pilotApi("/api/kerr/pilot/capture", {
                                action: "edit-capture",
                                captureId: cap.id,
                                maskedTextPatterns: splitCsv(maskInputs[cap.id] ?? ""),
                              });
                              toast("Updated capture text masks.");
                            })}
                          >
                            Apply mask
                          </button>
                        </div>
                        <pre className="founder-literal">{cap.accessibilityText || "(No text extracted)"}</pre>
                      </>
                    )}
                  </div>
                  <div className="founder-actions">
                    <button
                      type="button"
                      className="primary small"
                      disabled={busy}
                      onClick={() => void runAction(async () => {
                        await pilotApi("/api/kerr/pilot/capture", { action: "commit-capture", captureId: cap.id });
                        toast("Attached capture to draft (still local, unsent).");
                      })}
                    >
                      Attach to draft
                    </button>
                    <button
                      type="button"
                      className="ghost small"
                      disabled={busy}
                      onClick={() => void runAction(async () => {
                        const out = await pilotApi<{ discarded: boolean; fileDeleted: boolean }>("/api/kerr/pilot/capture", {
                          action: "cancel-capture",
                          captureId: cap.id,
                        });
                        toast(out.fileDeleted ? "Capture discarded and PNG deleted from disk." : "Capture preview discarded.");
                      })}
                    >
                      Cancel &amp; delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </article>
      </div>

      {/* Isolated Drafts & Dictation (Proposals 19 & 20) */}
      <div className="pilot-grid-2">
        <article className="roadmap-card pilot-stack">
          <div className="roadmap-row-top">
            <h4>Isolated Question Drafts</h4>
            <span className="roadmap-pill muted">Active project: {state?.activeProjectId ?? projectId}</span>
          </div>
          <div className="roadmap-form">
            <div className="roadmap-grid-3">
              <label>
                Project
                <input value={projectId} onChange={(e) => setProjectId(e.target.value)} />
              </label>
              <label>
                Job
                <input value={jobId} onChange={(e) => setJobId(e.target.value)} />
              </label>
              <label>
                Question
                <input value={questionId} onChange={(e) => setQuestionId(e.target.value)} />
              </label>
            </div>
            <label>
              Draft text
              <textarea rows={2} value={draftText} onChange={(e) => setDraftText(e.target.value)} placeholder="Notes tied only to this project and question" />
            </label>
            <div className="founder-actions">
              <button
                type="button"
                className="ghost small"
                disabled={busy}
                onClick={() => void runAction(async () => {
                  await pilotApi("/api/kerr/pilot/capture", { action: "switch-project", projectId });
                  toast(`Switched active project to ${projectId} without leaking drafts.`);
                })}
              >
                Switch project
              </button>
              <button
                type="button"
                className="primary small"
                disabled={busy}
                onClick={() => void runAction(async () => {
                  await pilotApi("/api/kerr/pilot/capture", { action: "upsert-draft", projectId, jobId, questionId, text: draftText });
                  toast("Saved isolated draft.");
                })}
              >
                Save draft
              </button>
              <button
                type="button"
                className="ghost small"
                disabled={busy}
                onClick={() => void runAction(async () => {
                  await pilotApi("/api/kerr/pilot/capture", { action: "upsert-draft", projectId, jobId, questionId, skip: true });
                  toast("Marked question unresolved (skipped).");
                })}
              >
                Skip (keep unresolved)
              </button>
            </div>
          </div>

          {drafts.length > 0 && (
            <ul className="pilot-list">
              {drafts.slice(0, 6).map((d) => (
                <li key={d.key} className="pilot-subcard">
                  <div className="roadmap-row-top">
                    <strong>{d.projectId} / {d.questionId}</strong>
                    <span className={`roadmap-pill ${d.status === "unresolved" ? "warn" : "muted"}`}>
                      {d.status} · {d.attachments.length} attachment(s)
                    </span>
                  </div>
                  {d.text && <p className="quiet">{d.text}</p>}
                  {d.attachments.length > 0 && (
                    <div className="pilot-chip-row">
                      {d.attachments.map((att) => (
                        <span key={att.id} className="roadmap-pill muted">{att.kind}: {att.label}</span>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </article>

        <article className="roadmap-card pilot-stack">
          <div className="roadmap-row-top">
            <h4>Dictation &amp; Mic State</h4>
            <span className={`roadmap-pill ${state?.micState === "dictating" ? "warn" : state?.micState === "voice-session" ? "ok" : "muted"}`}>
              {state?.micState ?? "idle"}
            </span>
          </div>
          <p className="quiet">
            Dictation is kept strictly separate from two-way voice sessions and creates an editable worker instruction before sending.
          </p>
          <div className="founder-actions" role="group" aria-label="Microphone mode">
            {(["idle", "dictating", "voice-session", "muted"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                className={state?.micState === mode ? "primary small" : "ghost small"}
                disabled={busy}
                onClick={() => void runAction(async () => {
                  await pilotApi("/api/kerr/pilot/capture", { action: "mic-state", mode });
                })}
              >
                {mode}
              </button>
            ))}
          </div>
          <form
            className="roadmap-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!dictText.trim()) return;
              void runAction(async () => {
                await pilotApi("/api/kerr/pilot/capture", { action: "dictate", workerId: dictWorker, transcript: dictText });
                setDictText("");
                toast("Created editable worker instruction from dictation.");
              });
            }}
          >
            <label>
              Target worker
              <select value={dictWorker} onChange={(e) => setDictWorker(e.target.value)}>
                <option value="lead">Lead</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>{displayName(p.name)}</option>
                ))}
              </select>
            </label>
            <label>
              Dictated transcript
              <textarea rows={2} value={dictText} onChange={(e) => setDictText(e.target.value)} placeholder="Type or paste dictated text to stage as an editable instruction" />
            </label>
            <div className="founder-actions">
              <button type="submit" className="primary small" disabled={busy || !dictText.trim()}>
                Create editable instruction
              </button>
            </div>
          </form>
          {(state?.dictations.length ?? 0) > 0 && (
            <ul className="pilot-list">
              {(state?.dictations ?? []).slice(-4).reverse().map((item) => (
                <li key={item.id} className="pilot-subcard">
                  <div className="roadmap-row-top">
                    <strong>Worker: {item.workerId}</strong>
                    <span className="roadmap-pill ok">Editable · unsent</span>
                  </div>
                  <p className="quiet">{item.editableInstruction}</p>
                </li>
              ))}
            </ul>
          )}
        </article>
      </div>
    </section>
  );
}

// ============================================================================
// 2. Debug Comparator Panel (Proposals 21, 22, 23, 24)
// ============================================================================

interface SavedActionView {
  id: string;
  projectId: string;
  kind: "start-demo" | "load-fixture" | "run-checks";
  label: string;
  command: string;
  windowsCommand?: string;
  host: string;
  folder: string;
  expectedOutput: string;
  requiresReviewBeforeRun: boolean;
}

interface DebugHypothesisView {
  id: string;
  title: string;
  disprovingSignal: string;
  status: "pending" | "supported" | "ruled-out" | "inconclusive";
  observations: string[];
}

interface ReplayEventView {
  seq: number;
  atMs: number;
  name: string;
  detail: string;
}

interface BeforeAfterView {
  firstDifferingEvent: { seq: number; before: ReplayEventView | null; after: ReplayEventView | null } | null;
  passedBefore: boolean;
  passedAfter: boolean;
  temporaryLogsRemoved: boolean;
  cleanRerunPassed: boolean;
  timingChangedAfterCleanup: boolean;
}

interface LinkedRepoView {
  id: string;
  role: "client" | "service" | "shared";
  path: string;
  baseCommit: string;
  worktree: string;
  checkCommand: string;
  checksPassed: boolean | null;
  reviewStatus: "pending" | "approved" | "changes-requested";
  publishStatus: "unpublished" | "ready" | "published";
  touched: boolean;
}

interface DebugInvestigationView {
  id: string;
  projectId: string;
  title: string;
  fixtureId: string;
  reproduced: boolean;
  status: "open" | "inconclusive" | "resolved";
  smallestFailingCase: string | null;
  hypotheses: DebugHypothesisView[];
  comparison?: BeforeAfterView;
  linkedRepos: LinkedRepoView[];
  contractCheckPassed: boolean | null;
}

interface DebugStateView {
  actions: Record<string, SavedActionView>;
  investigations: Record<string, DebugInvestigationView>;
}

export function DebugComparatorPanel({ defaultCwd }: { defaultCwd: string | null }) {
  const [state, setState] = useState<DebugStateView>({ actions: {}, investigations: {} });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [actKind, setActKind] = useState<"start-demo" | "load-fixture" | "run-checks">("run-checks");
  const [actLabel, setActLabel] = useState("");
  const [actCmd, setActCmd] = useState("");
  const [actWinCmd, setActWinCmd] = useState("");
  const [actFolder, setActFolder] = useState(defaultCwd ?? ".");
  const [actExpect, setActExpect] = useState("Exit code 0");

  const [invTitle, setInvTitle] = useState("");
  const [invFixture, setInvFixture] = useState("fixture-1");
  const [invHypLines, setInvHypLines] = useState("Stale cache race | Clean cache still fails\nSocket reconnect drop | Packet trace shows clean ACK");
  const [invReposText, setInvReposText] = useState("client, service");
  const [replayCommand, setReplayCommand] = useState("");
  const [replayBeforeDir, setReplayBeforeDir] = useState(defaultCwd ?? "");
  const [replayAfterDir, setReplayAfterDir] = useState(defaultCwd ?? "");
  const [replayCleanDir, setReplayCleanDir] = useState(defaultCwd ?? "");

  const load = useCallback(async () => {
    setError(null);
    try {
      setState(await pilotApi<DebugStateView>("/api/kerr/pilot/debug"));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const actions = Object.values(state.actions);
  const investigations = Object.values(state.investigations);

  return (
    <section className="roadmap-panel" aria-label="Debug Comparator">
      <header className="roadmap-panel-head">
        <div>
          <h3>Debug Comparator</h3>
          <p className="quiet">Saved project actions with review gates, competing hypotheses, before/after replay, and independent multi-repo checks.</p>
        </div>
        <button type="button" className="ghost small" disabled={busy} onClick={() => void load()}>Refresh</button>
      </header>
      {error && <p className="roadmap-alert" role="alert">{error}</p>}

      <div className="pilot-grid-2">
        <article className="roadmap-card pilot-stack">
          <h4>Saved Project Actions</h4>
          <form
            className="roadmap-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!actLabel.trim() || !actCmd.trim()) return;
              void run(async () => {
                await pilotApi("/api/kerr/pilot/debug", {
                  action: "save-action",
                  kind: actKind,
                  label: actLabel,
                  command: actCmd,
                  windowsCommand: actWinCmd || undefined,
                  folder: actFolder || ".",
                  expectedOutput: actExpect,
                  reviewed: false,
                });
                setActLabel("");
                setActCmd("");
                setActWinCmd("");
                toast("Saved action (flagged for review before run).");
              });
            }}
          >
            <div className="roadmap-grid-2">
              <label>
                Action kind
                <select value={actKind} onChange={(e) => setActKind(e.target.value as typeof actKind)}>
                  <option value="start-demo">Start demo</option>
                  <option value="load-fixture">Load fixture</option>
                  <option value="run-checks">Run checks</option>
                </select>
              </label>
              <label>
                Label
                <input value={actLabel} onChange={(e) => setActLabel(e.target.value)} placeholder="Smoke test server" />
              </label>
            </div>
            <label>
              Command
              <input value={actCmd} onChange={(e) => setActCmd(e.target.value)} placeholder="npm test" />
            </label>
            <div className="roadmap-grid-2">
              <label>
                Windows command (optional)
                <input value={actWinCmd} onChange={(e) => setActWinCmd(e.target.value)} placeholder="npm.cmd test" />
              </label>
              <label>
                Expected output
                <input value={actExpect} onChange={(e) => setActExpect(e.target.value)} />
              </label>
            </div>
            <label>
              Folder
              <input value={actFolder} onChange={(e) => setActFolder(e.target.value)} />
            </label>
            <div className="founder-actions">
              <button type="submit" className="primary small" disabled={busy}>Save project action</button>
            </div>
          </form>

          {actions.length > 0 && (
            <ul className="pilot-list">
              {actions.map((a) => (
                <li key={a.id} className="pilot-subcard">
                  <div className="roadmap-row-top">
                    <strong>{a.label}</strong>
                    <span className={`roadmap-pill ${a.requiresReviewBeforeRun ? "warn" : "ok"}`}>
                      {a.requiresReviewBeforeRun ? "Needs review" : "Reviewed"}
                    </span>
                  </div>
                  <p className="quiet"><code>{a.windowsCommand || a.command}</code> · {a.kind} · {a.expectedOutput}</p>
                  {a.requiresReviewBeforeRun && (
                    <div className="founder-actions">
                      <button
                        type="button"
                        className="ghost small"
                        disabled={busy}
                        onClick={() => void run(async () => {
                          await pilotApi("/api/kerr/pilot/debug", { action: "review-action", actionId: a.id });
                          toast(`Approved ${a.label}.`);
                        })}
                      >
                        Approve definition
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </article>

        <article className="roadmap-card pilot-stack">
          <h4>New Investigation</h4>
          <form
            className="roadmap-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!invTitle.trim()) return;
              const hypotheses = invHypLines
                .split("\n")
                .map((line) => line.trim())
                .filter(Boolean)
                .map((line, i) => {
                  const [title, signal] = line.split("|").map((s) => s.trim());
                  return { id: `h-${i + 1}`, title: title || `Hypothesis ${i + 1}`, disprovingSignal: signal || "Fails control check" };
                });
              const linkedRepos = splitCsv(invReposText).map((roleRaw, i) => {
                const role = roleRaw === "service" || roleRaw === "shared" ? roleRaw : "client";
                return {
                  id: `repo-${role}-${i + 1}`,
                  role,
                  path: `${defaultCwd ?? "."}/${role}`,
                  baseCommit: "HEAD",
                  worktree: `.worktrees/${role}`,
                  checkCommand: "npm test",
                };
              });
              void run(async () => {
                await pilotApi("/api/kerr/pilot/debug", {
                  action: "create-investigation",
                  title: invTitle,
                  fixtureId: invFixture || "fixture-1",
                  hypotheses,
                  linkedRepos,
                });
                setInvTitle("");
                toast("Created debug investigation.");
              });
            }}
          >
            <div className="roadmap-grid-2">
              <label>
                Bug title
                <input value={invTitle} onChange={(e) => setInvTitle(e.target.value)} placeholder="Cold reconnect drops event #2" />
              </label>
              <label>
                Fixture ID
                <input value={invFixture} onChange={(e) => setInvFixture(e.target.value)} />
              </label>
            </div>
            <label>
              Competing hypotheses (one per line: title | disproving signal)
              <textarea rows={3} value={invHypLines} onChange={(e) => setInvHypLines(e.target.value)} />
            </label>
            <label>
              Linked repo roles (comma-separated: client, service, shared)
              <input value={invReposText} onChange={(e) => setInvReposText(e.target.value)} />
            </label>
            <div className="founder-actions">
              <button type="submit" className="primary small" disabled={busy}>Create investigation</button>
            </div>
          </form>
        </article>
      </div>

      {investigations.length > 0 && (
        <div className="pilot-stack">
          {investigations.map((inv) => (
            <article key={inv.id} className="roadmap-card pilot-stack">
              <div className="roadmap-row-top">
                <div>
                  <h4>{inv.title}</h4>
                  <span className="quiet">Fixture: {inv.fixtureId}{inv.smallestFailingCase ? ` · Min repro: ${inv.smallestFailingCase}` : ""}</span>
                </div>
                <span className={`roadmap-pill ${inv.status === "resolved" ? "ok" : inv.status === "inconclusive" ? "warn" : "muted"}`}>
                  {inv.status}
                </span>
              </div>

              {/* Hypotheses (Proposal 22) */}
              <div className="pilot-stack">
                {inv.hypotheses.map((h) => (
                  <div key={h.id} className="pilot-subcard">
                    <div className="roadmap-row-top">
                      <strong>{h.title}</strong>
                      <span className={`roadmap-pill ${h.status === "supported" ? "ok" : h.status === "ruled-out" ? "err" : h.status === "inconclusive" ? "warn" : "muted"}`}>
                        {h.status}
                      </span>
                    </div>
                    <p className="quiet">Disproving signal: {h.disprovingSignal}</p>
                    <div className="founder-actions">
                      <button
                        type="button"
                        className="ghost small"
                        disabled={busy}
                        onClick={() => void run(async () => {
                          await pilotApi("/api/kerr/pilot/debug", {
                            action: "evaluate-fixture",
                            investigationId: inv.id,
                            reproduced: true,
                            smallestFailingCase: `${inv.fixtureId}-min`,
                            observations: [{ hypothesisId: h.id, matchedDisprovingSignal: true, note: "Disproving signal observed" }],
                          });
                        })}
                      >
                        Rule out
                      </button>
                      <button
                        type="button"
                        className="ghost small"
                        disabled={busy}
                        onClick={() => void run(async () => {
                          await pilotApi("/api/kerr/pilot/debug", {
                            action: "evaluate-fixture",
                            investigationId: inv.id,
                            reproduced: true,
                            smallestFailingCase: `${inv.fixtureId}-min`,
                            observations: [{ hypothesisId: h.id, supported: true, note: "Fixture confirmed hypothesis" }],
                          });
                        })}
                      >
                        Support
                      </button>
                      <button
                        type="button"
                        className="ghost small"
                        disabled={busy}
                        onClick={() => void run(async () => {
                          await pilotApi("/api/kerr/pilot/debug", {
                            action: "evaluate-fixture",
                            investigationId: inv.id,
                            reproduced: false,
                            observations: [{ hypothesisId: h.id, note: "Could not reproduce cleanly" }],
                          });
                        })}
                      >
                        Mark inconclusive
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Before/After Replay (Proposal 23 — real host execution, zero client-supplied passes) */}
              <div className="pilot-subcard">
                <div className="roadmap-row-top">
                  <strong>Before / After Replay (Host-executed)</strong>
                </div>
                <div className="roadmap-grid-2">
                  <input value={replayCommand} onChange={(e) => setReplayCommand(e.target.value)} placeholder="Fixture command (e.g. node repro.mjs)" aria-label="Replay command" />
                  <input value={replayBeforeDir} onChange={(e) => setReplayBeforeDir(e.target.value)} placeholder="Before directory" aria-label="Before directory" />
                  <input value={replayAfterDir} onChange={(e) => setReplayAfterDir(e.target.value)} placeholder="After directory" aria-label="After directory" />
                  <input value={replayCleanDir} onChange={(e) => setReplayCleanDir(e.target.value)} placeholder="Clean rerun directory" aria-label="Clean rerun directory" />
                </div>
                <div className="founder-actions">
                  <button
                    type="button"
                    className="ghost small"
                    disabled={busy || !replayCommand.trim() || !replayBeforeDir.trim() || !replayAfterDir.trim() || !replayCleanDir.trim()}
                    onClick={() => void run(async () => {
                      await pilotApi("/api/kerr/pilot/debug", {
                        action: "compare-replay",
                        investigationId: inv.id,
                        command: replayCommand.trim(),
                        beforeDir: replayBeforeDir.trim(),
                        afterDir: replayAfterDir.trim(),
                        cleanDir: replayCleanDir.trim(),
                      });
                      toast("Executed host before/after/clean replay.");
                    })}
                  >
                    Run host replay
                  </button>
                </div>
                {inv.comparison && (
                  <div className="pilot-chip-row">
                    <span className="roadmap-pill ok">
                      First diff: #{inv.comparison.firstDifferingEvent?.seq ?? "none"} ({inv.comparison.firstDifferingEvent?.before?.detail ?? "-"} -&gt; {inv.comparison.firstDifferingEvent?.after?.detail ?? "-"})
                    </span>
                    <span className={`roadmap-pill ${inv.comparison.cleanRerunPassed ? "ok" : "err"}`}>
                      Clean rerun: {inv.comparison.cleanRerunPassed ? "Passed" : "Failed"}
                    </span>
                    <span className={`roadmap-pill ${inv.comparison.timingChangedAfterCleanup ? "warn" : "ok"}`}>
                      {inv.comparison.timingChangedAfterCleanup ? "Timing shifted after log cleanup" : "Timing stable after cleanup"}
                    </span>
                  </div>
                )}
              </div>

              {/* Multi-Repo Independent Controls (Proposal 24) */}
              {inv.linkedRepos.length > 0 && (
                <div className="pilot-stack">
                  <strong>Linked Repositories (independent checks, review, publish)</strong>
                  {inv.linkedRepos.map((repo) => (
                    <div key={repo.id} className="pilot-subcard">
                      <div className="roadmap-row-top">
                        <span><strong>{repo.id}</strong> ({repo.role}) · {repo.worktree}</span>
                        <span className={`roadmap-pill ${repo.touched ? "ok" : "muted"}`}>
                          {repo.touched ? "Touched" : "Untouched"}
                        </span>
                      </div>
                      <div className="founder-actions">
                        <span className="roadmap-pill muted">Checks: {repo.checksPassed === null ? "not run" : repo.checksPassed ? "pass" : "fail"}</span>
                        <span className="roadmap-pill muted">Review: {repo.reviewStatus}</span>
                        <span className="roadmap-pill muted">Publish: {repo.publishStatus}</span>
                        <button
                          type="button"
                          className="ghost small"
                          disabled={busy}
                          onClick={() => void run(async () => {
                            await pilotApi("/api/kerr/pilot/debug", {
                              action: "update-repo",
                              investigationId: inv.id,
                              repoId: repo.id,
                              patch: { checksPassed: true, touched: true },
                              contractCheckPassed: true,
                            });
                          })}
                        >
                          Pass checks
                        </button>
                        <button
                          type="button"
                          className="ghost small"
                          disabled={busy}
                          onClick={() => void run(async () => {
                            await pilotApi("/api/kerr/pilot/debug", {
                              action: "update-repo",
                              investigationId: inv.id,
                              repoId: repo.id,
                              patch: { reviewStatus: "approved", publishStatus: "ready", touched: true },
                            });
                          })}
                        >
                          Approve &amp; Ready
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

// ============================================================================
// 3. Selective Review Panel (Proposals 25, 26, 27, 28)
// ============================================================================

interface ReviewDraftView {
  id: string;
  revision: number;
  paragraphs: string[];
  pendingCommentIds: string[];
  humanEditedParagraphs: Record<number, { text: string; at: number }>;
}

interface CommentForkView {
  id: string;
  draftId: string;
  commentId: string;
  baseRevision: number;
  proposedText: string;
  status: "private" | "adopted" | "discarded";
}

interface SelectionChangeView {
  id: string;
  selection: { id: string; start: number; end: number; label: string };
  beforeText: string;
  afterText: string;
  decision: "pending" | "keep" | "edit" | "discard";
  editedText?: string;
}

interface BatchOpView {
  id: string;
  draftId: string;
  instruction: string;
  reversible: boolean;
  externalActionNote?: string;
  changes: SelectionChangeView[];
  overlappingPairs: Array<[string, string]>;
  applied: boolean;
  undone: boolean;
}

interface SafeUndoPreviewView {
  operationId: string;
  reversible: boolean;
  externalActionWarning?: string;
  restoredIndices: number[];
  collisions: Array<{ index: number; currentHumanText: string; operationBeforeText: string; action: string }>;
}

interface QueuedInstructionView {
  id: string;
  jobId: string;
  text: string;
  unread: boolean;
  status: "queued" | "claimed" | "active" | "completed" | "recalled";
  claimedBy?: string;
  corrections: Array<{ text: string; at: number }>;
}

interface ReviewStateView {
  drafts: Record<string, ReviewDraftView>;
  forks: Record<string, CommentForkView>;
  operations: Record<string, BatchOpView>;
  queue: QueuedInstructionView[];
}

export function SelectiveReviewPanel({ profiles }: { profiles: readonly Profile[] }) {
  const [state, setState] = useState<ReviewStateView>({ drafts: {}, forks: {}, operations: {}, queue: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedDraftId, setSelectedDraftId] = useState("");
  const [draftBody, setDraftBody] = useState("Intro paragraph for release notes.\nPricing update summary.\nMigration checklist for admins.");
  const [forkCommentId, setForkCommentId] = useState("comment-1");
  const [forkProposed, setForkProposed] = useState("");
  const [batchInstruction, setBatchInstruction] = useState("Tighten wording");
  const [selectedParagraphs, setSelectedParagraphs] = useState<number[]>([]);
  const [selectionProposals, setSelectionProposals] = useState<Record<number, string>>({});
  const [manualEdits, setManualEdits] = useState<Record<string, string>>({});
  const [undoPreviews, setUndoPreviews] = useState<Record<string, SafeUndoPreviewView>>({});

  const [queueJob, setQueueJob] = useState("job-1");
  const [queueText, setQueueText] = useState("");
  const [correctionText, setCorrectionText] = useState("");
  const [lastRecallNote, setLastRecallNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const next = await pilotApi<ReviewStateView>("/api/kerr/pilot/review");
      setState(next);
      const ids = Object.keys(next.drafts);
      if (ids.length && (!selectedDraftId || !next.drafts[selectedDraftId])) {
        setSelectedDraftId(ids[0]!);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [selectedDraftId]);

  useEffect(() => { void load(); }, [load]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const drafts = Object.values(state.drafts);
  const activeDraft = selectedDraftId ? state.drafts[selectedDraftId] : drafts[0];
  const forks = Object.values(state.forks).filter((f) => !activeDraft || f.draftId === activeDraft.id);
  const ops = Object.values(state.operations).filter((o) => !activeDraft || o.draftId === activeDraft.id);
  const firstWorker = profiles[0]?.id ?? "worker-1";

  return (
    <section className="roadmap-panel" aria-label="Selective Review">
      <header className="roadmap-panel-head">
        <div>
          <h3>Selective Review &amp; Safe Undo</h3>
          <p className="quiet">Private comment forks, multi-selection Keep/Edit/Discard, human-safe inverse undo preview, and editable worker queue.</p>
        </div>
        <button type="button" className="ghost small" disabled={busy} onClick={() => void load()}>Refresh</button>
      </header>
      {error && <p className="roadmap-alert" role="alert">{error}</p>}

      <div className="pilot-grid-2">
        <article className="roadmap-card pilot-stack">
          <h4>Drafts &amp; Private Comment Fork</h4>
          <form
            className="roadmap-form"
            onSubmit={(e) => {
              e.preventDefault();
              const paragraphs = draftBody.split("\n").map((s) => s.trim()).filter(Boolean);
              if (!paragraphs.length) return;
              void run(async () => {
                const res = await pilotApi<{ draft: ReviewDraftView }>("/api/kerr/pilot/review", {
                  action: "create-draft",
                  paragraphs,
                  pendingCommentIds: ["comment-1", "comment-2"],
                });
                setSelectedDraftId(res.draft.id);
                toast(`Created draft ${res.draft.id}.`);
              });
            }}
          >
            <label>
              Draft paragraphs (one per line)
              <textarea rows={3} value={draftBody} onChange={(e) => setDraftBody(e.target.value)} />
            </label>
            <div className="founder-actions">
              <button type="submit" className="primary small" disabled={busy}>Create shared draft</button>
              {drafts.length > 0 && (
                <select aria-label="Select draft" value={activeDraft?.id ?? ""} onChange={(e) => setSelectedDraftId(e.target.value)}>
                  {drafts.map((d) => <option key={d.id} value={d.id}>{d.id} (rev {d.revision})</option>)}
                </select>
              )}
            </div>
          </form>

          {activeDraft && (
            <div className="pilot-stack">
              {activeDraft.paragraphs.map((p, idx) => {
                const editKey = `${activeDraft.id}:${idx}`;
                const checked = selectedParagraphs.includes(idx);
                return (
                  <div key={editKey} className="pilot-subcard">
                    <div className="roadmap-row-top">
                      <label className="inline">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setSelectedParagraphs((prev) =>
                              e.target.checked ? [...new Set([...prev, idx])].sort((a, b) => a - b) : prev.filter((n) => n !== idx),
                            );
                          }}
                        />
                        <strong>P{idx}</strong>
                      </label>
                      {activeDraft.humanEditedParagraphs[idx] && <span className="roadmap-pill ok">Human edited</span>}
                    </div>
                    <p>{p}</p>
                    {checked && (
                      <input
                        className="pilot-flex-input"
                        value={selectionProposals[idx] ?? ""}
                        onChange={(e) => setSelectionProposals((prev) => ({ ...prev, [idx]: e.target.value }))}
                        placeholder={`Proposed revision for P${idx} under "${batchInstruction}"`}
                        aria-label={`Proposed revision for P${idx}`}
                      />
                    )}
                    <div className="founder-actions">
                      <input
                        className="pilot-flex-input"
                        value={manualEdits[editKey] ?? ""}
                        onChange={(e) => setManualEdits((prev) => ({ ...prev, [editKey]: e.target.value }))}
                        placeholder="Manual human rewrite (preserved on safe undo)"
                      />
                      <button
                        type="button"
                        className="ghost small"
                        disabled={busy || !(manualEdits[editKey] ?? "").trim()}
                        onClick={() => void run(async () => {
                          await pilotApi("/api/kerr/pilot/review", {
                            action: "manual-edit",
                            draftId: activeDraft.id,
                            paragraphIndex: idx,
                            text: manualEdits[editKey]!,
                          });
                          setManualEdits((prev) => ({ ...prev, [editKey]: "" }));
                          toast(`Saved manual human edit on P${idx}.`);
                        })}
                      >
                        Save human edit
                      </button>
                    </div>
                  </div>
                );
              })}

              {/* Comment fork form (Proposal 25) */}
              <div className="pilot-subcard">
                <strong>Private Alternative Fork (shared draft stays untouched)</strong>
                <div className="roadmap-grid-2">
                  <input value={forkCommentId} onChange={(e) => setForkCommentId(e.target.value)} placeholder="Comment ID" />
                  <input value={forkProposed} onChange={(e) => setForkProposed(e.target.value)} placeholder="Private alternative text for P0" />
                </div>
                <div className="founder-actions">
                  <button
                    type="button"
                    className="ghost small"
                    disabled={busy || !forkProposed.trim()}
                    onClick={() => void run(async () => {
                      await pilotApi("/api/kerr/pilot/review", {
                        action: "fork-comment",
                        draftId: activeDraft.id,
                        commentId: forkCommentId || "comment-1",
                        selection: { id: "sel-0", start: 0, end: 0, label: "P0" },
                        discussion: ["Reviewer asked for a sharper opener"],
                        proposedText: forkProposed,
                      });
                      setForkProposed("");
                      toast("Opened private fork; shared draft unchanged.");
                    })}
                  >
                    Fork comment privately
                  </button>
                  <button
                    type="button"
                    className="primary small"
                    disabled={busy || selectedParagraphs.length === 0 || !batchInstruction.trim()}
                    onClick={() => void run(async () => {
                      const selections = selectedParagraphs
                        .filter((idx) => idx >= 0 && idx < activeDraft.paragraphs.length)
                        .map((idx) => {
                          const orig = activeDraft.paragraphs[idx] ?? "";
                          const custom = selectionProposals[idx]?.trim();
                          return {
                            selection: { id: `sel-${idx}`, start: idx, end: idx, label: `P${idx}` },
                            afterText: custom || `${orig} (${batchInstruction.trim()})`,
                          };
                        });
                      if (!selections.length) return;
                      await pilotApi("/api/kerr/pilot/review", {
                        action: "multi-edit",
                        draftId: activeDraft.id,
                        instruction: batchInstruction.trim(),
                        selections,
                      });
                      setSelectionProposals({});
                      toast(`Prepared multi-selection edit across ${selections.map((s) => s.selection.label).join(", ")}.`);
                    })}
                  >
                    Stage selected edit ({selectedParagraphs.length})
                  </button>
                </div>
              </div>

              {forks.length > 0 && (
                <ul className="pilot-list">
                  {forks.map((f) => (
                    <li key={f.id} className="pilot-subcard">
                      <div className="roadmap-row-top">
                        <strong>Fork of {f.commentId}</strong>
                        <span className="roadmap-pill ok">{f.status} · base rev {f.baseRevision}</span>
                      </div>
                      <p className="quiet">{f.proposedText}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </article>

        {/* Batch Operations, Safe Undo & Editable Queue (Proposals 26, 27, 28) */}
        <article className="roadmap-card pilot-stack">
          <h4>Multi-Selection Decisions &amp; Safe Undo</h4>
          <label className="roadmap-form">
            Batch instruction
            <input value={batchInstruction} onChange={(e) => setBatchInstruction(e.target.value)} />
          </label>
          {ops.length === 0 ? (
            <p className="quiet">Create a draft and click "Stage batch edit" to review per-selection Keep/Edit/Discard and safe undo previews.</p>
          ) : (
            <div className="pilot-stack">
              {ops.map((op) => {
                const preview = undoPreviews[op.id];
                return (
                  <div key={op.id} className="pilot-subcard">
                    <div className="roadmap-row-top">
                      <strong>{op.instruction}</strong>
                      <span className={`roadmap-pill ${op.overlappingPairs.length ? "err" : op.undone ? "muted" : op.applied ? "ok" : "warn"}`}>
                        {op.overlappingPairs.length ? "Overlap blocked" : op.undone ? "Undone" : op.applied ? "Applied" : "Pending review"}
                      </span>
                    </div>
                    {op.changes.map((chg) => (
                      <div key={chg.id} className="pilot-diff-row">
                        <span><strong>{chg.selection.label}</strong>: {chg.afterText}</span>
                        <span className="roadmap-pill muted">{chg.decision}</span>
                      </div>
                    ))}
                    <div className="founder-actions">
                      {!op.applied && op.overlappingPairs.length === 0 && (
                        <>
                          <button
                            type="button"
                            className="primary small"
                            disabled={busy}
                            onClick={() => void run(async () => {
                              const decisions: Record<string, { decision: "keep" | "discard" }> = {};
                              op.changes.forEach((c, i) => { decisions[c.id] = { decision: i === 0 ? "keep" : "discard" }; });
                              await pilotApi("/api/kerr/pilot/review", { action: "apply-decisions", operationId: op.id, decisions });
                              toast("Applied selective Keep/Discard decisions.");
                            })}
                          >
                            Keep P0 / Discard P1
                          </button>
                          <button
                            type="button"
                            className="ghost small"
                            disabled={busy}
                            onClick={() => void run(async () => {
                              const decisions: Record<string, { decision: "keep" }> = {};
                              op.changes.forEach((c) => { decisions[c.id] = { decision: "keep" }; });
                              await pilotApi("/api/kerr/pilot/review", { action: "apply-decisions", operationId: op.id, decisions });
                              toast("Kept all selections.");
                            })}
                          >
                            Keep all
                          </button>
                        </>
                      )}
                      {op.applied && !op.undone && (
                        <>
                          <button
                            type="button"
                            className="ghost small"
                            disabled={busy}
                            onClick={() => void run(async () => {
                              const res = await pilotApi<{ preview: SafeUndoPreviewView }>("/api/kerr/pilot/review", {
                                action: "preview-undo",
                                operationId: op.id,
                              });
                              setUndoPreviews((prev) => ({ ...prev, [op.id]: res.preview }));
                            })}
                          >
                            Preview safe undo
                          </button>
                          <button
                            type="button"
                            className="primary small"
                            disabled={busy}
                            onClick={() => void run(async () => {
                              const res = await pilotApi<{ ok: boolean; preview: SafeUndoPreviewView }>("/api/kerr/pilot/review", {
                                action: "apply-undo",
                                operationId: op.id,
                              });
                              setUndoPreviews((prev) => ({ ...prev, [op.id]: res.preview }));
                              toast("Applied safe undo while preserving human edits.");
                            })}
                          >
                            Apply safe undo
                          </button>
                        </>
                      )}
                    </div>
                    {preview && (
                      <div className={`roadmap-callout ${preview.collisions.length || !preview.reversible ? "warn" : ""}`}>
                        <div>Restores paragraphs: {preview.restoredIndices.length ? preview.restoredIndices.map((i) => `P${i}`).join(", ") : "none"}</div>
                        {preview.collisions.length > 0 && (
                          <div>Preserved manual human edit(s): {preview.collisions.map((c) => `P${c.index}`).join(", ")}</div>
                        )}
                        {preview.externalActionWarning && <div>{preview.externalActionWarning}</div>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <hr className="pilot-divider" />
          <h4>Editable Instruction Queue</h4>
          <form
            className="roadmap-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!queueText.trim()) return;
              void run(async () => {
                await pilotApi("/api/kerr/pilot/review", { action: "enqueue", jobId: queueJob || "job-1", text: queueText });
                setQueueText("");
              });
            }}
          >
            <div className="roadmap-grid-2">
              <input value={queueJob} onChange={(e) => setQueueJob(e.target.value)} placeholder="Job ID" />
              <input value={queueText} onChange={(e) => setQueueText(e.target.value)} placeholder="Next worker instruction" />
            </div>
            <div className="founder-actions">
              <button type="submit" className="primary small" disabled={busy || !queueText.trim()}>Enqueue</button>
              <input
                className="pilot-flex-input"
                value={correctionText}
                onChange={(e) => setCorrectionText(e.target.value)}
                placeholder="Correction text if already claimed"
              />
              <button
                type="button"
                className="ghost small"
                disabled={busy}
                onClick={() => void run(async () => {
                  const res = await pilotApi<{ action: string; item?: QueuedInstructionView; reportedAsUnsent: boolean }>("/api/kerr/pilot/review", {
                    action: "recall-or-correct",
                    correctionText: correctionText || undefined,
                  });
                  setCorrectionText("");
                  setLastRecallNote(
                    res.action === "recalled"
                      ? "Recalled unclaimed instruction."
                      : res.action === "corrected"
                        ? `Attached linked correction to active task owned by ${res.item?.claimedBy ?? "worker"}.`
                        : res.action === "active-needs-correction"
                          ? `Already claimed by ${res.item?.claimedBy ?? "worker"} (never reported as unsent). Enter correction text to append.`
                          : "Queue is empty.",
                  );
                })}
              >
                Recall / Correct last
              </button>
            </div>
          </form>
          {lastRecallNote && <div className="roadmap-callout">{lastRecallNote}</div>}
          {state.queue.length > 0 && (
            <ul className="pilot-list">
              {state.queue.slice(-5).reverse().map((q) => (
                <li key={q.id} className="pilot-subcard">
                  <div className="roadmap-row-top">
                    <span><strong>{q.jobId}</strong>: {q.text}</span>
                    <span className={`roadmap-pill ${q.status === "active" ? "ok" : q.status === "recalled" ? "muted" : "warn"}`}>
                      {q.claimedBy ? `Claimed by ${q.claimedBy}` : q.status}
                    </span>
                  </div>
                  {q.corrections.length > 0 && (
                    <p className="quiet">Corrections: {q.corrections.map((c) => c.text).join(" | ")}</p>
                  )}
                  {q.status === "queued" && (
                    <div className="founder-actions">
                      <button
                        type="button"
                        className="ghost small"
                        disabled={busy}
                        onClick={() => void run(async () => {
                          await pilotApi("/api/kerr/pilot/review", { action: "claim", instructionId: q.id, workerId: firstWorker });
                        })}
                      >
                        Claim by {firstWorker}
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </article>
      </div>
    </section>
  );
}

// ============================================================================
// 4. Delegation Inbox Panel (Proposals 29, 30, 31, 32)
// ============================================================================

interface AdvisorOpinionView {
  id: string;
  jobId: string;
  leadId: string;
  advisorId: string;
  question: string;
  allowedEvidence: string[];
  readOnly: true;
  maxReplies: 1;
  noNewWorkers: true;
  dissent?: string;
  recommendation?: string;
}

interface DirectQuestionView {
  id: string;
  jobId: string;
  leadId: string;
  senderId: string;
  recipientId: string;
  question: string;
  status: "pending" | "answered" | "timed-out-to-lead";
  response?: string;
  escalatedToLead?: string;
}

interface DiscoveryView {
  id: string;
  sourceJobId: string;
  title: string;
  extraScope: string;
  extraCostEstimate: string;
  disposition: "save-for-later" | "start-separately" | "add-to-job";
  launchedWork: boolean;
}

interface HandoffBudgetView {
  jobId: string;
  workerId: string;
  budgetTurns: number;
  usedTurns: number;
  reserveTurns: number;
  status: "running" | "handoff-reserved" | "incomplete";
  resumptionPoint: string;
  budgetExtended: false;
}

interface DelegationStateView {
  advisorOpinions: AdvisorOpinionView[];
  directQuestions: DirectQuestionView[];
  discoveries: DiscoveryView[];
  handoffBudgets: Record<string, HandoffBudgetView>;
  disconnectedWorkers: string[];
}

export function DelegationInboxPanel({ profiles }: { profiles: readonly Profile[] }) {
  const [state, setState] = useState<DelegationStateView>({
    advisorOpinions: [],
    directQuestions: [],
    discoveries: [],
    handoffBudgets: {},
    disconnectedWorkers: [],
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [advJob, setAdvJob] = useState("job-1");
  const [advLead, setAdvLead] = useState(profiles[0]?.id ?? "lead");
  const [advAdvisor, setAdvAdvisor] = useState("security-advisor");
  const [advQuestion, setAdvQuestion] = useState("");
  const [advRec, setAdvRec] = useState("");

  const [qaSender, setQaSender] = useState("qa-worker");
  const [qaRecipient, setQaRecipient] = useState("builder-worker");
  const [qaQuestion, setQaQuestion] = useState("");
  const [qaAnswer, setQaAnswer] = useState<Record<string, string>>({});

  const [discTitle, setDiscTitle] = useState("");
  const [discScope, setDiscScope] = useState("");
  const [discCost, setDiscCost] = useState("~15 min");
  const [discDisp, setDiscDisp] = useState<"save-for-later" | "start-separately" | "add-to-job">("save-for-later");

  const [hbJob, setHbJob] = useState("job-1");
  const [hbWorker, setHbWorker] = useState("builder-worker");
  const [hbBudget, setHbBudget] = useState("6");
  const [hbUsed, setHbUsed] = useState("5");
  const [hbResume, setHbResume] = useState("Verify final test suite before merge");

  const load = useCallback(async () => {
    setError(null);
    try {
      setState(await pilotApi<DelegationStateView>("/api/kerr/pilot/delegation"));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const builderDisconnected = state.disconnectedWorkers.includes(qaRecipient);

  return (
    <section className="roadmap-panel" aria-label="Delegation Inbox">
      <header className="roadmap-panel-head">
        <div>
          <h3>Delegation Inbox</h3>
          <p className="quiet">Read-only advisor opinions, single QA-to-builder follow-ups, set-aside discoveries, and reserved handoff turn budgets.</p>
        </div>
        <button type="button" className="ghost small" disabled={busy} onClick={() => void load()}>Refresh</button>
      </header>
      {error && <p className="roadmap-alert" role="alert">{error}</p>}

      <div className="pilot-grid-2">
        {/* Read-only advisor (Proposal 29) */}
        <article className="roadmap-card pilot-stack">
          <div className="roadmap-row-top">
            <h4>Read-Only Advisor Opinion</h4>
            <span className="roadmap-pill ok">1 reply · 0 extra workers</span>
          </div>
          <form
            className="roadmap-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!advQuestion.trim()) return;
              void run(async () => {
                await pilotApi("/api/kerr/pilot/delegation", {
                  action: "advisor",
                  jobId: advJob,
                  leadId: advLead,
                  advisorId: advAdvisor,
                  question: advQuestion,
                  allowedEvidence: ["diff-summary"],
                  recommendation: advRec || undefined,
                });
                setAdvQuestion("");
                setAdvRec("");
                toast("Recorded read-only advisor second opinion.");
              });
            }}
          >
            <div className="roadmap-grid-3">
              <label>Job <input value={advJob} onChange={(e) => setAdvJob(e.target.value)} /></label>
              <label>Lead <input value={advLead} onChange={(e) => setAdvLead(e.target.value)} /></label>
              <label>Advisor <input value={advAdvisor} onChange={(e) => setAdvAdvisor(e.target.value)} /></label>
            </div>
            <label>Decision question <input value={advQuestion} onChange={(e) => setAdvQuestion(e.target.value)} placeholder="Should we keep strict token scopes here?" /></label>
            <label>Recommendation (optional) <input value={advRec} onChange={(e) => setAdvRec(e.target.value)} placeholder="Keep admin scope read-only" /></label>
            <div className="founder-actions">
              <button type="submit" className="primary small" disabled={busy}>Request second opinion</button>
            </div>
          </form>
          {state.advisorOpinions.length > 0 && (
            <ul className="pilot-list">
              {state.advisorOpinions.slice(-4).reverse().map((op) => (
                <li key={op.id} className="pilot-subcard">
                  <div className="roadmap-row-top">
                    <strong>{op.advisorId} -&gt; {op.leadId}</strong>
                    <span className="roadmap-pill ok">Read-only · lead kept</span>
                  </div>
                  <p className="quiet">{op.question}{op.recommendation ? ` | Rec: ${op.recommendation}` : ""}</p>
                </li>
              ))}
            </ul>
          )}
        </article>

        {/* QA-to-Builder Direct Follow-Up (Proposal 30) */}
        <article className="roadmap-card pilot-stack">
          <div className="roadmap-row-top">
            <h4>QA-to-Builder Direct Follow-Up</h4>
            <button
              type="button"
              className="ghost small"
              disabled={busy}
              onClick={() => void run(async () => {
                await pilotApi("/api/kerr/pilot/delegation", {
                  action: "set-connection",
                  workerId: qaRecipient,
                  connected: builderDisconnected,
                });
                toast(`${qaRecipient} marked ${builderDisconnected ? "online" : "disconnected"}.`);
              })}
            >
              {qaRecipient}: {builderDisconnected ? "Disconnected (reconnect)" : "Online (simulate drop)"}
            </button>
          </div>
          <form
            className="roadmap-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!qaQuestion.trim()) return;
              void run(async () => {
                const res = await pilotApi<{ deduplicated?: boolean; timedOutToLead?: boolean }>("/api/kerr/pilot/delegation", {
                  action: "ask-worker",
                  jobId: advJob,
                  leadId: advLead,
                  senderId: qaSender,
                  recipientId: qaRecipient,
                  question: qaQuestion,
                });
                setQaQuestion("");
                if (res.timedOutToLead) toast("Recipient disconnected; escalated cleanly to lead.");
                else if (res.deduplicated) toast("Deduplicated retry (no duplicate worker turn).");
                else toast("Sent single narrow follow-up.");
              });
            }}
          >
            <div className="roadmap-grid-2">
              <label>Sender <input value={qaSender} onChange={(e) => setQaSender(e.target.value)} /></label>
              <label>Recipient <input value={qaRecipient} onChange={(e) => setQaRecipient(e.target.value)} /></label>
            </div>
            <label>Narrow follow-up question <input value={qaQuestion} onChange={(e) => setQaQuestion(e.target.value)} placeholder="Which branch holds the migration seed?" /></label>
            <div className="founder-actions">
              <button type="submit" className="primary small" disabled={busy}>Send single follow-up</button>
            </div>
          </form>
          {state.directQuestions.length > 0 && (
            <ul className="pilot-list">
              {state.directQuestions.slice(-4).reverse().map((q) => (
                <li key={q.id} className="pilot-subcard">
                  <div className="roadmap-row-top">
                    <strong>{q.senderId} -&gt; {q.recipientId}</strong>
                    <span className={`roadmap-pill ${q.status === "answered" ? "ok" : q.status === "timed-out-to-lead" ? "warn" : "muted"}`}>
                      {q.status}
                    </span>
                  </div>
                  <p className="quiet">{q.question}</p>
                  {q.response ? (
                    <p>Answer: {q.response}</p>
                  ) : (
                    <div className="founder-actions">
                      <input
                        className="pilot-flex-input"
                        value={qaAnswer[q.id] ?? ""}
                        onChange={(e) => setQaAnswer((prev) => ({ ...prev, [q.id]: e.target.value }))}
                        placeholder="Reply (reconnects if timed out)"
                      />
                      <button
                        type="button"
                        className="ghost small"
                        disabled={busy || !(qaAnswer[q.id] ?? "").trim()}
                        onClick={() => void run(async () => {
                          await pilotApi("/api/kerr/pilot/delegation", {
                            action: "answer-worker",
                            questionId: q.id,
                            response: qaAnswer[q.id]!,
                          });
                          setQaAnswer((prev) => ({ ...prev, [q.id]: "" }));
                        })}
                      >
                        Answer
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </article>
      </div>

      <div className="pilot-grid-2">
        {/* Set-Aside Discoveries (Proposal 31) */}
        <article className="roadmap-card pilot-stack">
          <h4>Set-Aside Discoveries</h4>
          <form
            className="roadmap-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!discTitle.trim()) return;
              void run(async () => {
                await pilotApi("/api/kerr/pilot/delegation", {
                  action: "discovery",
                  sourceJobId: advJob,
                  title: discTitle,
                  extraScope: discScope || "Follow-up cleanup outside current task",
                  extraCostEstimate: discCost,
                  disposition: discDisp,
                });
                setDiscTitle("");
                setDiscScope("");
                toast(discDisp === "save-for-later" ? "Saved discovery with 0 work launched." : `Recorded discovery (${discDisp}).`);
              });
            }}
          >
            <label>Discovery title <input value={discTitle} onChange={(e) => setDiscTitle(e.target.value)} placeholder="Legacy retry loop leaks timers" /></label>
            <div className="roadmap-grid-2">
              <label>Extra scope <input value={discScope} onChange={(e) => setDiscScope(e.target.value)} placeholder="1 helper module" /></label>
              <label>Est. cost <input value={discCost} onChange={(e) => setDiscCost(e.target.value)} /></label>
            </div>
            <label>
              Disposition
              <select value={discDisp} onChange={(e) => setDiscDisp(e.target.value as typeof discDisp)}>
                <option value="save-for-later">Save for later (0 work launched)</option>
                <option value="start-separately">Start separately</option>
                <option value="add-to-job">Add to current job</option>
              </select>
            </label>
            <div className="founder-actions">
              <button type="submit" className="primary small" disabled={busy}>Record discovery</button>
            </div>
          </form>
          {state.discoveries.length > 0 && (
            <ul className="pilot-list">
              {state.discoveries.slice(-4).reverse().map((d) => (
                <li key={d.id} className="pilot-subcard">
                  <div className="roadmap-row-top">
                    <strong>{d.title}</strong>
                    <span className={`roadmap-pill ${d.launchedWork ? "warn" : "ok"}`}>
                      {d.disposition} · {d.launchedWork ? "Work launched" : "0 work launched"}
                    </span>
                  </div>
                  <p className="quiet">{d.extraScope} ({d.extraCostEstimate})</p>
                </li>
              ))}
            </ul>
          )}
        </article>

        {/* Reserved Handoff Budget (Proposal 32) */}
        <article className="roadmap-card pilot-stack">
          <h4>Reserved Handoff Turn Budget</h4>
          <form
            className="roadmap-form"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await pilotApi("/api/kerr/pilot/delegation", {
                  action: "handoff-budget",
                  jobId: hbJob,
                  workerId: hbWorker,
                  budgetTurns: Number(hbBudget) || 1,
                  usedTurns: Number(hbUsed) || 0,
                  reserveTurns: 1,
                  completedSteps: ["Implemented fix"],
                  unresolvedFacts: ["Final check pending"],
                  resumptionPoint: hbResume,
                });
                toast("Evaluated reserved handoff budget.");
              });
            }}
          >
            <div className="roadmap-grid-2">
              <label>Job <input value={hbJob} onChange={(e) => setHbJob(e.target.value)} /></label>
              <label>Worker <input value={hbWorker} onChange={(e) => setHbWorker(e.target.value)} /></label>
            </div>
            <div className="roadmap-grid-2">
              <label>Budget turns <input type="number" min={1} value={hbBudget} onChange={(e) => setHbBudget(e.target.value)} /></label>
              <label>Used turns <input type="number" min={0} value={hbUsed} onChange={(e) => setHbUsed(e.target.value)} /></label>
            </div>
            <label>Resumption point <input value={hbResume} onChange={(e) => setHbResume(e.target.value)} /></label>
            <div className="founder-actions">
              <button type="submit" className="primary small" disabled={busy}>Evaluate handoff state</button>
            </div>
          </form>
          {Object.values(state.handoffBudgets).length > 0 && (
            <ul className="pilot-list">
              {Object.values(state.handoffBudgets).map((hb) => (
                <li key={`${hb.jobId}:${hb.workerId}`} className="pilot-subcard">
                  <div className="roadmap-row-top">
                    <strong>{hb.jobId} / {hb.workerId}</strong>
                    <span className={`roadmap-pill ${hb.status === "incomplete" ? "warn" : hb.status === "handoff-reserved" ? "warn" : "ok"}`}>
                      {hb.status} · Budget extended: No
                    </span>
                  </div>
                  <p className="quiet">{hb.usedTurns}/{hb.budgetTurns} turns (reserve {hb.reserveTurns}) · Resume: {hb.resumptionPoint}</p>
                </li>
              ))}
            </ul>
          )}
        </article>
      </div>
    </section>
  );
}

// ============================================================================
// 5. Quiet & Layout Workspace Panel (Proposals 33-39)
// ============================================================================

interface RoutineReceiptView {
  id: string;
  routineId: string;
  unchangedCount: number;
  changedCount: number;
  failedCount: number;
  invokedModel: boolean;
  draftingCalls: number;
  quietReceipt: boolean;
  failedSources: Array<{ sourceId: string; error: string; lastSuccessfulValue?: string; stale: true }>;
}

interface RoutineApprovalView {
  routineId: string;
  schedule: string;
  destination: string;
  requiresApproval: boolean;
}

interface FieldGuideView {
  projectId: string;
  sections: Array<{ id: string; title: string; linkedFiles: string[]; generatedContent: string; ownerNotes: string; ownerEdited: boolean }>;
}

interface RoutinesStoreView {
  receipts: RoutineReceiptView[];
  approvals: Record<string, RoutineApprovalView>;
  fieldGuides: Record<string, FieldGuideView>;
}

interface WorkspacePilotView {
  layouts: Partial<Record<ScreenSizeBucket, WorkspaceLayoutSpec>>;
  focusStack: FocusBookmark[];
  quietMode: boolean;
  parkedSessionIds: string[];
}

interface RehearsalResultView {
  surfaced: string[];
  suppressed: string[];
  repeated: string[];
  missedExceptions: string[];
  realDeliveries: 0;
}

interface ParkDecisionView {
  sessionId: string;
  label: string;
  eligible: boolean;
  excludedReasons: string[];
  savedMemoryMb: number | null;
  reopenMs: number;
}

/** Proposal 37: Applies a validated data-only layout spec to the running workspace root. */
export function applyLayoutToDocument(layout: WorkspaceLayoutSpec): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.kerrLayoutScreen = layout.screenSize;
  root.dataset.kerrLayoutPanes = layout.panes.map((p) => `${p.id}:${p.slot}`).join(",");
  root.dataset.kerrReducedMotion = layout.reducedMotion ? "true" : "false";
}

/** Proposal 38: Captures actual active DOM control, selection range, and scroll offset. */
export function captureDomFocusBookmark(view: string, fallbackControlId = "pilot-quiet-input"): Omit<FocusBookmark, "id" | "savedAt"> {
  if (typeof document === "undefined") {
    return { view, controlId: fallbackControlId, selectionStart: 0, selectionEnd: 0, scrollTop: 0 };
  }
  const active = document.activeElement as HTMLElement | null;
  const target = (active && active !== document.body && (active.id || active.dataset.focusId))
    ? active
    : (document.getElementById(fallbackControlId) as HTMLElement | null);
  const controlId = target?.id || target?.dataset.focusId || fallbackControlId;
  const inputEl = target as HTMLInputElement | HTMLTextAreaElement | null;
  const selectionStart = typeof inputEl?.selectionStart === "number" ? inputEl.selectionStart : 0;
  const selectionEnd = typeof inputEl?.selectionEnd === "number" ? inputEl.selectionEnd : 0;
  const scrollTop = target ? target.scrollTop : (document.documentElement?.scrollTop ?? 0);
  return { view, controlId, selectionStart, selectionEnd, scrollTop };
}

/** Proposal 38: Restores focus, selection range, and scroll to the actual DOM control, or falls back to the nearest safe heading. */
export function restoreDomFocusBookmark(
  bookmark: FocusBookmark,
): { restored: boolean; focusedId: string; fallbackHeading?: string; message: string } {
  if (typeof document === "undefined") {
    return { restored: false, focusedId: "", message: "No DOM available." };
  }
  const byId = bookmark.controlId ? document.getElementById(bookmark.controlId) : null;
  const target = (byId ?? (bookmark.controlId ? document.querySelector(`[data-focus-id="${bookmark.controlId}"]`) : null)) as HTMLElement | null;
  if (target) {
    target.focus();
    const inputEl = target as HTMLInputElement | HTMLTextAreaElement;
    if (typeof inputEl.setSelectionRange === "function") {
      try {
        const len = inputEl.value?.length ?? 0;
        inputEl.setSelectionRange(Math.min(bookmark.selectionStart, len), Math.min(bookmark.selectionEnd, len));
      } catch { /* non-selectable input type */ }
    }
    target.scrollTop = bookmark.scrollTop;
    return {
      restored: true,
      focusedId: bookmark.controlId,
      message: `Restored focus to ${bookmark.view} (#${bookmark.controlId}).`,
    };
  }
  const heading = document.querySelector("h1, h2, h3, [role='heading']") as HTMLElement | null;
  if (heading) {
    if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
    heading.focus();
    const label = heading.textContent?.trim() || "Section heading";
    return {
      restored: false,
      focusedId: heading.id || label,
      fallbackHeading: label,
      message: `Control #${bookmark.controlId} is no longer mounted; focused nearest heading "${label}".`,
    };
  }
  return {
    restored: false,
    focusedId: "",
    message: `Control #${bookmark.controlId} is no longer mounted and no safe heading was found.`,
  };
}

export function QuietWorkspacePanel() {
  const [routines, setRoutines] = useState<RoutinesStoreView>({ receipts: [], approvals: {}, fieldGuides: {} });
  const [workspace, setWorkspace] = useState<WorkspacePilotView>({ layouts: {}, focusStack: [], quietMode: false, parkedSessionIds: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [routineId, setRoutineId] = useState("morning-digest");
  const [sourceId, setSourceId] = useState("github-prs");
  const [sourceVal, setSourceVal] = useState("3 open PRs");
  const [simulateFail, setSimulateFail] = useState(false);
  const [schedText, setSchedText] = useState("0 8 * * 1-5");
  const [destText, setDestText] = useState("Briefing inbox");

  const [guideSection, setGuideSection] = useState("architecture");
  const [guideFileContent, setGuideFileContent] = useState("v1 server routes");
  const [ownerNotes, setOwnerNotes] = useState("Do not overwrite my custom deployment notes.");
  const [guideSummary, setGuideSummary] = useState<string | null>(null);

  const [oldTags, setOldTags] = useState("alert, deploy");
  const [newTags, setNewTags] = useState("alert");
  const [rehearsal, setRehearsal] = useState<RehearsalResultView | null>(null);

  const [layoutText, setLayoutText] = useState("show the draft beside its sources, brain hidden");
  const [screenSize, setScreenSize] = useState<ScreenSizeBucket>("standard");
  const [layoutPreview, setLayoutPreview] = useState<WorkspaceLayoutSpec | null>(null);
  const [parkDecisions, setParkDecisions] = useState<ParkDecisionView[]>([]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [r, w] = await Promise.all([
        pilotApi<RoutinesStoreView>("/api/kerr/pilot/routines"),
        pilotApi<WorkspacePilotView>("/api/kerr/pilot/workspace"),
      ]);
      setRoutines(r);
      setWorkspace(w);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="roadmap-panel" aria-label="Quiet Routines and Layout">
      <header className="roadmap-panel-head">
        <div>
          <h3>Quiet Routines &amp; Workspace Layout</h3>
          <p className="quiet">Read-only change checks, partial coverage alerts, protected field guides, past-event rehearsal, data-only layouts, and opt-in session parking.</p>
        </div>
        <button type="button" className="ghost small" disabled={busy} onClick={() => void load()}>Refresh</button>
      </header>
      {error && <p className="roadmap-alert" role="alert">{error}</p>}

      <div className="pilot-grid-2">
        {/* Quiet Routines & Partial Coverage (33-34) */}
        <article className="roadmap-card pilot-stack">
          <h4>Quiet Change Checks &amp; Schedule Approval</h4>
          <div className="roadmap-form">
            <div className="roadmap-grid-2">
              <label>Routine ID <input value={routineId} onChange={(e) => setRoutineId(e.target.value)} /></label>
              <label>Source ID <input value={sourceId} onChange={(e) => setSourceId(e.target.value)} /></label>
            </div>
            <label>Observed summary value <input value={sourceVal} onChange={(e) => setSourceVal(e.target.value)} /></label>
            <label className="pilot-inline-check">
              <input type="checkbox" checked={simulateFail} onChange={(e) => setSimulateFail(e.target.checked)} />
              Simulate unavailable source read (partial coverage, stale value, cursor kept)
            </label>
            <div className="founder-actions">
              <button
                type="button"
                className="primary small"
                disabled={busy}
                onClick={() => void run(async () => {
                  await pilotApi("/api/kerr/pilot/routines", {
                    action: "quiet-check",
                    routineId,
                    checks: [
                      simulateFail
                        ? { sourceId, ok: false, error: "Upstream 503 timeout" }
                        : { sourceId, ok: true, position: "pos-1", relevantFields: { summary: sourceVal }, summaryValue: sourceVal },
                    ],
                  });
                })}
              >
                Run read-only check
              </button>
            </div>
            <div className="roadmap-grid-2">
              <label>Schedule <input value={schedText} onChange={(e) => setSchedText(e.target.value)} /></label>
              <label>Destination <input value={destText} onChange={(e) => setDestText(e.target.value)} /></label>
            </div>
            <div className="founder-actions">
              <button
                type="button"
                className="ghost small"
                disabled={busy}
                onClick={() => void run(async () => {
                  await pilotApi("/api/kerr/pilot/routines", { action: "schedule-approval", routineId, schedule: schedText, destination: destText, approved: false });
                  toast("Proposed schedule/destination (waiting for explicit approval).");
                })}
              >
                Propose change
              </button>
              <button
                type="button"
                className="primary small"
                disabled={busy}
                onClick={() => void run(async () => {
                  await pilotApi("/api/kerr/pilot/routines", { action: "schedule-approval", routineId, schedule: schedText, destination: destText, approved: true });
                  toast("Approved schedule and destination.");
                })}
              >
                Approve schedule
              </button>
            </div>
          </div>

          {routines.receipts.length > 0 && (
            <ul className="pilot-list">
              {routines.receipts.slice(-4).reverse().map((rc) => (
                <li key={rc.id} className="pilot-subcard">
                  <div className="roadmap-row-top">
                    <strong>{rc.routineId}</strong>
                    <span className={`roadmap-pill ${rc.failedCount > 0 ? "warn" : rc.quietReceipt ? "ok" : "muted"}`}>
                      {rc.failedCount > 0 ? `Partial coverage (${rc.failedCount} failed)` : rc.quietReceipt ? "Quiet · 0 model calls" : `${rc.changedCount} changed · ${rc.draftingCalls} draft call`}
                    </span>
                  </div>
                  {rc.failedSources.map((fs) => (
                    <p key={fs.sourceId} className="quiet">
                      {fs.sourceId}: {fs.error}{fs.lastSuccessfulValue ? ` (stale last value: ${fs.lastSuccessfulValue})` : ""}
                    </p>
                  ))}
                </li>
              ))}
            </ul>
          )}
        </article>

        {/* Field Guide & Past-Event Rehearsal (35-36) */}
        <article className="roadmap-card pilot-stack">
          <h4>Field Guide &amp; Past-Event Rehearsal</h4>
          <div className="roadmap-form">
            <div className="roadmap-grid-2">
              <label>Section ID <input value={guideSection} onChange={(e) => setGuideSection(e.target.value)} /></label>
              <label>Linked file content <input value={guideFileContent} onChange={(e) => setGuideFileContent(e.target.value)} /></label>
            </div>
            <label>Owner notes (strictly protected on refresh) <input value={ownerNotes} onChange={(e) => setOwnerNotes(e.target.value)} /></label>
            <div className="founder-actions">
              <button
                type="button"
                className="primary small"
                disabled={busy}
                onClick={() => void run(async () => {
                  const res = await pilotApi<{ refreshedSectionIds: string[]; untouchedSectionIds: string[]; protectedOwnerNotes: string[] }>(
                    "/api/kerr/pilot/routines",
                    {
                      action: "sync-field-guide",
                      projectId: "default",
                      sections: [
                        {
                          id: guideSection,
                          title: `Guide: ${guideSection}`,
                          linkedFiles: ["README.md"],
                          fileContents: { "README.md": guideFileContent },
                          generatedContent: `Auto summary for ${guideFileContent}`,
                          ownerNotes,
                        },
                      ],
                    },
                  );
                  setGuideSummary(`Refreshed: ${res.refreshedSectionIds.join(", ") || "none"} | Untouched: ${res.untouchedSectionIds.join(", ") || "none"} | Protected owner notes: ${res.protectedOwnerNotes.join(", ") || "none"}`);
                })}
              >
                Sync field guide
              </button>
            </div>
            {guideSummary && <div className="roadmap-callout">{guideSummary}</div>}

            <hr className="pilot-divider" />
            <div className="roadmap-grid-2">
              <label>Old include tags <input value={oldTags} onChange={(e) => setOldTags(e.target.value)} /></label>
              <label>New include tags <input value={newTags} onChange={(e) => setNewTags(e.target.value)} /></label>
            </div>
            <div className="founder-actions">
              <button
                type="button"
                className="ghost small"
                disabled={busy}
                onClick={() => void run(async () => {
                  const res = await pilotApi<RehearsalResultView>("/api/kerr/pilot/routines", {
                    action: "preview-past-events",
                    oldRule: { includeTags: splitCsv(oldTags), dedupeByFingerprint: true },
                    newRule: { includeTags: splitCsv(newTags), dedupeByFingerprint: true },
                    events: [
                      { id: "ev-1", summary: "API 500 spike", severity: "exception", tags: ["alert"], fingerprint: "fp-1" },
                      { id: "ev-2", summary: "API 500 spike dup", severity: "normal", tags: ["alert"], fingerprint: "fp-1" },
                      { id: "ev-3", summary: "Nightly deploy failed", severity: "exception", tags: ["deploy"], fingerprint: "fp-2" },
                    ],
                  });
                  setRehearsal(res);
                })}
              >
                Rehearse on past events (0 deliveries)
              </button>
            </div>
            {rehearsal && (
              <div className={`roadmap-callout ${rehearsal.missedExceptions.length ? "warn" : ""}`}>
                <div>Surfaced: {rehearsal.surfaced.join(", ") || "none"} · Suppressed: {rehearsal.suppressed.join(", ") || "none"}</div>
                <div>Missed exceptions: {rehearsal.missedExceptions.join(", ") || "none"} · Real deliveries: {rehearsal.realDeliveries}</div>
              </div>
            )}
          </div>
        </article>
      </div>

      {/* Plain-Language Layout, Focus Bookmarks & Session Parking (37-39) */}
      <div className="pilot-grid-2">
        <article className="roadmap-card pilot-stack">
          <div className="roadmap-row-top">
            <h4>Plain-Language Workspace Layout</h4>
            <span className="roadmap-pill ok">Data-only · zero code</span>
          </div>
          <div className="roadmap-form">
            <label>
              Describe layout
              <input value={layoutText} onChange={(e) => setLayoutText(e.target.value)} />
            </label>
            <label>
              Screen size bucket
              <select value={screenSize} onChange={(e) => setScreenSize(e.target.value as ScreenSizeBucket)}>
                <option value="narrow">Narrow</option>
                <option value="standard">Standard</option>
                <option value="wide">Wide</option>
                <option value="phone">Phone</option>
              </select>
            </label>
            <div className="founder-actions">
              <button
                type="button"
                className="ghost small"
                disabled={busy}
                onClick={() => void run(async () => {
                  const res = await pilotApi<{ layout: WorkspaceLayoutSpec }>("/api/kerr/pilot/workspace", {
                    action: "preview-layout",
                    description: layoutText,
                    screenSize,
                  });
                  setLayoutPreview(res.layout);
                })}
              >
                Preview layout
              </button>
              <button
                type="button"
                className="primary small"
                disabled={busy || !layoutPreview}
                onClick={() => void run(async () => {
                  if (!layoutPreview) return;
                  const saved = await pilotApi<{ layout: WorkspaceLayoutSpec }>("/api/kerr/pilot/workspace", { action: "save-layout", layout: layoutPreview });
                  applyLayoutToDocument(saved.layout ?? layoutPreview);
                  toast(`Applied data-only layout for ${screenSize}.`);
                })}
              >
                Apply layout
              </button>
              <button
                type="button"
                className="ghost small"
                disabled={busy}
                onClick={() => void run(async () => {
                  const res = await pilotApi<{ layout: WorkspaceLayoutSpec }>("/api/kerr/pilot/workspace", {
                    action: "reset-layout",
                    screenSize,
                  });
                  setLayoutPreview(res.layout);
                  applyLayoutToDocument(res.layout);
                  toast(`Reset ${screenSize} layout to default.`);
                })}
              >
                Reset
              </button>
            </div>
          </div>
          {(layoutPreview || workspace.layouts[screenSize]) && (
            <div className="pilot-subcard">
              <strong>{layoutPreview ? "Preview" : `Saved (${screenSize})`}</strong>
              <div className="pilot-chip-row">
                {(layoutPreview ?? workspace.layouts[screenSize]!).panes.map((p) => (
                  <span key={`${p.id}-${p.slot}`} className="roadmap-pill muted">
                    {p.id}: {p.slot}{p.widthPercent ? ` (${p.widthPercent}%)` : ""}
                  </span>
                ))}
              </div>
            </div>
          )}
        </article>

        <article className="roadmap-card pilot-stack">
          <h4>Focus Restore &amp; Opt-In Session Parking</h4>
          <div className="founder-actions">
            <button
              type="button"
              className="ghost small"
              disabled={busy}
              onClick={() => void run(async () => {
                const captured = captureDomFocusBookmark("work-hub", "pilot-quiet-input");
                await pilotApi("/api/kerr/pilot/workspace", {
                  action: "push-focus",
                  ...captured,
                });
                toast(`Saved focus bookmark (#${captured.controlId}).`);
              })}
            >
              Save focus bookmark ({workspace.focusStack.length})
            </button>
            <button
              type="button"
              className="ghost small"
              disabled={busy || workspace.focusStack.length === 0}
              onClick={() => void run(async () => {
                const res = await pilotApi<{ bookmark: FocusBookmark | null }>("/api/kerr/pilot/workspace", { action: "pop-focus" });
                if (!res.bookmark) {
                  toast("No bookmarks.");
                  return;
                }
                const restored = restoreDomFocusBookmark(res.bookmark);
                toast(restored.message);
              })}
            >
              Restore last focus
            </button>
          </div>

          <hr className="pilot-divider" />
          <p className="quiet">
            Only real idle/completed, hidden, resumable host sessions can park. Active builds, live previews, and pending questions are strictly excluded.
          </p>
          <div className="founder-actions">
            <button
              type="button"
              className="primary small"
              disabled={busy}
              onClick={() => void run(async () => {
                const res = await pilotApi<{ decisions: ParkDecisionView[]; parkedIds: string[]; totalSavedMemoryMb: number | null }>("/api/kerr/pilot/workspace", {
                  action: "park-eligible",
                });
                setParkDecisions(res.decisions);
                const savedText = res.totalSavedMemoryMb === null ? "unknown" : `${res.totalSavedMemoryMb} MB`;
                toast(`Parked ${res.parkedIds.length} host session(s) (saved ${savedText}).`);
              })}
            >
              Evaluate &amp; park eligible sessions
            </button>
            <span className="roadmap-pill muted">Parked: {workspace.parkedSessionIds.length}</span>
          </div>
          {parkDecisions.length > 0 && (
            <ul className="pilot-list">
              {parkDecisions.map((d) => (
                <li key={d.sessionId} className="pilot-subcard">
                  <div className="roadmap-row-top">
                    <strong>{d.label}</strong>
                    <span className={`roadmap-pill ${d.eligible ? "ok" : "warn"}`}>
                      {d.eligible ? `Eligible (${d.savedMemoryMb === null ? "memory unknown" : `-${d.savedMemoryMb} MB`})` : "Excluded"}
                    </span>
                  </div>
                  {d.excludedReasons.length > 0 && <p className="quiet">{d.excludedReasons.join(" · ")}</p>}
                </li>
              ))}
            </ul>
          )}
        </article>
      </div>
    </section>
  );
}
