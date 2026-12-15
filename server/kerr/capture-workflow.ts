// Wave C2 Proposals 17, 18, 19, and 20:
// - 17: Windows Share staging (file, link, image, selection) into Quick Ask with paste fallback, strictly local until Send.
// - 18: On-demand single-window capture with separate title/image/accessibility-text preview, crop & masking, discard on cancel, never continuous.
// - 19: Isolated attachment drafts per (project, question) + focused unknown helper (skipped stays unresolved).
// - 20: Dictation separated from two-way voice session, creating an editable worker instruction with visible mic state.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import { writeFileAtomic } from "../atomic.ts";
import { deleteCaptureFile } from "./windows-native-capture.ts";

export type SharePayloadKind = "file" | "link" | "image" | "selection";

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StagedAttachment {
  id: string;
  kind: SharePayloadKind | "window-capture";
  via: "windows-share" | "paste" | "window-capture";
  label: string;
  content?: string;
  path?: string;
  url?: string;
  windowTitle?: string;
  accessibilityText?: string | null;
  includeAccessibilityText?: boolean;
  crop?: CropRect;
  maskedImageRegions?: CropRect[];
  maskedTextPatterns?: string[];
  stagedLocally: true;
  uploaded: false;
  sent: false;
  at: number;
}

export interface QuestionDraft {
  key: string;
  workspaceId?: string;
  projectId: string;
  jobId: string;
  questionId: string;
  authorId?: string;
  text: string;
  attachments: StagedAttachment[];
  status: "draft" | "sent" | "unresolved";
  lastReceiptId?: string;
  recommendation?: string;
  inspectedContext?: string[];
  updatedAt: number;
}

export interface CapturePreview {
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
  crop?: CropRect;
  maskedImageRegions: CropRect[];
  maskedTextPatterns: string[];
  /** Security invariant: Kerr never runs continuous background screen capture. */
  continuous: false;
  state: "previewing" | "attached" | "discarded";
  at: number;
}

export type MicMode = "idle" | "dictating" | "voice-session" | "muted";

export interface DictationDraft {
  id: string;
  workerId: string;
  transcript: string;
  editableInstruction: string;
  mode: "dictation";
  sent: false;
  at: number;
}

export interface CaptureStoreState {
  drafts: Record<string, QuestionDraft>;
  activeProjectId: string;
  captures: Record<string, CapturePreview>;
  micState: MicMode;
  dictations: DictationDraft[];
  sentLog: Array<{ key: string; projectId: string; questionId: string; text: string; attachmentCount: number; at: number }>;
  uploadCount: number;
}

const storeFile = (dataDir: string) => join(dataDir, "kerr", "pilot", "capture-state.json");

function emptyState(): CaptureStoreState {
  return {
    drafts: {},
    activeProjectId: "default",
    captures: {},
    micState: "idle",
    dictations: [],
    sentLog: [],
    uploadCount: 0,
  };
}

