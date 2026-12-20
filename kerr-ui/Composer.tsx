import { useEffect, useMemo, useRef, useState } from "react";
import { Select } from "@/components/Select";
import { clearPendingDraft, EDIT_DRAFT_EVENT, loadSavedDraft, peekPendingDraft, saveSavedDraft } from "./drafts";
import { ErrorWithFix } from "./UxPanels";
import { CHOOSE_PROJECT_EVENT, NON_GIT_MESSAGE } from "./changes-copy";
import { createGitCheckpoint, listGitCheckpoints, loadProjectConfig, loadProjects, restoreGitCheckpoint, type GitCheckpoint, type KerrProjectScript } from "./org-client";
import { addLocalNote, loadLocalNotes, loadStash, popStash, pushStash, removeLocalNote, removeStash, type LocalThreadNote, type StashedPrompt } from "./prompt-stash";
import { isModelPinned, loadPinnedModels, pinnedModelAtSlot, togglePinModel, type PinnedModel } from "./pinned-models";
import { expandCommand } from "./ops";
import { budgetBlock, opsState, takeHandoff, userSent } from "./ops-driver";
import { compact, interrupt, loadModels, projectFiles, reportThreadPresence, rowsOf, runInFolder, send, setSessionApproval, switchModel, type Profile, type Session } from "./client";
import { approvalFor, atToken, fileMatches, INIT_PROMPT, insertFile, MODES, parseBang, parseSlash, PLAN_PREFIX, shellBlock, SLASH, slashMatches, type Mode } from "./composer-logic";
import { supportsApprovalMode } from "../shared/approval-mode";
import { selectTurnTools, TOOL_CATEGORIES, type ToolCategory, type TurnAttachmentEvidence } from "../shared/tool-selection";
import { AttachError, composeMessage, fileAttachmentFromFile, imageAttachmentFromFile, isImageFile, type Attachment } from "@/lib/composer-attachments";
import { saveModelPreset } from "@/lib/model-presets";
import { optimizePrompt } from "./optimizer-client";
import { undoable } from "./Toasts";
import type { CatalogModel } from "./switch-preview";
import { useKerrDictation } from "./dictation";
import * as Icon from "./Icons";
import { prettyModel } from "./AgentsDeck";
import { catalogPayer, PAYER_LABEL } from "./run-estimate";
import { folderName } from "./ux";

/** The mic in a composer's footer (MausBot's dictation): shown only where voice input is set up and free. */
export function MicButton({ draftId, text, onText, onError }: { draftId: string; text: string; onText: (text: string) => void; onError: (message: string) => void }) {
  const dictation = useKerrDictation({ draftId, text, onText });
  const { speechError, dismissSpeechError } = dictation;
  useEffect(() => {
    if (!speechError) return;
    onError(typeof speechError === "string" ? speechError : "Voice input is unavailable right now.");
    dismissSpeechError();
  }, [speechError, dismissSpeechError, onError]);
  if (!dictation.ready) return null;
  return (
    <button type="button" className={`mic-btn${dictation.recording ? " on" : ""}`} aria-pressed={dictation.recording} aria-label={dictation.recording ? "Stop dictation" : "Dictate"} title={dictation.recording ? "Stop dictation" : "Dictate"} onClick={dictation.toggle}>
      <Icon.Mic size={16} aria-hidden />
    </button>
  );
}

type ShellResult = { command: string; code: number | null; output: string; timedOut: boolean };

export type ComposerActions = { openModel: () => void; openReview: () => void; clear: () => void };

const modeKey = (threadId: string) => `kerr.mode.${threadId}`;
const readPlan = (threadId: string): boolean => {
  try { return localStorage.getItem(modeKey(threadId)) === "plan"; } catch { return false; }
};

const TOOL_LABELS: Record<ToolCategory, string> = {
  data: "Data",
  browser: "Browser",
  email: "Mail",
  localComputer: "Desktop",
  apps: "Apps",
};

/** Keeps queued follow-up messages alive across session switches inside the same window. */
const queuedByThread = new Map<string, string[]>();

const SMART_STARTERS: { title: string; subtitle: string; prompt: string; mode?: Mode; needsGit?: true }[] = [
  { needsGit: true, title: "Review uncommitted diff", subtitle: "Inspect changes for bugs & edge cases", prompt: "Review all uncommitted changes in this repo for bugs, security issues, and edge cases." },
  { title: "Run & fix failing tests", subtitle: "Verify build, lint & unit tests", prompt: "Run the test suite and typechecker, diagnose any failures, and propose clean fixes." },
  { title: "Explain architecture", subtitle: "Map key files & data flow", prompt: "Give me a concise map of this project's architecture, main entry points, and data flow." },
  { title: "Plan a new feature", subtitle: "Starts in Plan mode first", prompt: "Let's plan a new feature before writing code. Ask me 2 clarifying questions about what I want to build.", mode: "plan" },
];

