import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArtifactFileTooLargeError, fetchArtifacts, fetchArtifactFile } from "./artifacts-client";
import { artifactDismissals, dismissArtifact, visibleArtifacts, type ArtifactItem, type ArtifactKind } from "./artifacts";
import { ARTIFACT_REVIEW_MAX_BYTES, artifactDigest, readArtifactReview, saveArtifactReview } from "./artifact-review";
import { redactSecretsInText } from "../shared/redact";
import { sendWithReceipt, type Profile } from "./client";
import {
  addJobPin, deleteJobPin, formatPinsBatchFeedback, markJobPinsSent, readArtifactPins, resolveOrCreateJob, saveArtifactPins,
  type JobPin,
} from "./jobs-client";
import "./artifact-queue.css";

const TYPES: Array<{ id: ArtifactKind | "all"; label: string }> = [
  { id: "all", label: "All" },
  { id: "image", label: "Images" },
  { id: "file", label: "Files" },
  { id: "link", label: "Links" },
];

const TEXT_PREVIEW_BYTES = 64 * 1024;
const IMAGE_MIME = /^image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$/i;
const QUEUE_RESUME_KEY = "kerr.artifacts.queue.v1";

type Selection = { id: string };
type QueueResume = { id: string; type: ArtifactKind | "all"; query: string; scroll: number };
export type ArtifactContext = { id: string; title: string; detail: string };
type Snapshot = { url: string; digest: string; image: boolean; preview: string | null; truncated: boolean };
type FileState =
  | { selection: Selection; kind: "ready"; snapshot: Snapshot }
  | { selection: Selection; kind: "error"; message: string; tooLarge: boolean };

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const dateLabel = (at: number) => new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function readQueueResume(): QueueResume | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(QUEUE_RESUME_KEY) ?? "null") as QueueResume | null;
    return saved && typeof saved.id === "string" && typeof saved.query === "string"
      && Number.isFinite(saved.scroll) && TYPES.some(type => type.id === saved.type) ? saved : null;
  } catch {
    return null;
  }
}

function stripControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? " " : input[i]!;
  }
  return out;
}