export function readCaptureState(dataDir: string): CaptureStoreState {
  try {
    const parsed = JSON.parse(readFileSync(storeFile(dataDir), "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return emptyState();
    return { ...emptyState(), ...(parsed as Partial<CaptureStoreState>) };
  } catch {
    return emptyState();
  }
}

function saveCaptureState(dataDir: string, state: CaptureStoreState): void {
  const path = storeFile(dataDir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

export interface DraftScopeKeyOptions {
  workspaceId?: string;
  jobId?: string;
  authorId?: string;
}

/**
 * Proposal 19: Isolates question drafts by workspace, project, job, question, and author
 * so identical question IDs in two different jobs never collide.
 */
export function draftKey(
  projectId: string,
  questionId: string,
  options?: DraftScopeKeyOptions,
): string {
  const proj = projectId.trim() || "default";
  const q = questionId.trim() || "main";
  const ws = options?.workspaceId?.trim();
  const job = options?.jobId?.trim();
  const author = options?.authorId?.trim();
  if (!ws && !job && !author) return `${proj}::${q}`;
  return `${ws || "default-ws"}::${proj}::${job || "default-job"}::${q}::${author || "owner"}`;
}

function ensureDraft(
  state: CaptureStoreState,
  projectId: string,
  jobId: string,
  questionId: string,
  now: number,
  extra?: { workspaceId?: string; authorId?: string },
): QuestionDraft {
  const ws = extra?.workspaceId?.trim();
  const author = extra?.authorId?.trim();
  const useScopedKey = Boolean(ws || author || (jobId.trim() && jobId.trim() !== "default-job"));
  const key = useScopedKey
    ? draftKey(projectId, questionId, { workspaceId: ws, jobId, authorId: author })
    : draftKey(projectId, questionId);
  if (!state.drafts[key]) {
    state.drafts[key] = {
      key,
      ...(ws ? { workspaceId: ws } : {}),
      projectId: projectId.trim() || "default",
      jobId: jobId.trim() || "default-job",
      questionId: questionId.trim() || "main",
      ...(author ? { authorId: author } : {}),
      text: "",
      attachments: [],
      status: "draft",
      updatedAt: now,
    };
  }
  return state.drafts[key]!;
}

/** Proposal 19: Migrates a legacy `project::question` draft into a 5-part scoped key ONLY when unambiguous. */
export function migrateLegacyQuestionDraft(
  dataDir: string,
  target: { workspaceId: string; projectId: string; jobId: string; questionId: string; authorId: string },
  now = Date.now(),
): { migrated: boolean; reason?: string; key: string } {
  const state = readCaptureState(dataDir);
  const legacyKey = draftKey(target.projectId, target.questionId);
  const scopedKey = draftKey(target.projectId, target.questionId, target);
  if (state.drafts[scopedKey]) return { migrated: false, reason: "Scoped draft already exists", key: scopedKey };
  const legacy = state.drafts[legacyKey];
  if (!legacy) return { migrated: false, reason: "No legacy draft found", key: scopedKey };
  if (legacy.jobId && legacy.jobId !== "default-job" && legacy.jobId !== target.jobId) {
    return { migrated: false, reason: `Legacy draft belongs to job ${legacy.jobId}, not ${target.jobId}`, key: scopedKey };
  }
  state.drafts[scopedKey] = {
    ...legacy,
    key: scopedKey,
    workspaceId: target.workspaceId,
    jobId: target.jobId,
    authorId: target.authorId,
    updatedAt: now,
  };
  delete state.drafts[legacyKey];
  saveCaptureState(dataDir, state);
  return { migrated: true, key: scopedKey };
}

// ---------- Zero-dependency PNG pixel crop & masking (Proposal 18) ----------

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

export interface DecodedRgbaPng {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** Decodes an 8-bit RGB (type 2) or RGBA (type 6) PNG into raw RGBA pixels. */
export function decodeSimplePng(buf: Buffer): DecodedRgbaPng | null {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatParts: Buffer[] = [];
  let offset = 8;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) return null;
    const data = buf.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
    } else if (type === "IDAT") {
      idatParts.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }
  if (!width || !height || bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) return null;
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idatParts));
  } catch {
    return null;
  }
  if (raw.length < height * (stride + 1)) return null;
  const recon = new Uint8Array(height * stride);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]!;
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const byte = raw[rowIn + x]!;
      const left = x >= bpp ? recon[rowOut + x - bpp]! : 0;
      const up = y > 0 ? recon[rowOut - stride + x]! : 0;
      const upLeft = y > 0 && x >= bpp ? recon[rowOut - stride + x - bpp]! : 0;
      let val = byte;
      if (filter === 1) val = (byte + left) & 0xff;
      else if (filter === 2) val = (byte + up) & 0xff;
      else if (filter === 3) val = (byte + ((left + up) >>> 1)) & 0xff;
      else if (filter === 4) val = (byte + paeth(left, up, upLeft)) & 0xff;
      recon[rowOut + x] = val;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = recon[i * bpp]!;
    rgba[i * 4 + 1] = recon[i * bpp + 1]!;
    rgba[i * 4 + 2] = recon[i * bpp + 2]!;
    rgba[i * 4 + 3] = bpp === 4 ? recon[i * 4 + 3]! : 255;
  }
  return { width, height, rgba };
}