/** Claude Code style input: Enter sends (or queues while a turn runs), Shift+Enter is a new line, Esc stops the turn,
 * Shift+Tab focuses the permission selector, "/" opens commands, "@" completes project files. */
export function Composer({ session, profile, actions, costHint, projectBranch, empty = false }: { session: Session; profile?: Profile; actions: ComposerActions; costHint?: string | null; projectBranch?: string; empty?: boolean }) {
  // A starter job leaves its prompt here for the first composer that opens on its session; else restore persisted draft.
  const [draft, setDraft] = useState(() => peekPendingDraft(session.threadId) ?? loadSavedDraft(session.threadId));
  useEffect(() => { clearPendingDraft(session.threadId); }, [session.threadId]);
  // Edit & retry: a message put back into this session's composer from the transcript.
  useEffect(() => {
    const put = (event: Event) => { const d = (event as CustomEvent<{ threadId: string; text: string }>).detail; if (d?.threadId === session.threadId) setDraft(d.text); };
    window.addEventListener(EDIT_DRAFT_EVENT, put);
    return () => window.removeEventListener(EDIT_DRAFT_EVENT, put);
  }, [session.threadId]);
  const [queued, setQueuedState] = useState<string[]>(() => queuedByThread.get(session.threadId) ?? []);
  const setQueued = (updater: string[] | ((prev: string[]) => string[])) => {
    setQueuedState((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      if (next.length) queuedByThread.set(session.threadId, next);
      else queuedByThread.delete(session.threadId);
      return next;
    });
  };
  const [plan, setPlan] = useState(() => readPlan(session.threadId));
  const [git, setGit] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    setGit(null);
    if (session.cwd) loadProjects([session.cwd]).then((p) => { if (live) setGit(p[0]?.git ?? null); }, () => undefined);
    return () => { live = false; };
  }, [session.cwd]);
  const mode = session.approvalMode === "ask" && plan ? "plan" : session.approvalMode ?? "unknown";
  const permissionSelect = useRef<HTMLSelectElement>(null);
  const changingPermission = useRef(false);
  const [pendingPermission, setPendingPermission] = useState(false);
  const [permissionError, setPermissionError] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [optimizer, setOptimizer] = useState<{ original: string; rewrite: string } | null>(null);
  const [optimizing, setOptimizing] = useState(false);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [files, setFiles] = useState<string[]>([]);
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [toolOverrides, setToolOverrides] = useState<Partial<Record<ToolCategory, boolean>>>({});
  const [uploading, setUploading] = useState(0);
  const [shell, setShell] = useState<ShellResult[]>([]);
  const [shellOpen, setShellOpen] = useState<number | null>(null);
  const [shellBusy, setShellBusy] = useState(false);
  const [catalog, setCatalog] = useState<CatalogModel[]>([]);
  const [stash, setStash] = useState<StashedPrompt[]>(() => loadStash(session.threadId));
  const [localNotes, setLocalNotes] = useState<LocalThreadNote[]>(() => loadLocalNotes(session.threadId));
  const [noteOnlyMode, setNoteOnlyMode] = useState(false);
  const [pinnedModels, setPinnedModels] = useState<PinnedModel[]>(() => loadPinnedModels());
  const [projectScripts, setProjectScripts] = useState<KerrProjectScript[]>([]);
  const [checkpoints, setCheckpoints] = useState<GitCheckpoint[]>([]);
  const [checkpointBusy, setCheckpointBusy] = useState(false);
  const running = session.state === "running";

  const prevThreadRef = useRef(session.threadId);
  useEffect(() => {
    if (prevThreadRef.current !== session.threadId) {
      prevThreadRef.current = session.threadId;
      const pendingDraft = peekPendingDraft(session.threadId);
      if (pendingDraft !== null) clearPendingDraft(session.threadId);
      setDraft(pendingDraft ?? loadSavedDraft(session.threadId));
      setQueuedState(queuedByThread.get(session.threadId) ?? []);
    }
    input.current?.focus();
    setNote(null);
    setAttachments([]);
    setToolOverrides({});
    setShell([]);
    setOptimizer(null);
    setOptimizing(false);
    setStash(loadStash(session.threadId));
    setLocalNotes(loadLocalNotes(session.threadId));
    setNoteOnlyMode(false);
    let alive = true;
    fetch(`/api/kerr/tools/overrides?threadId=${encodeURIComponent(session.threadId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { overrides?: Partial<Record<ToolCategory, boolean>> } | null) => {
        if (alive && body?.overrides && typeof body.overrides === "object") setToolOverrides(body.overrides);
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [session.threadId]);

  const toolPlan = useMemo(() => {
    const attEvidence: TurnAttachmentEvidence[] = [];
    for (const att of attachments) {
      if (att.kind === "file") attEvidence.push({ kind: att.kind, name: att.name, path: att.path });
      else if (att.kind === "image") attEvidence.push({ kind: att.kind, name: att.name, path: att.path, mime: att.mime });
    }
    return selectTurnTools({
      text: draft,
      attachments: attEvidence,
      userOverrides: toolOverrides,
    });
  }, [draft, attachments, toolOverrides]);

  const saveToolOverrides = (next: Partial<Record<ToolCategory, boolean>>) => {
    setToolOverrides(next);
    void fetch("/api/kerr/tools/overrides", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ threadId: session.threadId, overrides: next }),
    }).catch(() => undefined);
  };

  const toggleToolCategory = (cat: ToolCategory) => {
    const currentDisp = toolPlan.decisions[cat].disposition;
    const nextEnabled = currentDisp !== "enabled";
    saveToolOverrides({ ...toolOverrides, [cat]: nextEnabled });
  };

  const visibleToolChips = useMemo(() => {
    const hasOverride = Object.keys(toolOverrides).length > 0;
    const active = TOOL_CATEGORIES.filter((cat) => toolPlan.decisions[cat].disposition !== "off" || typeof toolOverrides[cat] === "boolean");
    return active.length > 0 || hasOverride ? active : [];
  }, [toolPlan, toolOverrides]);
  useEffect(() => { saveSavedDraft(session.threadId, draft); }, [session.threadId, draft]);
  useEffect(() => { loadModels().then(setCatalog, () => setCatalog([])); }, []);
  const current = catalog.find((m) => m.instanceId === session.model?.instanceId && m.model === session.model?.model);
  const efforts = current?.effortLevels ?? [];
  const setEffort = async (effort: string) => {
    if (!profile || !session.model) return;
    const { effort: _old, ...base } = session.model;
    try {
      await switchModel(profile.id, session.threadId, effort ? { ...base, effort } : base);
      saveModelPreset(session.model.instanceId, session.model.model, effort ? { effort } : null);
    } catch (e) { setNote(e instanceof Error ? e.message : String(e)); }
  };

  const optimize = async () => {
    if (!profile || optimizing || !draft.trim()) return;
    setOptimizing(true);
    setNote(null);
    try {
      const context = (rowsOf(session.threadId) ?? []).flatMap((row) => row.kind === "user" || row.kind === "agent" ? [row.text] : []).slice(-6);
      const result = await optimizePrompt({ botId: profile.id, threadId: session.threadId, draft, context });
      if (!result.changed) {
        setNote("Prompt is already clear; no changes.");
        setOptimizer(null);
      } else {
        setOptimizer({ original: draft, rewrite: result.optimized });
      }
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setOptimizing(false);
    }
  };

  const applyOptimizer = () => {
    if (!optimizer) return;
    const original = optimizer.original;
    setDraft(optimizer.rewrite);
    setOptimizer(null);
    undoable("Prompt rewritten", { undo: () => setDraft(original) });
  };

  const attach = async (files: File[]) => {
    setNote(null);
    for (const file of files) {
      setUploading((n) => n + 1);
      try {
        const made = isImageFile(file) ? await imageAttachmentFromFile(file) : await fileAttachmentFromFile(file, true);
        if (made) setAttachments((list) => [...list, made]);
      } catch (e) { setNote(e instanceof AttachError ? e.message : `Could not attach ${file.name}: ${e instanceof Error ? e.message : String(e)}`); }
      finally { setUploading((n) => n - 1); }
    }
  };
  useEffect(() => { if (session.cwd) projectFiles(session.cwd).then(setFiles, () => setFiles([])); else setFiles([]); }, [session.cwd]);
  useEffect(() => {
    let alive = true;
    if (!session.cwd) { setProjectScripts([]); setCheckpoints([]); return () => { alive = false; }; }
    loadProjectConfig(session.cwd).then((res) => { if (alive) setProjectScripts(res.found && res.config ? res.config.scripts : []); }, () => { if (alive) setProjectScripts([]); });
    listGitCheckpoints(session.cwd, session.threadId).then((list) => { if (alive) setCheckpoints(list); }, () => { if (alive) setCheckpoints([]); });
    return () => { alive = false; };
  }, [session.cwd, session.threadId]);

  const takeCheckpoint = async () => {
    if (!session.cwd || checkpointBusy) return;
    setCheckpointBusy(true);
    setNote(null);
    try {
      const res = await createGitCheckpoint(session.cwd, session.threadId, `Manual checkpoint (${session.title})`);
      setCheckpoints((prev) => [res.checkpoint, ...prev]);
      setNote(`Checkpoint saved (${res.checkpoint.commit.slice(0, 7)})`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setCheckpointBusy(false);
    }
  };

  const restoreLatestCheckpoint = async () => {
    if (!session.cwd || checkpointBusy || checkpoints.length === 0) return;
    const latest = checkpoints[0]!;
    setCheckpointBusy(true);
    setNote(null);
    try {
      const res = await restoreGitCheckpoint(session.cwd, latest.ref);
      const refreshed = await listGitCheckpoints(session.cwd, session.threadId).catch(() => checkpoints);
      setCheckpoints(refreshed);
      setNote(res.safetyRef ? "Restored checkpoint (pre-restore safety snapshot saved)" : "Restored checkpoint");
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setCheckpointBusy(false);
    }
  };

  const switchToPinnedSlot = async (slot: number) => {
    const target = pinnedModelAtSlot(slot, pinnedModels);
    if (!target || !profile) return;
    try {
      await switchModel(profile.id, session.threadId, {
        instanceId: target.instanceId,
        model: target.model,
        ...(target.effort ? { effort: target.effort } : {}),
      });
      setNote(`Switched to favorite #${slot}: ${target.label}`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  };

  // Attachments and `!command` results go out with the message they are sent with.
  const deliver = async (text: string, extras: { files: Attachment[]; shell: ShellResult[] } = { files: [], shell: [] }) => {
    if (!profile) return;
    // Budget guard: past a cap you set, nothing more is sent.
    const blocked = await budgetBlock(session.threadId);
    if (blocked) throw new Error(`${blocked} Raise the cap in Kerr's Work panel to keep going.`);
    // A handoff from the model this session used before (written when it moved engines) goes ahead of your first message.
    const handoff = takeHandoff(session.threadId);
    const body = [handoff, ...extras.shell.map((r) => shellBlock(r)), text].filter(Boolean).join("\n\n");
    const full = composeMessage(body, extras.files);
    userSent(session.threadId);
    await send(profile.id, session.threadId, mode === "plan" ? PLAN_PREFIX + full : full);
  };
  const deliverRef = useRef(deliver);
  deliverRef.current = deliver;

  // A queued message goes out when the running turn ends, one per turn, like Claude Code.
  useEffect(() => {
    if (running || pendingPermission || queued.length === 0) return;
    const [next, ...rest] = queued;
    setQueued(rest);
    deliverRef.current(next!).catch((e: unknown) => setNote(e instanceof Error ? e.message : String(e)));
  }, [running, queued, pendingPermission]);

  const runSlash = async (text: string): Promise<boolean> => {
    const command = parseSlash(text);
    if (!command || !profile) return false;
    setDraft("");
    switch (command.kind) {
      case "model": actions.openModel(); break;
      case "review": actions.openReview(); break;
      case "clear": actions.clear(); break;
      case "compact": await compact(profile.id, session.threadId); setNote("Compacting the conversation"); break;
      case "init": await deliver(INIT_PROMPT); break;
      case "help": setNote(`Commands: ${SLASH.map((s) => `/${s.name}`).join(" ")} · Shift+Tab mode · Esc stop · @ file · Shift+Enter new line`); break;
      case "unknown": setNote(`No command /${command.name}. Type / to see the list.`); break;
    }
    return true;
  };

  const runBang = async (command: string) => {
    if (!session.cwd) { setNote("! commands run in the session folder, and this session has none."); return; }
    setDraft(""); setShellBusy(true);
    try { const r = await runInFolder(session.cwd, command); setShell((list) => [...list, { command, ...r }]); }
    catch (e) { setDraft(`!${command}`); setNote(e instanceof Error ? e.message : String(e)); }
    finally { setShellBusy(false); }
  };

  const submit = async () => {
    const text = draft.trim();
    if (noteOnlyMode) {
      if (!text) return;
      setLocalNotes(addLocalNote(session.threadId, text));
      setDraft("");
      setNote("Saved local note (0 tokens — not sent to AI)");
      return;
    }
    if ((!text && !attachments.length && !shell.length) || !profile || uploading || changingPermission.current) return;
    setNote(null);
    const bang = parseBang(text);
    if (bang) { await runBang(bang); return; }
    const extras = { files: attachments, shell };
    try {
      // Your own commands (Kerr's Work panel) come before the built-in ones.
      const own = text.startsWith("/") ? expandCommand(text, opsState().commands) : null;
      if (own) { setDraft(""); await deliver(own, extras); setAttachments([]); setShell([]); return; }
      if (text && !extras.files.length && !extras.shell.length && await runSlash(text)) return;
      setDraft(""); setAttachments([]); setShell([]); setShellOpen(null);
      if (running) setQueued((q) => [...q, composeMessage([...extras.shell.map((r) => shellBlock(r)), text].filter(Boolean).join("\n\n"), extras.files)]);
      else await deliver(text, extras);
    } catch (e) {
      setDraft(text); setAttachments(extras.files); setShell(extras.shell);
      setNote(e instanceof Error ? e.message : String(e));
    }
  };

  const changeMode = async (next: Mode) => {
    if (!profile || changingPermission.current || mode === "custom" || mode === "unknown") return false;
    changingPermission.current = true;
    setPendingPermission(true);
    setPermissionError("");
    try {
      if (approvalFor(next) !== session.approvalMode) await setSessionApproval(profile.id, session.threadId, approvalFor(next));
      setPlan(next === "plan");
      try { localStorage.setItem(modeKey(session.threadId), next === "plan" ? "plan" : ""); } catch { /* storage unavailable */ }
      return true;
    } catch (error) {
      setPermissionError(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      changingPermission.current = false;
      setPendingPermission(false);
    }
  };

  const at = atToken(draft, caret);
  const fileHits = at ? fileMatches(files, at.query) : [];
  const slashHits = !at ? slashMatches(draft) : [];
  const menu = fileHits.length ? fileHits.map((f) => ({ key: f, label: f, hint: "" })) : slashHits.map((s) => ({ key: s.name, label: `/${s.name}`, hint: s.hint }));
  const choose = (index: number) => {
    const item = menu[index];
    if (!item) return;
    if (at) {
      const next = insertFile(draft, at.start, caret, item.key);
      setDraft(next.text);
      setCaret(next.caret);
      requestAnimationFrame(() => input.current?.setSelectionRange(next.caret, next.caret));
    } else {
      setDraft(`/${item.key}`);
    }
    setPick(0);
  };
  const otherModes = { auto: "Auto", full: "Full access", custom: "Custom access", unknown: "Checking permission…" };
  const contextPct = session.contextTokens && session.contextWindow ? Math.min(100, Math.round((session.contextTokens / session.contextWindow) * 100)) : null;

  const modelLabel = prettyModel(session.model?.model ?? profile?.model ?? "");
  const activePinned = session.model ? isModelPinned(session.model, pinnedModels) : false;
  return (
    <form className="composer" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <div className="code-scope quiet" aria-label="Session scope">
        <span title={session.cwd ?? undefined}>{session.cwd ? folderName(session.cwd) : "Agent workspace"}{projectBranch ? ` · ${projectBranch}` : ""}</span>
        {session.cwd && projectScripts.length > 0 && (
          <span className="composer-script-chips" aria-label="kerr.json project actions">
            {projectScripts.slice(0, 4).map((sc) => (
              <button
                key={sc.id}
                type="button"
                className="ghost small"
                disabled={shellBusy}
                title={`Run kerr.json action: ${sc.command}`}
                onClick={() => void runBang(sc.command)}
              >
                {sc.name}
              </button>
            ))}
          </span>
        )}
        {session.cwd && git === true && (
          <span className="composer-ckpt-actions">
            <button type="button" className="ghost small" disabled={checkpointBusy} title="Snapshot workspace into a hidden Git ref without modifying HEAD" onClick={() => void takeCheckpoint()}>
              {checkpointBusy ? "Saving…" : "Checkpoint"}
            </button>
            {checkpoints.length > 0 && (
              <button type="button" className="ghost small" disabled={checkpointBusy} title={`Restore latest hidden checkpoint (${checkpoints[0]!.commit.slice(0, 7)})`} onClick={() => void restoreLatestCheckpoint()}>
                Restore ({checkpoints.length})
              </button>
            )}
          </span>
        )}
        <span>{PAYER_LABEL[session.model ? catalogPayer(catalog, session.model) : "unknown"]}</span>
      </div>
      {localNotes.length > 0 && (
        <div className="queued-box" aria-label="Local zero-token notes">
          <div className="queued-head">
            <span>Notes (0 tokens · not sent) · {localNotes.length}</span>
          </div>
          {localNotes.map((item) => (
            <div key={item.id} className="queued-pill">
              <span className="queued-text">{item.text.length > 120 ? `${item.text.slice(0, 120)}…` : item.text}</span>
              <button type="button" className="ghost small queued-edit" onClick={() => { setDraft((d) => (d.trim() ? `${d}\n${item.text}` : item.text)); input.current?.focus(); }}>Insert</button>
              <button type="button" className="queued-del" aria-label="Remove local note" onClick={() => setLocalNotes(removeLocalNote(session.threadId, item.id))}>×</button>
            </div>
          ))}
        </div>
      )}
      {stash.length > 0 && (
        <div className="queued-box" aria-label="Stashed prompt drafts">
          <div className="queued-head">
            <span>Prompt stash · {stash.length}</span>
          </div>
          {stash.map((item) => (
            <div key={item.id} className="queued-pill">
              <span className="queued-text">{item.text.length > 100 ? `${item.text.slice(0, 100)}…` : item.text}</span>
              <button type="button" className="ghost small queued-edit" onClick={() => {
                const { popped, remaining } = popStash(session.threadId, item.id);
                setStash(remaining);
                if (popped) { setDraft(popped.text); input.current?.focus(); }
              }}>Use</button>
              <button type="button" className="queued-del" aria-label="Remove stashed draft" onClick={() => setStash(removeStash(session.threadId, item.id))}>×</button>
            </div>
          ))}
        </div>
      )}
      {empty && !running && session.cwd && git === false && (
        <div className="no-git-note" role="note">
          <span>{NON_GIT_MESSAGE}</span>
          <button type="button" className="ghost small" onClick={() => window.dispatchEvent(new Event(CHOOSE_PROJECT_EVENT))}>Choose a Git project</button>
        </div>
      )}
      {empty && !draft.trim() && !running && session.cwd && (
        <div className="composer-starters" aria-label="Quick prompt starters">
          {SMART_STARTERS.map((s) => (
            <button
              key={s.title}
              type="button"
              className="composer-starter-card"
              disabled={pendingPermission || Boolean(s.mode && (mode === "custom" || mode === "unknown")) || Boolean(s.needsGit && git === false)}
              title={s.needsGit && git === false ? "Needs a Git project: this folder has no uncommitted diff to review" : undefined}
              onClick={async () => {
                if (s.mode && s.mode !== mode && !await changeMode(s.mode)) return;
                setDraft(s.prompt);
                input.current?.focus();
              }}
            >
              <strong>{s.title}</strong>
              <span>{s.subtitle}</span>
            </button>
          ))}
        </div>
      )}
      {!menuDismissed && menu.length > 0 && (
        <div className="composer-menu-wrap">
          <div className="composer-menu-head">
            <span>{at ? "Project files" : "Slash commands"}</span>
            <span>↑↓ · Tab / ↵</span>
          </div>
          <ul className="composer-menu" role="listbox">
            {menu.map((item, i) => (
              <li key={item.key} role="option" aria-selected={i === pick}>
                <button type="button" className={i === pick ? "on" : ""} onMouseDown={(e) => { e.preventDefault(); choose(i); }}>
                  <span className="mono">{item.label}</span>
                  {item.hint && <small>{item.hint}</small>}
                  {i === pick && <kbd>↵</kbd>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {queued.length > 0 && (
        <div className="queued-box" aria-label="Queued follow-up messages">
          <div className="queued-head">
            <span>Queued for next turn · {queued.length}</span>
            <button type="button" className="link" onClick={() => setQueued([])}>Clear all</button>
          </div>
          {queued.map((q, i) => (
            <div key={i} className="queued-pill">
              <i className="queued-dot" aria-hidden />
              <span className="queued-text">{q.length > 100 ? `${q.slice(0, 100)}…` : q}</span>
              <button
                type="button"
                className="ghost small queued-edit"
                onClick={() => {
                  setDraft(q);
                  setQueued((list) => list.filter((_, idx) => idx !== i));
                  input.current?.focus();
                }}
              >
                Edit
              </button>
              <button
                type="button"
                className="queued-del"
                aria-label="Remove queued message"
                onClick={() => setQueued((list) => list.filter((_, idx) => idx !== i))}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      {(attachments.length > 0 || uploading > 0 || shell.length > 0 || shellBusy) && (
        <div className="composer-chips">
          {attachments.map((a) => (
            <span key={a.id} className="chip attach-chip" title={"name" in a ? a.name : ""}>
              {a.kind === "image" ? <Icon.Image size={12} aria-hidden /> : <Icon.Paperclip size={12} aria-hidden />} {"name" in a ? a.name : "Pasted text"}
              <button type="button" aria-label={`Remove ${"name" in a ? a.name : "attachment"}`} onClick={() => setAttachments((list) => list.filter((x) => x.id !== a.id))}>×</button>
            </span>
          ))}
          {uploading > 0 && <span className="chip quiet">Attaching…</span>}
          {shell.map((r, i) => (
            <span key={i} className={`chip shell-chip${r.code === 0 ? "" : " failed"}`}>
              <button type="button" className="link" onClick={() => setShellOpen(shellOpen === i ? null : i)} title="Show output">! {r.command} · {r.timedOut ? "stopped" : `exit ${r.code}`}</button>
              <button type="button" aria-label={`Remove ${r.command}`} onClick={() => setShell((list) => list.filter((_, j) => j !== i))}>×</button>
            </span>
          ))}
          {shellBusy && <span className="chip quiet">Running…</span>}
          {shell.length > 0 && <span className="quiet small-text">Sent with your next message</span>}
        </div>
      )}
      {shellOpen !== null && shell[shellOpen] && <pre className="shell-output mono">{shell[shellOpen]!.output || "(no output)"}</pre>}
      <input ref={picker} type="file" multiple hidden aria-hidden tabIndex={-1} onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; void attach(files); }} />
      {optimizer && (
        <section className="optimizer-review" aria-label="Prompt rewrite">
          <div className="optimizer-review-head">
            <strong>Review rewrite</strong>
            <span className="quiet small-text">Nothing sent</span>
          </div>
          <div className="optimizer-diff">
            <div>
              <span className="eyebrow">Original</span>
              <pre>{optimizer.original}</pre>
            </div>
            <div>
              <span className="eyebrow">Rewrite</span>
              <pre>{optimizer.rewrite}</pre>
            </div>
          </div>
          <div className="optimizer-actions">
            <button type="button" className="primary small" onClick={applyOptimizer}>Use rewrite</button>
            <button type="button" className="ghost small" onClick={() => setOptimizer(null)}>Discard</button>
            <span className="quiet small-text">One undo step</span>
          </div>
        </section>
      )}
      <div className="composer-box">
      <textarea
        ref={input}
        dir="auto"
        onPaste={(event) => {
          const files = [...event.clipboardData.files];
          if (files.length) { event.preventDefault(); void attach(files); }
        }}
        value={draft}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          setCaret(event.target.selectionStart);
          setPick(0);
          setMenuDismissed(false);
          const trimmed = next.trim();
          if (trimmed && !trimmed.startsWith("/") && !trimmed.startsWith("!")) reportThreadPresence(session.threadId, true);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.altKey && !event.ctrlKey && !event.metaKey && /^[1-5]$/.test(event.key)) {
            const slot = Number(event.key);
            if (pinnedModelAtSlot(slot, pinnedModels)) {
              event.preventDefault();
              void switchToPinnedSlot(slot);
              return;
            }
          }
          const visibleMenu = menuDismissed ? [] : menu;
          if (visibleMenu.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            setPick((p) => (p + (event.key === "ArrowDown" ? 1 : visibleMenu.length - 1)) % visibleMenu.length);
          } else if (visibleMenu.length && (event.key === "Tab" && !event.shiftKey)) {
            event.preventDefault();
            choose(pick);
          } else if (event.key === "Tab" && event.shiftKey) {
            event.preventDefault();
            permissionSelect.current?.focus();
          } else if (event.key === "Escape") {
            if (visibleMenu.length) {
              event.preventDefault();
              setMenuDismissed(true);
            } else if (running && profile) {
              event.preventDefault();
              void interrupt(profile.id, session.threadId).catch((e: unknown) => setNote(e instanceof Error ? e.message : String(e)));
            }
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            if (visibleMenu.length && fileHits.length) choose(pick);
            else if (visibleMenu.length && draft.trim() !== `/${visibleMenu[pick]?.key ?? ""}`) choose(pick);
            else void submit();
          }
        }}
        placeholder={noteOnlyMode ? "Local note (0 tokens · Enter saves locally without calling AI)" : running ? "Working. Type to queue the next message, Esc to stop" : "Ask, @ a file, / for commands, ! to run a command"}
        rows={2}
      />
      <div className="composer-bar">
        <button type="button" className="attach-btn" title="Attach images or files (or paste them)" aria-label="Attach files" onClick={() => picker.current?.click()}>
          <Icon.Plus size={16} aria-hidden />
        </button>
        <button type="button" className="ghost small" disabled={!draft.trim() || optimizing || !profile} onClick={() => void optimize()} title="Rewrite this draft for clarity; nothing is sent">
          {optimizing ? "Optimizing…" : "Optimize"}
        </button>
        <button
          type="button"
          className="ghost small"
          disabled={!draft.trim()}
          title="Stash this draft for later without sending or interrupting a running turn"
          onClick={() => {
            if (!draft.trim()) return;
            setStash(pushStash(session.threadId, draft));
            setDraft("");
            setNote("Draft stashed");
          }}
        >
          Stash
        </button>
        <button
          type="button"
          className={`ghost small${noteOnlyMode ? " on" : ""}`}
          aria-pressed={noteOnlyMode}
          title="Save a zero-token local note in this thread without invoking AI"
          onClick={() => setNoteOnlyMode((v) => !v)}
        >
          {noteOnlyMode ? "Note · 0 tok" : "Note"}
        </button>
        <button type="button" className="composer-model" aria-label={modelLabel ? `Switch model, ${modelLabel}` : "Pick a model"} title="Switch model (/model)" onClick={actions.openModel}>
          {modelLabel || "Pick a model"}
        </button>
        {session.model && (
          <button
            type="button"
            className="ghost small"
            aria-pressed={activePinned}
            title={activePinned ? "Unpin favorite model (Alt+1..5)" : "Pin model to Alt+1..5 favorites"}
            onClick={() => {
              if (!session.model) return;
              const res = togglePinModel({
                instanceId: session.model.instanceId,
                model: session.model.model,
                label: modelLabel || session.model.model,
                ...(session.model.effort ? { effort: session.model.effort } : {}),
              });
              setPinnedModels(res.list);
              setNote(res.pinned ? `Pinned ${modelLabel || session.model.model} (Alt+1..5)` : "Removed from pinned models");
            }}
          >
            {activePinned ? "★" : "☆"}
          </button>
        )}
        {efforts.length > 0 && (
          <Select variant="ghost" className="effort-select" aria-label="Reasoning effort" value={session.model?.effort ?? ""} onChange={(e) => void setEffort(e.target.value)}>
            <option value="">Default effort</option>
            {efforts.map((level) => <option key={level} value={level}>{level[0]!.toUpperCase() + level.slice(1)}</option>)}
          </Select>
        )}
        <Select variant="ghost" ref={permissionSelect} className={`mode-badge ${mode}`} aria-label="Permission for this session"
          disabled={!profile || pendingPermission || mode === "custom" || mode === "unknown"} value={mode}
          onChange={(e) => { const picked = MODES.find(m => m.id === e.target.value); if (picked) void changeMode(picked.id); }}>
          {mode in otherModes && <option value={mode}>{otherModes[mode as keyof typeof otherModes]}</option>}
          {MODES.map(m => {
            const supported = m.id !== "edits" || supportsApprovalMode(current?.driverKind, "edits");
            return <option key={m.id} value={m.id} disabled={!supported} title={m.hint}>{m.label}{!supported && m.id !== mode ? " (unavailable)" : ""}</option>;
          })}
        </Select>
        <MicButton draftId={session.threadId} text={draft} onText={setDraft} onError={setNote} />
        {running
          ? <button type="button" className="ghost danger-inline stop-btn" onClick={() => profile && void interrupt(profile.id, session.threadId)}>Stop <kbd>Esc</kbd></button>
          : null}
        <button className="primary send-btn" aria-label={running ? "Queue" : "Send"} title={running ? "Queue (Enter)" : "Send (Enter)"} disabled={(!draft.trim() && !attachments.length && !shell.length) || uploading > 0 || pendingPermission}>
          <Icon.ArrowUp size={15} strokeWidth={2.25} aria-hidden />
        </button>
      </div>
      </div>
      {pinnedModels.length > 0 && (
        <div className="composer-tools-bar" aria-label="Pinned favorite models">
          <span className="quiet">Favorites:</span>
          {pinnedModels.map((fav, idx) => (
            <button
              key={`${fav.instanceId}:${fav.model}`}
              type="button"
              className={`tool-chip${session.model?.instanceId === fav.instanceId && session.model?.model === fav.model ? " enabled" : ""}`}
              title={`Switch to ${fav.label} (Alt+${idx + 1})`}
              onClick={() => void switchToPinnedSlot(idx + 1)}
            >
              {idx + 1} · {fav.label}
            </button>
          ))}
        </div>
      )}
      {visibleToolChips.length > 0 && (
        <div className="composer-tools-bar" data-testid="composer-tools-bar" aria-label="Inferred tools for this turn">
          <span className="quiet">Tools:</span>
          {visibleToolChips.map((cat) => {
            const dec = toolPlan.decisions[cat];
            const stateLabel = dec.disposition === "enabled" ? "on" : dec.disposition === "suggested" ? "suggested" : "off";
            return (
              <button
                key={cat}
                type="button"
                className={`tool-chip ${dec.disposition}`}
                aria-pressed={dec.disposition === "enabled"}
                title={dec.reasons.join("; ") || "Click to toggle tool for this turn"}
                onClick={() => toggleToolCategory(cat)}
              >
                {TOOL_LABELS[cat]} · {stateLabel}
              </button>
            );
          })}
          {Object.keys(toolOverrides).length > 0 && (
            <button type="button" className="link small" onClick={() => saveToolOverrides({})}>Reset</button>
          )}
        </div>
      )}
      {pendingPermission && <div role="status" className="quiet">Confirming session permission…</div>}
      {permissionError && <div role="alert" className="permission-error">{permissionError}</div>}
      <div className="composer-meta">
        {contextPct !== null && <FuelGauge pct={contextPct} title={`Context used: ${session.contextTokens} of ${session.contextWindow} tokens. The gauge drains as the conversation fills what the model can hold at once.`} />}
        {costHint && <span className="cost-hint" title="This session's average so far, from the usage ledger. Plans you pay monthly show no per-turn cost.">{costHint}</span>}
        {note && <span className="composer-note"><ErrorWithFix message={note} className="note-text" /></span>}
        {draft.trim() && <span className="draft-saved-pill">Draft saved</span>}
        <span className="composer-keys">Enter send · Shift+Tab mode · / commands · @ file</span>
      </div>
    </form>
  );
}

/** Context as a fuel tank: ten cells that drain as the session fills its context, ice to amber to red. When the agent
 * compacts its history and the reading drops sharply, the tank visibly refills. */
function FuelGauge({ pct, title }: { pct: number; title: string }) {
  const before = useRef(pct);
  const [refill, setRefill] = useState(false);
  useEffect(() => {
    const dropped = before.current - pct >= 20;
    before.current = pct;
    if (!dropped) return;
    setRefill(true);
    const t = setTimeout(() => setRefill(false), 1400);
    return () => clearTimeout(t);
  }, [pct]);
  const left = 100 - pct;
  const level = pct > 80 ? "low" : pct > 55 ? "half" : "full";
  return (
    <span className={`context-meter fuel ${level}${refill ? " refill" : ""}`} title={title} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Context used">
      <span className="fuel-cells" aria-hidden>{Array.from({ length: 10 }, (_, i) => <i key={i} className={i < Math.round(left / 10) ? "on" : ""} style={{ animationDelay: `${i * 0.06}s` }} />)}</span>
      {refill ? "Refilled" : `${pct}% context`}
    </span>
  );
}
