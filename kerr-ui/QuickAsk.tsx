// The quick ask box (Ctrl+Alt+Space from anywhere in Windows): one line, Enter sends it to Kerr, Esc closes.
// Supports Windows Share / paste staging and on-demand single-window capture (Proposals 17 & 18), strictly local until Send.
import { useEffect, useRef, useState } from "react";

interface QuickWindowChoice {
  id: string;
  title: string;
  source: "win32" | "electron";
  meta?: string;
}

interface StagedShareItem {
  id: string;
  kind: string;
  label: string;
  path?: string;
  url?: string;
  content?: string;
}

interface QuickCapturePreview {
  captureId: string | null;
  windowTitle: string;
  imageDataUrl: string;
  accessibilityText: string | null;
  continuous: false;
}

const COMPACT_HEIGHT = 132;
const EXPANDED_HEIGHT = 310;

async function postCapture<T>(payload: Record<string, unknown>): Promise<T | null> {
  try {
    const res = await fetch("/api/kerr/pilot/capture", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export function QuickAsk() {
  const [text, setText] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [projectId, setProjectId] = useState("default");
  const [jobId, setJobId] = useState("quick-ask");
  const [questionId, setQuestionId] = useState("main");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [loadingWindows, setLoadingWindows] = useState(false);
  const [windows, setWindows] = useState<QuickWindowChoice[]>([]);
  const [selectedWindowId, setSelectedWindowId] = useState("");
  const [includeA11y, setIncludeA11y] = useState(false);
  const [capture, setCapture] = useState<QuickCapturePreview | null>(null);
  const [stagedShares, setStagedShares] = useState<StagedShareItem[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);

  const trayOpen = pickerOpen || Boolean(capture) || stagedShares.length > 0;

  useEffect(() => {
    void window.ogb?.kerrQuick?.resize?.(trayOpen ? EXPANDED_HEIGHT : COMPACT_HEIGHT);
  }, [trayOpen]);

  useEffect(() => {
    document.documentElement.classList.add("quick-ask-page");
    const focusInput = () => { input.current?.focus(); input.current?.select(); };
    const onShown = () => { setNote(null); focusInput(); };
    onShown();
    const offShown = window.ogb?.kerrQuick?.onShown(onShown);
    const offShare = window.ogb?.kerrQuick?.onShare?.((payload) => {
      const nextProj = payload.projectId || "default";
      const nextJob = payload.jobId || "quick-ask";
      const nextQ = payload.questionId || "main";
      setProjectId(nextProj);
      setJobId(nextJob);
      setQuestionId(nextQ);
      const staged: StagedShareItem = {
        id: `share-${Date.now().toString(36)}`,
        kind: payload.kind || "selection",
        label: payload.label || "Shared item",
        ...(payload.path ? { path: payload.path } : {}),
        ...(payload.url ? { url: payload.url } : {}),
        ...(payload.content ? { content: payload.content } : {}),
      };
      setStagedShares((prev) => [...prev, staged]);
      setNote(`Staged locally from Windows Share (${nextProj}/${nextJob}/${nextQ}; 0 uploads until Send).`);
      void postCapture({
        action: "stage-share",
        projectId: nextProj,
        jobId: nextJob,
        questionId: nextQ,
        kind: payload.kind || "selection",
        via: payload.via === "paste" ? "paste" : "windows-share",
        label: payload.label || "Shared item",
        ...(payload.path ? { path: payload.path } : {}),
        ...(payload.url ? { url: payload.url } : {}),
        ...(payload.content ? { content: payload.content } : {}),
      });
      focusInput();
    });
    return () => {
      offShown?.();
      offShare?.();
    };
  }, []);

  const openWindowPicker = async () => {
    setPickerOpen(true);
    setLoadingWindows(true);
    setNote(null);
    const choices: QuickWindowChoice[] = [];
    const serverList = await postCapture<{ ok?: boolean; windows?: Array<{ hwnd: string; title: string; processName: string; width: number; height: number }> }>({
      action: "list-windows",
    });
    if (serverList?.windows?.length) {
      for (const w of serverList.windows) {
        choices.push({ id: w.hwnd, title: w.title, source: "win32", meta: `${w.processName || "win32"} · ${w.width}x${w.height}` });
      }
    } else if (window.ogb?.kerrQuick?.listWindows) {
      const electronWins = await window.ogb.kerrQuick.listWindows().catch(() => []);
      for (const w of electronWins) {
        choices.push({ id: w.id, title: w.title, source: "electron" });
      }
    }
    setWindows(choices);
    setSelectedWindowId(choices[0]?.id ?? "");
    setLoadingWindows(false);
    if (!choices.length) setNote("No open desktop windows found to capture.");
  };

  const captureOnce = async () => {
    const target = windows.find((w) => w.id === selectedWindowId);
    if (!target) return;
    setLoadingWindows(true);
    setNote(null);
    if (target.source === "win32") {
      const res = await postCapture<{ preview?: { id: string; windowTitle: string; imageDataUrl?: string; accessibilityText: string | null } }>({
        action: "capture-live-window",
        hwnd: target.id,
        projectId,
        jobId,
        questionId,
        includeAccessibilityText: includeA11y,
      });
      if (res?.preview?.imageDataUrl) {
        setCapture({
          captureId: res.preview.id,
          windowTitle: res.preview.windowTitle,
          imageDataUrl: res.preview.imageDataUrl,
          accessibilityText: res.preview.accessibilityText,
          continuous: false,
        });
        setPickerOpen(false);
        setNote("Single-window snapshot staged locally (never continuous).");
      } else {
        setNote("Could not capture the selected window.");
      }
    } else if (window.ogb?.kerrQuick?.captureWindow) {
      const snap = await window.ogb.kerrQuick.captureWindow(target.id).catch(() => null);
      if (snap?.dataUrl) {
        setCapture({
          captureId: null,
          windowTitle: snap.title,
          imageDataUrl: snap.dataUrl,
          accessibilityText: null,
          continuous: false,
        });
        setPickerOpen(false);
        setNote("Single-window snapshot staged locally (never continuous).");
      } else {
        setNote("Could not capture the selected window.");
      }
    }
    setLoadingWindows(false);
  };

  const discardCapture = async () => {
    if (capture?.captureId) {
      await postCapture({ action: "cancel-capture", captureId: capture.captureId });
    }
    setCapture(null);
    setNote("Capture discarded.");
  };

  const send = async () => {
    const baseText = text.trim();
    if (!baseText && !capture && stagedShares.length === 0) return;
    const contextParts: string[] = [];
    if (capture) {
      if (capture.captureId) {
        await postCapture({ action: "commit-capture", captureId: capture.captureId });
      }
      if (includeA11y && capture.accessibilityText) {
        contextParts.push(`[Approved UI text: ${capture.accessibilityText.slice(0, 300)}]`);
      }
    }
    for (const item of stagedShares) {
      const detail = item.url || item.content || "";
      contextParts.push(`[Shared ${item.kind}: ${item.label}${detail ? ` (${detail.slice(0, 240)})` : ""}]`);
    }
    const prompt = [baseText, ...contextParts].filter(Boolean).join("\n");
    const sent = await window.ogb?.kerrQuick?.ask(prompt).catch(() => null) as { ok?: boolean; accepted?: boolean; receiptId?: string; ipcAck?: boolean } | null;
    // Proposal 18: Only clear the draft when an accepted server message receipt is returned;
    // an IPC acknowledgement alone must NEVER clear the draft!
    if (sent?.ok && sent?.accepted === true && sent?.receiptId) {
      setText("");
      setCapture(null);
      setStagedShares([]);
      setPickerOpen(false);
      setNote(null);
    } else if (sent?.ok && sent?.ipcAck) {
      setNote("Handed off to main window; draft preserved until server receipt.");
    } else {
      setNote("Kerr's window isn't open yet. Draft preserved — try again in a moment.");
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    for (const file of files) {
      const kind = file.type.startsWith("image/") ? "image" : "file";
      const label = file.name || `Pasted ${kind}`;
      setStagedShares((prev) => [...prev, { id: `paste-${Date.now().toString(36)}`, kind, label }]);
      void postCapture({
        action: "stage-share",
        projectId: "default",
        jobId: "quick-ask",
        questionId: "main",
        kind,
        via: "paste",
        label,
      });
    }
    setNote(`Staged ${files.length} pasted file(s) locally (0 uploads until Send).`);
  };

  return (
    <div className="quick-ask-shell">
      <div className="quick-ask-rail" aria-hidden />
      <div className="quick-ask">
        <span className="brand-mark" aria-hidden />
        <textarea
          ref={input}
          rows={1}
          value={text}
          placeholder="Ask Kerr anything…"
          aria-label="Ask Kerr"
          onPaste={handlePaste}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              if (capture) void discardCapture();
              else if (pickerOpen) setPickerOpen(false);
              else void window.ogb?.kerrQuick?.close();
            } else if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button
          type="button"
          className="quick-ask-action"
          title="Capture one open window on demand (never continuous)"
          onClick={() => void (pickerOpen ? setPickerOpen(false) : openWindowPicker())}
        >
          {pickerOpen ? "Close" : "Capture"}
        </button>
        <span className="quick-keys"><kbd>↵ Send</kbd><kbd>Esc</kbd></span>
      </div>

      {trayOpen && (
        <div className="quick-ask-tray">
          {pickerOpen && (
            <div className="quick-ask-tray-row">
              <select
                aria-label="Choose open window to capture"
                value={selectedWindowId}
                onChange={(e) => setSelectedWindowId(e.target.value)}
                disabled={loadingWindows}
              >
                <option value="">{loadingWindows ? "Listing windows..." : "Choose a window"}</option>
                {windows.map((w) => (
                  <option key={w.id} value={w.id}>{w.title}{w.meta ? ` (${w.meta})` : ""}</option>
                ))}
              </select>
              <label className="quick-ask-pill">
                <input type="checkbox" checked={includeA11y} onChange={(e) => setIncludeA11y(e.target.checked)} />
                UI text
              </label>
              <button type="button" className="quick-ask-action" disabled={loadingWindows || !selectedWindowId} onClick={() => void captureOnce()}>
                Capture once
              </button>
            </div>
          )}

          {capture && (
            <div className="quick-ask-tray-row">
              <img className="quick-ask-thumb" src={capture.imageDataUrl} alt={`Snapshot of ${capture.windowTitle}`} />
              <div>
                <div><strong>{capture.windowTitle}</strong></div>
                <span className="quick-ask-pill">Local draft · single shot · {projectId}/{jobId}/{questionId}</span>
                {includeA11y && capture.accessibilityText && (
                  <pre className="quick-ask-a11y" aria-label="Optional accessibility text preview">{capture.accessibilityText.slice(0, 240)}</pre>
                )}
              </div>
              <button type="button" className="quick-ask-action" onClick={() => void discardCapture()}>
                Discard
              </button>
            </div>
          )}

          {stagedShares.length > 0 && (
            <div className="quick-ask-tray-row">
              {stagedShares.map((item) => (
                <span key={item.id} className="quick-ask-pill">
                  {item.kind}: {item.label}
                  <button
                    type="button"
                    className="quick-ask-action"
                    aria-label={`Remove ${item.label}`}
                    onClick={() => setStagedShares((prev) => prev.filter((s) => s.id !== item.id))}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="quick-ask-foot">
        <span className="quick-ask-tag">Global Quick Ask · {projectId} / {jobId} / {questionId}</span>
        <span>{note ?? "Auto-routes to Code, Chats, or Agents · Local until Send"}</span>
      </div>
    </div>
  );
}