/** Encodes raw RGBA pixels into an 8-bit RGBA PNG Buffer. */
export function encodeSimplePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return Buffer.concat([
    PNG_SIG,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Proposal 18: Applies real pixel masking (opaque black [0,0,0,255]) and pixel cropping
 * to a PNG buffer so only approved cropped & masked bytes ever cross the send boundary.
 */
export function renderApprovedCapturePng(
  pngBuffer: Buffer,
  options: { crop?: CropRect; maskedImageRegions?: readonly CropRect[] },
): { ok: true; buffer: Buffer; width: number; height: number; sha256: string } | { ok: false; error: string } {
  const decoded = decodeSimplePng(pngBuffer);
  if (!decoded) return { ok: false, error: "Could not decode PNG for cropping/masking." };
  const { width, height, rgba } = decoded;
  // 1. Apply pixel masks in original image coordinates first.
  for (const mask of options.maskedImageRegions ?? []) {
    const x0 = Math.max(0, Math.min(width, Math.floor(mask.x)));
    const y0 = Math.max(0, Math.min(height, Math.floor(mask.y)));
    const x1 = Math.max(x0, Math.min(width, Math.floor(mask.x + mask.width)));
    const y1 = Math.max(y0, Math.min(height, Math.floor(mask.y + mask.height)));
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const p = (y * width + x) * 4;
        rgba[p] = 0;
        rgba[p + 1] = 0;
        rgba[p + 2] = 0;
        rgba[p + 3] = 255;
      }
    }
  }
  // 2. Apply crop rectangle if provided.
  const crop = options.crop;
  const cx = crop ? Math.max(0, Math.min(width - 1, Math.floor(crop.x))) : 0;
  const cy = crop ? Math.max(0, Math.min(height - 1, Math.floor(crop.y))) : 0;
  const cw = crop ? Math.max(1, Math.min(width - cx, Math.floor(crop.width))) : width;
  const ch = crop ? Math.max(1, Math.min(height - cy, Math.floor(crop.height))) : height;
  const outRgba = new Uint8Array(cw * ch * 4);
  for (let y = 0; y < ch; y += 1) {
    const srcStart = ((cy + y) * width + cx) * 4;
    outRgba.set(rgba.subarray(srcStart, srcStart + cw * 4), y * cw * 4);
  }
  const buffer = encodeSimplePng(cw, ch, outRgba);
  return {
    ok: true,
    buffer,
    width: cw,
    height: ch,
    sha256: createHash("sha256").update(buffer).digest("hex"),
  };
}

/** Proposal 17: Stages a Windows Share (or paste fallback) payload locally into a specific (project, job, question) draft without sending or uploading. */
export function stageWindowsShare(
  dataDir: string,
  input: {
    workspaceId?: string;
    projectId: string;
    jobId: string;
    questionId: string;
    authorId?: string;
    kind: SharePayloadKind;
    via?: "windows-share" | "paste";
    label: string;
    content?: string;
    path?: string;
    url?: string;
  },
  now = Date.now(),
): { draft: QuestionDraft; attachment: StagedAttachment } {
  const state = readCaptureState(dataDir);
  const draft = ensureDraft(state, input.projectId, input.jobId, input.questionId, now, {
    workspaceId: input.workspaceId,
    authorId: input.authorId,
  });
  const attachment: StagedAttachment = {
    id: `share-${now.toString(36)}-${draft.attachments.length + 1}`,
    kind: input.kind,
    via: input.via ?? "windows-share",
    label: input.label.trim().slice(0, 200) || input.kind,
    ...(input.content !== undefined ? { content: input.content.slice(0, 4_000) } : {}),
    ...(input.path ? { path: input.path } : {}),
    ...(input.url ? { url: input.url } : {}),
    stagedLocally: true,
    uploaded: false,
    sent: false,
    at: now,
  };
  draft.attachments.push(attachment);
  draft.updatedAt = now;
  saveCaptureState(dataDir, state);
  return { draft, attachment };
}

