// Native Electron Windows Share receiver & on-demand single-window capture helpers (Proposals 17 & 18).
// Strictly on-demand: never polls, never runs continuous background screen capture.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const ALLOWED_KINDS = new Set(["file", "link", "image", "selection"]);

export function shareDedupeKey(payload) {
  if (!payload || typeof payload !== "object") return "";
  return [
    payload.kind || "",
    payload.path || "",
    payload.url || "",
    payload.content || "",
    payload.projectId || "default",
    payload.jobId || "default-job",
    payload.questionId || "main",
  ].join("|");
}

/**
 * Proposal 17: Unified persistent + deduplicated pending share queue for cold launch (argv),
 * second-instance, and open-url events until Quick Ask is ready.
 */
export function createPendingShareQueue({ persistPath } = {}) {
  const load = () => {
    if (!persistPath || !existsSync(persistPath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(persistPath, "utf8"));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  let items = load();
  const save = () => {
    if (!persistPath) return;
    try {
      mkdirSync(dirname(persistPath), { recursive: true });
      const tmp = `${persistPath}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(items, null, 2)}\n`);
      renameSync(tmp, persistPath);
    } catch { /* best effort */ }
  };
  const enqueue = (payload) => {
    if (!payload) return false;
    const key = shareDedupeKey(payload);
    if (!key || items.some((existing) => shareDedupeKey(existing) === key)) return false;
    items.push(payload);
    save();
    return true;
  };
  return {
    enqueue,
    enqueueFromArgs(argv) { return enqueue(parseKerrShareArgs(argv)); },
    enqueueFromUrl(url) { return enqueue(parseKerrShareUrl(url)); },
    peek() { return items.map((x) => ({ ...x })); },
    drain() {
      const out = items.splice(0, items.length);
      save();
      return out;
    },
  };
}

/** Parses a `kerr://share?...` or `kerr-share://?...` deep link into a staged Quick Ask share payload. */
export function parseKerrShareUrl(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!/^kerr(?:-share)?:\/\//i.test(trimmed)) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const isShare = /^kerr-share:\/\//i.test(trimmed) || host === "share";
  if (!isShare) return null;

  const q = parsed.searchParams;
  const rawKind = (q.get("kind") || "").trim().toLowerCase();
  const path = (q.get("path") || "").trim();
  const url = (q.get("url") || "").trim();
  const content = (q.get("text") || q.get("content") || "").trim();
  const kind = ALLOWED_KINDS.has(rawKind)
    ? rawKind
    : path
      ? (/\.(?:png|jpe?g|webp|gif|bmp)$/i.test(path) ? "image" : "file")
      : url
        ? "link"
        : "selection";
  const label = (q.get("label") || q.get("title") || path.split(/[\\/]/).pop() || url || "Shared selection").slice(0, 200);
  if (!path && !url && !content) return null;

  return {
    kind,
    via: "windows-share",
    label,
    ...(path ? { path: path.slice(0, 1000) } : {}),
    ...(url ? { url: url.slice(0, 2000) } : {}),
    ...(content ? { content: content.slice(0, 4000) } : {}),
    projectId: (q.get("project") || "default").trim().slice(0, 120) || "default",
    jobId: (q.get("job") || "default-job").trim().slice(0, 120) || "default-job",
    questionId: (q.get("question") || "main").trim().slice(0, 120) || "main",
  };
}

/** Extracts a Windows Share / Explorer Send-To payload from Electron command-line args (`kerr-share://...` or `--kerr-share <path>`). */
export function parseKerrShareArgs(argv) {
  if (!Array.isArray(argv)) return null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] ?? "").trim();
    if (!arg) continue;
    const fromUrl = parseKerrShareUrl(arg);
    if (fromUrl) return fromUrl;
    if (arg === "--kerr-share" && argv[i + 1]) {
      const target = String(argv[i + 1]).trim();
      if (!target) continue;
      const asUrl = parseKerrShareUrl(target);
      if (asUrl) return asUrl;
      const isLink = /^https?:\/\//i.test(target);
      const isImage = /\.(?:png|jpe?g|webp|gif|bmp)$/i.test(target);
      return {
        kind: isLink ? "link" : isImage ? "image" : "file",
        via: "windows-share",
        label: target.split(/[\\/]/).pop() || target.slice(0, 120),
        ...(isLink ? { url: target.slice(0, 2000) } : { path: target.slice(0, 1000) }),
        projectId: "default",
        jobId: "default-job",
        questionId: "main",
      };
    }
    if (arg.startsWith("--kerr-share=")) {
      const target = arg.slice("--kerr-share=".length).trim();
      if (target) return parseKerrShareArgs(["--kerr-share", target]);
    }
  }
  return null;
}

/** Lists currently open desktop windows on demand via Electron desktopCapturer (zero background polling). */
export async function listElectronCaptureWindows(desktopCapturer) {
  if (!desktopCapturer?.getSources) return [];
  const sources = await desktopCapturer.getSources({
    types: ["window"],
    thumbnailSize: { width: 320, height: 180 },
    fetchWindowIcons: false,
  });
  return sources
    .filter((s) => Boolean(s?.name?.trim()))
    .map((s) => ({
      id: s.id,
      title: s.name.trim(),
      thumbnailDataUrl: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : null,
    }));
}

/** Captures a single window thumbnail/snapshot on demand via Electron desktopCapturer (never continuous). */
export async function captureElectronWindowOnce(desktopCapturer, sourceId) {
  if (!desktopCapturer?.getSources || typeof sourceId !== "string" || !sourceId.trim()) return null;
  const sources = await desktopCapturer.getSources({
    types: ["window"],
    thumbnailSize: { width: 1440, height: 900 },
    fetchWindowIcons: false,
  });
  const hit = sources.find((s) => s.id === sourceId.trim());
  if (!hit || !hit.thumbnail || hit.thumbnail.isEmpty()) return null;
  return {
    id: hit.id,
    title: hit.name.trim(),
    dataUrl: hit.thumbnail.toDataURL(),
    continuous: false,
  };
}