async function artifactContext(item: ArtifactItem): Promise<ArtifactContext> {
  const kind = item.kind === "link" ? "Link" : item.kind === "image" ? "Image" : "File";
  let title = item.title.slice(0, 2000).replace(/(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+/gi, "");
  if (item.path) title = title.replaceAll(item.path, "");
  title = stripControlChars(redactSecretsInText(title)).trim().slice(0, 140);
  return {
    id: await artifactDigest(new Blob([item.id])),
    title: title || kind,
    detail: kind + " shared in a Kerr chat. Includes the output title only.",
  };
}

function downloadFile(blob: Blob, title: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = title || "download";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function ArtifactsPanel({ profiles, onOpen, initialArtifactId, onUseContext, onPinFeedback }: {
  profiles?: readonly Profile[];
  onOpen: (threadId: string, messageId?: string) => void;
  initialArtifactId?: string;
  onUseContext?: (source: ArtifactContext) => void;
  onPinFeedback?: (feedback: string, pins: readonly JobPin[], item: ArtifactItem) => Promise<void> | void;
}) {
  const [resume] = useState(() => initialArtifactId ? null : readQueueResume());
  const queue = useRef<HTMLUListElement>(null);
  const pendingScroll = useRef(resume?.scroll);
  const previousArtifactId = useRef(initialArtifactId);
  const [items, setItems] = useState<ArtifactItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState(resume?.query ?? "");
  const [type, setType] = useState<ArtifactKind | "all">(resume?.type ?? "all");
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => artifactDismissals());
  const [refresh, setRefresh] = useState(0);
  const [selection, setSelection] = useState<Selection | null>(() => {
    const id = initialArtifactId ?? resume?.id;
    return id ? { id } : null;
  });
  const currentSelection = useRef(selection);
  const [file, setFile] = useState<FileState | null>(null);
  const [actionError, setActionError] = useState<{ selection: Selection; message: string } | null>(null);
  const [reviewed, setReviewed] = useState<{ selection: Selection; receipt: ReturnType<typeof saveArtifactReview> } | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [addingContext, setAddingContext] = useState(false);

  useEffect(() => {
    let current = true;
    setError(null);
    fetchArtifacts().then(
      result => { if (current) setItems(result); },
      err => { if (current) setError(messageOf(err)); },
    );
    return () => { current = false; };
  }, [refresh]);

  const shown = useMemo(() => visibleArtifacts(items ?? [], { type, query, dismissed }), [items, type, query, dismissed]);
  const selected = shown.find(item => item.id === selection?.id);
  const state = file?.selection === selection ? file : null;

  useLayoutEffect(() => {
    currentSelection.current = selection;
    return () => { currentSelection.current = null; };
  }, [selection]);

  useLayoutEffect(() => {
    if (previousArtifactId.current === initialArtifactId) return;
    previousArtifactId.current = initialArtifactId;
    if (!initialArtifactId) return;
    pendingScroll.current = undefined;
    setQuery("");
    setType("all");
    setSelection({ id: initialArtifactId });
  }, [initialArtifactId]);

  useLayoutEffect(() => {
    if (!queue.current || pendingScroll.current === undefined) return;
    queue.current.scrollTop = pendingScroll.current;
    pendingScroll.current = undefined;
  }, [shown.length]);

  useEffect(() => {
    if (!selection || !selected?.path) return;
    const controller = new AbortController();
    let objectUrl: string | null = null;
    const read = async () => {
      try {
        const blob = await fetchArtifactFile(selected, { maxBytes: ARTIFACT_REVIEW_MAX_BYTES, signal: controller.signal });
        if (controller.signal.aborted) return;
        const isText = blob.type.startsWith("text/");
        const [digest, preview] = await Promise.all([
          artifactDigest(blob),
          isText ? blob.slice(0, TEXT_PREVIEW_BYTES).text() : Promise.resolve(null),
        ]);
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setFile({ selection, kind: "ready", snapshot: {
          url: objectUrl, digest, preview,
          image: IMAGE_MIME.test(blob.type),
          truncated: isText && blob.size > TEXT_PREVIEW_BYTES,
        } });
      } catch (err) {
        if (!controller.signal.aborted) {
          setFile({ selection, kind: "error", message: messageOf(err), tooLarge: err instanceof ArtifactFileTooLargeError });
        }
      }
    };
    setFile(null);
    void read();
    return () => {
      controller.abort();
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    };
  }, [selected, selection]);

  const nameOf = (botId: string) => profiles?.find(profile => profile.id === botId)?.name ?? botId;
  const receipt = reviewed?.selection === selection ? reviewed?.receipt : selected ? readArtifactReview(selected.id) : null;

  const markReviewed = (item: ArtifactItem, digest: string) => {
    if (!selection) return;
    setActionError(null);
    try {
      setReviewed({ selection, receipt: saveArtifactReview(item.id, digest) });
    } catch (err) {
      setActionError({ selection, message: messageOf(err) });
    }
  };

  const copy = async (item: ArtifactItem) => {
    if (!selection) return;
    setActionError(null);
    try {
      await navigator.clipboard.writeText(item.url ?? item.path ?? item.title);
    } catch {
      setActionError({ selection, message: "Kerr could not copy this output." });
    }
  };

  const downloadCurrent = async (item: ArtifactItem) => {
    if (!selection) return;
    setDownloading(true);
    setActionError(null);
    try {
      downloadFile(await fetchArtifactFile(item), item.title);
    } catch (err) {
      setActionError({ selection, message: messageOf(err) });
    } finally {
      setDownloading(false);
    }
  };

  const openSource = (item: ArtifactItem) => {
    try {
      sessionStorage.setItem(QUEUE_RESUME_KEY, JSON.stringify({ id: item.id, type, query, scroll: queue.current?.scrollTop ?? 0 }));
    } catch { /* Browser storage unavailable. */ }
    onOpen(item.threadId, item.messageId);
  };

  const useContext = async (item: ArtifactItem) => {
    if (!selection || !onUseContext) return;
    setAddingContext(true);
    setActionError(null);
    try {
      const source = await artifactContext(item);
      if (currentSelection.current === selection) onUseContext(source);
    } catch {
      setActionError({ selection, message: "Kerr could not add this output to draft context." });
    } finally {
      setAddingContext(false);
    }
  };

  const emptyMessage = query.trim() ? "No outputs match." : type === "file" ? "No files shared yet."
    : type === "image" ? "No images shared yet." : type === "link" ? "No links shared yet." : "No outputs shared yet.";

  return (
    <div className="artifacts-panel">
      <div className="artifacts-head">
        <input className="artifacts-search" value={query} onChange={event => setQuery(event.target.value)}
          placeholder="Search outputs" aria-label="Search artifacts" />
        <button type="button" className="ghost small" onClick={() => {
          setRefresh(value => value + 1);
          if (selection) setSelection({ id: selection.id });
        }}>Refresh</button>
      </div>
      <div className="artifacts-filters" role="group" aria-label="Artifact type">
        {TYPES.map(entry => (
          <button key={entry.id} type="button" className={type === entry.id ? "on" : ""} aria-pressed={type === entry.id}
            onClick={() => setType(entry.id)}>{entry.label}</button>
        ))}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {!items && !error && <p className="quiet">Reading outputs…</p>}
      {items && shown.length === 0 && <p className="quiet">{emptyMessage}</p>}
      {shown.length > 0 && <div className="artifact-queue-layout">
        <ul ref={queue} className="artifact-queue" aria-label="Output queue">
          {shown.map(item => (
            <li key={item.id}>
              <button type="button" aria-pressed={item.id === selected?.id}
                onClick={() => setSelection({ id: item.id })}>
                <strong title={item.title}>{item.title}</strong>
                <span className="quiet">{item.reference ? "Reference link · " : ""}{nameOf(item.botId)}
                  {item.at > 0 && <> · {dateLabel(item.at)}</>}</span>
              </button>
            </li>
          ))}
        </ul>
        <section className="artifact-reader" aria-label="Output reader">
          {selected ? <>
            <h3>{selected.title}</h3>
            {selected.path && !state && <p className="quiet" role="status">Reading this version…</p>}
            {state?.kind === "ready" && <SnapshotReader
              item={selected}
              snapshot={state.snapshot}
              title={selected.title}
              status={receipt?.digest === state.snapshot.digest ? "Reviewed" : receipt ? "Changed since review" : "Unreviewed"}
              reviewedAt={receipt?.reviewedAt}
              reviewedDigest={receipt?.digest}
              onReview={() => markReviewed(selected, state.snapshot.digest)}
              onPinFeedback={onPinFeedback}
            />}
            {state?.kind === "error" && <>
              <p className="error" role="alert">{state.message}</p>
              <div className="artifact-actions">
                {state.tooLarge ? <button type="button" className="link small" disabled={downloading}
                  onClick={() => void downloadCurrent(selected)}>{downloading ? "Downloading…" : "Download current file"}</button>
                  : <button type="button" className="link small" onClick={() => setSelection({ id: selected.id })}>Try again</button>}
              </div>
            </>}
            {actionError?.selection === selection && actionError && <p className="error" role="alert">{actionError.message}</p>}
            <div className="artifact-actions">
              {selected.url && <a href={selected.url} target="_blank" rel="noopener noreferrer">Open link</a>}
              <button type="button" className="link small" onClick={() => openSource(selected)}>Source chat</button>
              {onUseContext && <button type="button" className="link small" disabled={addingContext} onClick={() => void useContext(selected)}>Use in Brain draft</button>}
              {(selected.url || selected.path) && <button type="button" className="link small"
                onClick={() => void copy(selected)}>{selected.url ? "Copy link" : "Copy path"}</button>}
              <button type="button" className="link small" onClick={() => {
                setDismissed(dismissArtifact(selected.id));
                setSelection(null);
              }}>Dismiss</button>
            </div>
          </> : <p className="quiet">Select an output to review it.</p>}
        </section>
      </div>}
    </div>
  );
}

function splitParagraphs(text: string): string[] {
  return text.split(/\r?\n\s*\r?\n/).map((p) => p.trim()).filter(Boolean);
}

function SnapshotReader({ item, snapshot, title, status, reviewedAt, reviewedDigest, onReview, onPinFeedback }: {
  item: ArtifactItem;
  snapshot: Snapshot;
  title: string;
  status: "Reviewed" | "Changed since review" | "Unreviewed";
  reviewedAt?: number;
  reviewedDigest?: string;
  onReview: () => void;
  onPinFeedback?: (feedback: string, pins: readonly JobPin[], item: ArtifactItem) => Promise<void> | void;
}) {
  const [designMode, setDesignMode] = useState(false);
  const [paragraphMode, setParagraphMode] = useState(false);
  const [widthPreset, setWidthPreset] = useState<"desktop" | "mobile">("desktop");
  const [pins, setPins] = useState<JobPin[]>(() => readArtifactPins(item.id));
  const [pendingPin, setPendingPin] = useState<{ kind: "visual" | "paragraph"; x?: number; y?: number; target: string; excerpt?: string } | null>(null);
  const [pinTarget, setPinTarget] = useState("");
  const [pinNote, setPinNote] = useState("");
  const [sendingPins, setSendingPins] = useState(false);
  const [pinStatus, setPinStatus] = useState<string | null>(null);
  const [pinSyncError, setPinSyncError] = useState<string | null>(null);
  const [selectedPinIds, setSelectedPinIds] = useState<Record<string, boolean>>({});
  const toggleBtnRef = useRef<HTMLButtonElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    setPins(readArtifactPins(item.id));
    setPendingPin(null);
    setPinTarget("");
    setPinNote("");
    setPinStatus(null);
    setPinSyncError(null);
  }, [item.id, snapshot.url]);

  const updatePins = (next: JobPin[]) => {
    setPins(next);
    saveArtifactPins(item.id, next);
  };

  const handleImageClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!designMode) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / Math.max(1, rect.width)) * 100);
    const y = Math.round(((e.clientY - rect.top) / Math.max(1, rect.height)) * 100);
    const target = `Region #${pins.length + 1}`;
    setPendingPin({ kind: "visual", x, y, target });
    setPinTarget(target);
    setPinNote("");
  };

  const handleParagraphPick = (index: number, excerpt: string) => {
    const target = `Paragraph ${index + 1}`;
    setPendingPin({ kind: "paragraph", target, excerpt: excerpt.slice(0, 140) });
    setPinTarget(target);
    setPinNote("");
  };

  const syncPinToServer = (pin: JobPin) => {
    setPinSyncError(null);
    void resolveOrCreateJob({
      title: item.title,
      artifactId: item.id,
      threadId: item.threadId,
      workerId: item.botId,
      contentHash: snapshot.digest,
    }).then((job) => addJobPin(job.id, pin)).catch((err: unknown) => {
      setPinSyncError(`Pin saved locally, but server sync failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  };

  const commitPin = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingPin || !pinNote.trim()) return;
    const width = widthPreset === "mobile" ? 390 : Math.round(imgRef.current?.getBoundingClientRect().width || 1280);
    const height = widthPreset === "mobile" ? 844 : Math.round(imgRef.current?.getBoundingClientRect().height || 800);
    const crop = pendingPin.kind === "visual" && pendingPin.x !== undefined && pendingPin.y !== undefined
      ? {
          x: Math.max(0, Math.round((pendingPin.x / 100) * width) - 48),
          y: Math.max(0, Math.round((pendingPin.y / 100) * height) - 48),
          width: Math.min(96, width),
          height: Math.min(96, height),
        }
      : undefined;
    const nextPin: JobPin = {
      id: `pin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      kind: pendingPin.kind,
      target: pinTarget.trim() || pendingPin.target,
      ...(pendingPin.x !== undefined ? { x: pendingPin.x } : {}),
      ...(pendingPin.y !== undefined ? { y: pendingPin.y } : {}),
      viewport: { width, height, preset: widthPreset },
      ...(crop ? { crop } : {}),
      ...(pendingPin.excerpt ? { excerpt: pendingPin.excerpt } : {}),
      note: pinNote.trim(),
      source: {
        artifactId: item.id,
        threadId: item.threadId,
        messageId: item.messageId,
        ...(item.path ? { path: item.path } : {}),
      },
      revision: snapshot.digest,
      createdAt: Date.now(),
    };
    updatePins([...pins, nextPin]);
    syncPinToServer(nextPin);
    setPendingPin(null);
    setPinTarget("");
    setPinNote("");
    setPinStatus("Saved note. Add more or send selected notes together as one batch.");
    toggleBtnRef.current?.focus();
  };

  const unsentPins = pins.filter((p) => !p.sentAt);
  const selectedUnsentPins = unsentPins.filter((p) => selectedPinIds[p.id] !== false);

  const isTargetMissingOrChanged = (pin: JobPin): boolean => {
    if (pin.revision && pin.revision !== snapshot.digest) return true;
    if (pin.kind === "paragraph" && pin.excerpt && snapshot.preview !== null && !snapshot.preview.includes(pin.excerpt.slice(0, 40))) {
      return true;
    }
    return false;
  };

  const reattachPin = (pinId: string) => {
    const next = pins.map((p) => (p.id === pinId ? { ...p, revision: snapshot.digest } : p));
    updatePins(next);
    const updated = next.find((p) => p.id === pinId);
    if (updated) syncPinToServer(updated);
    setPinStatus("Reattached note to the current revision.");
  };

  const sendAllNotes = async () => {
    const batch = selectedUnsentPins;
    if (!batch.length || sendingPins) return;
    setSendingPins(true);
    setPinStatus(null);
    setPinSyncError(null);
    const batchKey = `pins_${batch.map((p) => p.id).sort().join("_").slice(0, 48)}_${snapshot.digest.slice(0, 8)}`.replace(/[^A-Za-z0-9_-]/g, "_");
    const sendId = batchKey.length >= 16 ? batchKey : `${batchKey}_${Date.now().toString(36)}`.padEnd(16, "0");
    const formatted = formatPinsBatchFeedback(title, batch);
    try {
      let returnedReceiptId: string | null = null;
      if (onPinFeedback) {
        const maybeReceipt = await onPinFeedback(formatted, batch, item) as unknown as { receiptId?: string } | void;
        returnedReceiptId = maybeReceipt && typeof maybeReceipt.receiptId === "string" ? maybeReceipt.receiptId : `cb-${sendId}`;
      } else {
        const receipt = await sendWithReceipt(item.botId, item.threadId, formatted, sendId);
        returnedReceiptId = receipt.receiptId;
      }
      if (!returnedReceiptId) {
        throw new Error("Target turn did not return an acceptance receipt; notes remain unsent.");
      }
      const now = Date.now();
      const sentIds = new Set(batch.map((p) => p.id));
      // Keep source.messageId (originating turn) strictly distinct from returned acceptance sentTurnId!
      const updated = pins.map((p) => (sentIds.has(p.id) ? { ...p, sentAt: now, sentTurnId: returnedReceiptId!, sentBatchId: sendId } : p));
      updatePins(updated);
      try {
        const job = await resolveOrCreateJob({
          title: item.title,
          artifactId: item.id,
          threadId: item.threadId,
          workerId: item.botId,
          contentHash: snapshot.digest,
        });
        await markJobPinsSent(job.id, [...sentIds], returnedReceiptId, sendId);
      } catch (syncErr: unknown) {
        setPinSyncError(`Delivered to turn (${returnedReceiptId}), but failed to persist sent receipt to job store: ${syncErr instanceof Error ? syncErr.message : String(syncErr)}`);
      }
      setPinStatus(`Sent ${batch.length} ${batch.length === 1 ? "note" : "notes"} in one batch (receipt ${returnedReceiptId.slice(0, 14)}).`);
      toggleBtnRef.current?.focus();
    } catch (err) {
      setPinStatus(err instanceof Error ? err.message : "Could not send review notes.");
    } finally {
      setSendingPins(false);
    }
  };

  const removePin = async (pinId: string) => {
    const previous = pins;
    updatePins(pins.filter((p) => p.id !== pinId));
    setPinSyncError(null);
    try {
      const job = await resolveOrCreateJob({
        title: item.title,
        artifactId: item.id,
        threadId: item.threadId,
        workerId: item.botId,
        contentHash: snapshot.digest,
      });
      await deleteJobPin(job.id, pinId);
    } catch (err: unknown) {
      updatePins(previous);
      setPinSyncError(`Could not delete note on server (restored): ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const paragraphs = useMemo(
    () => (paragraphMode && snapshot.preview !== null ? splitParagraphs(snapshot.preview) : []),
    [paragraphMode, snapshot.preview],
  );

  return (
    <>
      <p className="artifact-review-status" role="status">
        <strong>{status}</strong>
        {reviewedAt !== undefined && <span className="quiet"> · {new Date(reviewedAt).toLocaleString()}</span>}
        <span className="quiet mono"> · rev {snapshot.digest.slice(0, 8)}</span>
        {snapshot.image && (
          <>
            <button
              ref={toggleBtnRef}
              type="button"
              className={`tt-revert-btn${designMode ? " ok" : ""}`}
              data-testid="design-mode-toggle"
              style={{ marginLeft: 10 }}
              onClick={() => { setDesignMode((v) => !v); setPendingPin(null); }}
            >
              {designMode ? "Design Mode: ON" : "Design Mode"}
            </button>
            <span className="artifact-width-switch" role="group" aria-label="Review width">
              <button type="button" className={widthPreset === "desktop" ? "on" : ""} aria-pressed={widthPreset === "desktop"} onClick={() => setWidthPreset("desktop")}>Desktop</button>
              <button type="button" className={widthPreset === "mobile" ? "on" : ""} aria-pressed={widthPreset === "mobile"} onClick={() => setWidthPreset("mobile")}>Mobile (390px)</button>
            </span>
          </>
        )}
        {!snapshot.image && snapshot.preview !== null && (
          <button
            ref={toggleBtnRef}
            type="button"
            className={`tt-revert-btn${paragraphMode ? " ok" : ""}`}
            data-testid="paragraph-pin-toggle"
            style={{ marginLeft: 10 }}
            onClick={() => { setParagraphMode((v) => !v); setPendingPin(null); }}
          >
            {paragraphMode ? "Pin paragraph: ON" : "Pin paragraph"}
          </button>
        )}
      </p>
      {status === "Changed since review" && (
        <p className="artifact-stale-banner" role="alert">
          Out of date: files changed after review{reviewedDigest ? ` (reviewed ${reviewedDigest.slice(0, 8)}, now ${snapshot.digest.slice(0, 8)})` : ""}. Review this revision before approving.
        </p>
      )}
      {snapshot.image ? (
        <div className={`design-preview-wrap width-${widthPreset}${designMode ? " active" : ""}`}>
          <img ref={imgRef} className="artifact-reader-image" src={snapshot.url} alt={title} onClick={handleImageClick} />
          {pins.filter((p) => p.kind === "visual").map((p, i) => (
            <span key={p.id} className={`design-pin${p.sentAt ? " sent" : ""}`} style={{ left: `${p.x ?? 50}%`, top: `${p.y ?? 50}%` }} title={`${p.target}: ${p.note}`}>{i + 1}</span>
          ))}
          {pendingPin && pendingPin.kind === "visual" && (
            <span className="design-pin pending" style={{ left: `${pendingPin.x ?? 50}%`, top: `${pendingPin.y ?? 50}%` }}>+</span>
          )}
        </div>
      ) : snapshot.preview !== null ? (
        paragraphMode ? (
          <div className="artifact-paragraphs" role="region" aria-label="Pin a paragraph">
            {paragraphs.map((para, idx) => (
              <button
                key={idx}
                type="button"
                className="artifact-para-btn"
                onClick={() => handleParagraphPick(idx, para)}
              >
                <span className="quiet mono">¶{idx + 1}</span>
                <span>{para}</span>
              </button>
            ))}
          </div>
        ) : <>
          <pre className="artifact-reader-text" tabIndex={0} aria-label="File preview">{snapshot.preview}</pre>
          {snapshot.truncated && <p className="quiet">Preview shortened. Download this version for the whole file.</p>}
        </>
      ) : <p className="quiet">Download this version to inspect it.</p>}
      {pendingPin && (
        <form className="design-pin-form" onSubmit={commitPin}>
          <input
            value={pinTarget}
            onChange={(e) => setPinTarget(e.target.value)}
            placeholder="Element or paragraph label"
            aria-label="Pin target"
          />
          <input
            autoFocus
            value={pinNote}
            onChange={(e) => setPinNote(e.target.value)}
            placeholder={pendingPin.kind === "visual"
              ? `Visual note at (${pendingPin.x}%, ${pendingPin.y}%)…`
              : `Note on ${pendingPin.target}…`}
            aria-label="Review note"
          />
          <button type="submit" className="primary small" disabled={!pinNote.trim()}>Save note</button>
          <button type="button" className="ghost small" onClick={() => { setPendingPin(null); toggleBtnRef.current?.focus(); }}>Cancel</button>
        </form>
      )}
      {pins.length > 0 && (
        <div className="artifact-pins-list" aria-label="Saved review notes">
          <div className="artifact-pins-head">
            <strong>Review notes ({selectedUnsentPins.length} selected / {unsentPins.length} unsent / {pins.length} total)</strong>
            {selectedUnsentPins.length > 0 && (
              <button type="button" className="primary small" disabled={sendingPins} onClick={() => void sendAllNotes()}>
                {sendingPins ? "Sending…" : `Send ${selectedUnsentPins.length} ${selectedUnsentPins.length === 1 ? "note" : "notes"} to turn`}
              </button>
            )}
          </div>
          <ul>
            {pins.map((p, idx) => {
              const drifted = isTargetMissingOrChanged(p);
              return (
                <li key={p.id} className={`${p.sentAt ? "sent" : ""}${drifted ? " drifted" : ""}`}>
                  {!p.sentAt && (
                    <input
                      type="checkbox"
                      aria-label={`Select note ${idx + 1}`}
                      checked={selectedPinIds[p.id] !== false}
                      onChange={(e) => setSelectedPinIds((prev) => ({ ...prev, [p.id]: e.target.checked }))}
                    />
                  )}
                  <span className="mono quiet">#{idx + 1} {p.target}{p.viewport ? ` · ${p.viewport.preset ?? `${p.viewport.width}px`}` : ""} · rev {p.revision.slice(0, 8)}</span>
                  <span>{p.note}</span>
                  {drifted && (
                    <span className="quiet" role="status">
                      Target changed or missing{" "}
                      <button type="button" className="link small" onClick={() => reattachPin(p.id)}>Reattach</button>
                    </span>
                  )}
                  {p.sentAt
                    ? <em className="quiet">Sent ({p.sentTurnId?.slice(0, 10) ?? "ack"})</em>
                    : <button type="button" className="link small" onClick={() => void removePin(p.id)}>Remove</button>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {pinSyncError && <p className="error" role="alert">{pinSyncError}</p>}
      {pinStatus && <p className="quiet" role="status">{pinStatus}</p>}
      <div className="artifact-actions">
        {status !== "Reviewed" && <button type="button" className="primary small" onClick={onReview}>Mark this version reviewed</button>}
        <a href={snapshot.url} download={title || "download"}>Download this version</a>
      </div>
    </>
  );
}