/** Proposal 18: Starts an on-demand single-window capture preview (never continuous). */
export function startWindowCapturePreview(
  dataDir: string,
  input: {
    projectId: string;
    jobId: string;
    questionId: string;
    windowTitle: string;
    imageRef: string;
    imageDataUrl?: string;
    rawAccessibilityText?: string;
    includeAccessibilityText?: boolean;
  },
  now = Date.now(),
): CapturePreview {
  const state = readCaptureState(dataDir);
  const id = `cap-${now.toString(36)}-${Object.keys(state.captures).length + 1}`;
  const rawText = (input.rawAccessibilityText ?? "").slice(0, 8_000);
  const includeText = input.includeAccessibilityText === true;
  const preview: CapturePreview = {
    id,
    projectId: input.projectId.trim() || "default",
    jobId: input.jobId.trim() || "default-job",
    questionId: input.questionId.trim() || "main",
    windowTitle: input.windowTitle.trim().slice(0, 200) || "Window",
    imageRef: input.imageRef,
    ...(input.imageDataUrl ? { imageDataUrl: input.imageDataUrl } : {}),
    rawAccessibilityText: rawText,
    accessibilityText: includeText ? rawText : null,
    includeAccessibilityText: includeText,
    maskedImageRegions: [],
    maskedTextPatterns: [],
    continuous: false,
    state: "previewing",
    at: now,
  };
  state.captures[id] = preview;
  saveCaptureState(dataDir, state);
  return preview;
}

/** Proposal 18: Applies crop, image mask regions, and text redaction masks to a window capture preview. */
export function editWindowCapturePreview(
  dataDir: string,
  captureId: string,
  patch: {
    crop?: CropRect;
    maskedImageRegions?: CropRect[];
    maskedTextPatterns?: string[];
    includeAccessibilityText?: boolean;
  },
): CapturePreview | null {
  const state = readCaptureState(dataDir);
  const cap = state.captures[captureId];
  if (!cap || cap.state !== "previewing") return null;
  if (patch.crop) cap.crop = patch.crop;
  if (patch.maskedImageRegions) cap.maskedImageRegions = [...patch.maskedImageRegions];
  if (patch.maskedTextPatterns) cap.maskedTextPatterns = patch.maskedTextPatterns.filter(Boolean);
  if (typeof patch.includeAccessibilityText === "boolean") cap.includeAccessibilityText = patch.includeAccessibilityText;
  if (cap.includeAccessibilityText) {
    let redacted = cap.rawAccessibilityText;
    for (const pattern of cap.maskedTextPatterns) {
      redacted = redacted.split(pattern).join("[REDACTED]");
    }
    cap.accessibilityText = redacted;
  } else {
    cap.accessibilityText = null;
  }
  saveCaptureState(dataDir, state);
  return cap;
}

/** Proposal 18: Cancels a capture preview and discards all original image/text references (and local PNG file) so zero attachments leak. */
export function cancelWindowCapture(dataDir: string, captureId: string): { discarded: boolean; fileDeleted: boolean } {
  const state = readCaptureState(dataDir);
  const cap = state.captures[captureId];
  if (!cap) return { discarded: false, fileDeleted: false };
  const fileDeleted = deleteCaptureFile(dataDir, cap.imageRef);
  delete state.captures[captureId];
  saveCaptureState(dataDir, state);
  return { discarded: true, fileDeleted };
}

/** Proposal 18: Attaches an approved preview into its target question draft (still local, unsent, zero upload). */
export function commitWindowCaptureToDraft(
  dataDir: string,
  captureId: string,
  now = Date.now(),
): { ok: true; draft: QuestionDraft; attachment: StagedAttachment } | { ok: false; error: string } {
  const state = readCaptureState(dataDir);
  const cap = state.captures[captureId];
  if (!cap || cap.state !== "previewing") return { ok: false, error: "Capture preview not found or already closed" };
  const draft = ensureDraft(state, cap.projectId, cap.jobId, cap.questionId, now);
  const attachment: StagedAttachment = {
    id: cap.id,
    kind: "window-capture",
    via: "window-capture",
    label: cap.windowTitle,
    path: cap.imageRef,
    windowTitle: cap.windowTitle,
    accessibilityText: cap.includeAccessibilityText ? cap.accessibilityText : null,
    includeAccessibilityText: cap.includeAccessibilityText,
    ...(cap.crop ? { crop: cap.crop } : {}),
    ...(cap.maskedImageRegions.length ? { maskedImageRegions: cap.maskedImageRegions } : {}),
    ...(cap.maskedTextPatterns.length ? { maskedTextPatterns: cap.maskedTextPatterns } : {}),
    stagedLocally: true,
    uploaded: false,
    sent: false,
    at: now,
  };
  draft.attachments.push(attachment);
  draft.updatedAt = now;
  cap.state = "attached";
  saveCaptureState(dataDir, state);
  return { ok: true, draft, attachment };
}

/** Proposal 19: Updates a question draft's text, recommendation, or skipped/unresolved state without touching other drafts. */
export function upsertQuestionDraft(
  dataDir: string,
  input: {
    workspaceId?: string;
    projectId: string;
    jobId: string;
    questionId: string;
    authorId?: string;
    text?: string;
    skip?: boolean;
    recommendation?: string;
    inspectedContext?: string[];
  },
  now = Date.now(),
): QuestionDraft {
  const state = readCaptureState(dataDir);
  const draft = ensureDraft(state, input.projectId, input.jobId, input.questionId, now, {
    workspaceId: input.workspaceId,
    authorId: input.authorId,
  });
  if (typeof input.text === "string") draft.text = input.text;
  if (input.recommendation !== undefined) draft.recommendation = input.recommendation;
  if (input.inspectedContext !== undefined) draft.inspectedContext = [...input.inspectedContext];
  if (input.skip) draft.status = "unresolved";
  draft.updatedAt = now;
  saveCaptureState(dataDir, state);
  return draft;
}

/** Proposal 19: Switches active project without sending, uploading, or leaking staged drafts/captures. */
export function switchCaptureProject(dataDir: string, nextProjectId: string): CaptureStoreState {
  const state = readCaptureState(dataDir);
  state.activeProjectId = nextProjectId.trim() || "default";
  saveCaptureState(dataDir, state);
  return state;
}

/** Proposal 20: Sets explicit microphone state (dictating vs voice-session vs muted vs idle) and converts dictation to an editable worker instruction. */
export function setMicState(dataDir: string, mode: MicMode): CaptureStoreState {
  const state = readCaptureState(dataDir);
  state.micState = mode;
  saveCaptureState(dataDir, state);
  return state;
}

export interface OutboundApprovedAttachment {
  id: string;
  kind: StagedAttachment["kind"];
  label: string;
  mime?: string;
  /** Cropped & masked PNG bytes (when image capture) — NEVER contains original local path. */
  imageBytes?: Buffer;
  width?: number;
  height?: number;
  sha256?: string;
  /** Included ONLY when explicitly approved (`includeAccessibilityText === true`). */
  accessibilityText?: string;
  url?: string;
  content?: string;
}

/**
 * Proposal 18: Builds outbound attachment bytes for a draft, cropping & masking capture PNG pixels,
 * stripping original file paths, and omitting excluded accessibility text.
 * Keeps the draft intact unless the adapter returns an accepted server message receipt (`accepted: true` + `receiptId`).
 * An IPC acknowledgement (`ipcAck: true` without accepted receiptId) NEVER clears the draft.
 */
export async function deliverQuestionDraft(
  dataDir: string,
  key: string,
  sendAdapter: (payload: {
    key: string;
    projectId: string;
    jobId: string;
    questionId: string;
    text: string;
    attachments: OutboundApprovedAttachment[];
  }) => Promise<{ accepted?: boolean; receiptId?: string; ipcAck?: boolean; error?: string }>,
  now = Date.now(),
): Promise<
  | { ok: true; receiptId: string; draft: QuestionDraft }
  | { ok: false; draftPreserved: true; error: string; draft: QuestionDraft | null }
> {
  const state = readCaptureState(dataDir);
  const draft = state.drafts[key];
  if (!draft) return { ok: false, draftPreserved: true, error: "Draft not found.", draft: null };

  const outboundAttachments: OutboundApprovedAttachment[] = [];
  for (const att of draft.attachments) {
    if (att.kind === "window-capture") {
      let imageBytes: Buffer | undefined;
      let width: number | undefined;
      let height: number | undefined;
      let sha256: string | undefined;
      if (att.path && existsSync(att.path)) {
        const origPng = readFileSync(att.path);
        const rendered = renderApprovedCapturePng(origPng, {
          crop: att.crop,
          maskedImageRegions: att.maskedImageRegions,
        });
        if (!rendered.ok) {
          return { ok: false, draftPreserved: true, error: rendered.error, draft };
        }
        imageBytes = rendered.buffer;
        width = rendered.width;
        height = rendered.height;
        sha256 = rendered.sha256;
      }
      outboundAttachments.push({
        id: att.id,
        kind: att.kind,
        label: att.label,
        mime: "image/png",
        ...(imageBytes ? { imageBytes, width, height, sha256 } : {}),
        ...(att.includeAccessibilityText === true && att.accessibilityText ? { accessibilityText: att.accessibilityText } : {}),
      });
    } else {
      outboundAttachments.push({
        id: att.id,
        kind: att.kind,
        label: att.label,
        ...(att.url ? { url: att.url } : {}),
        ...(att.content ? { content: att.content } : {}),
      });
    }
  }

  let response: { accepted?: boolean; receiptId?: string; ipcAck?: boolean; error?: string };
  try {
    response = await sendAdapter({
      key: draft.key,
      projectId: draft.projectId,
      jobId: draft.jobId,
      questionId: draft.questionId,
      text: draft.text,
      attachments: outboundAttachments,
    });
  } catch (err) {
    return { ok: false, draftPreserved: true, error: err instanceof Error ? err.message : String(err), draft };
  }

  // An IPC acknowledgement without an accepted server message receipt MUST NOT clear the draft!
  if (response?.accepted !== true || !response.receiptId?.trim()) {
    return {
      ok: false,
      draftPreserved: true,
      error: response?.error || (response?.ipcAck ? "IPC acknowledged only; waiting for accepted server receipt." : "Server did not return an accepted message receipt."),
      draft,
    };
  }

  const receiptId = response.receiptId.trim();
  const attachmentCount = draft.attachments.length;
  const sentText = draft.text;
  draft.status = "sent";
  draft.lastReceiptId = receiptId;
  draft.text = "";
  draft.attachments = [];
  draft.updatedAt = now;
  state.sentLog.push({
    key: draft.key,
    projectId: draft.projectId,
    questionId: draft.questionId,
    text: sentText,
    attachmentCount,
    at: now,
  });
  saveCaptureState(dataDir, state);
  return { ok: true, receiptId, draft };
}

/** Proposal 20: Sends an edited dictation instruction explicitly; retains text on rejection and leaves voice session untouched. */
export async function sendDictationInstruction(
  dataDir: string,
  dictationId: string,
  editedInstruction: string,
  sendAdapter: (input: { workerId: string; text: string }) => Promise<{ accepted?: boolean; receiptId?: string; error?: string }>,
): Promise<{ ok: true; receiptId: string } | { ok: false; retainedText: string; error: string }> {
  const state = readCaptureState(dataDir);
  const entry = state.dictations.find((d) => d.id === dictationId);
  if (!entry) return { ok: false, retainedText: editedInstruction, error: "Dictation draft not found." };
  const text = editedInstruction.trim() || entry.editableInstruction;
  entry.editableInstruction = text;
  saveCaptureState(dataDir, state);
  try {
    const res = await sendAdapter({ workerId: entry.workerId, text });
    if (res?.accepted === true && res.receiptId?.trim()) {
      state.dictations = state.dictations.filter((d) => d.id !== dictationId);
      saveCaptureState(dataDir, state);
      return { ok: true, receiptId: res.receiptId.trim() };
    }
    return { ok: false, retainedText: text, error: res?.error || "Send rejected; editable instruction retained." };
  } catch (err) {
    return { ok: false, retainedText: text, error: err instanceof Error ? err.message : String(err) };
  }
}

export function createDictationInstruction(
  dataDir: string,
  input: { workerId: string; transcript: string },
  now = Date.now(),
): { dictation: DictationDraft; micState: MicMode } {
  const state = readCaptureState(dataDir);
  const clean = input.transcript.trim();
  const dictation: DictationDraft = {
    id: `dict-${now.toString(36)}-${state.dictations.length + 1}`,
    workerId: input.workerId.trim() || "lead",
    transcript: clean,
    editableInstruction: clean,
    mode: "dictation",
    sent: false,
    at: now,
  };
  state.dictations.push(dictation);
  state.micState = "idle";
  saveCaptureState(dataDir, state);
  return { dictation, micState: state.micState };
}
