import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  cancelWindowCapture,
  commitWindowCaptureToDraft,
  createDictationInstruction,
  decodeSimplePng,
  deliverQuestionDraft,
  draftKey,
  editWindowCapturePreview,
  encodeSimplePng,
  readCaptureState,
  sendDictationInstruction,
  startWindowCapturePreview,
  upsertQuestionDraft,
} from "./capture-workflow.ts";
import {
  captureLiveWindow,
  deleteCaptureFile,
  getWindowsShareStatus,
  listVisibleWindows,
  registerWindowsShareTarget,
  unregisterWindowsShareTarget,
} from "./windows-native-capture.ts";

const temps: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "kerr-win-cap-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("windows native capture & share hooks", () => {
  it("deletes captured PNG strictly inside <dataDir>/kerr/pilot/captures and blocks path traversal", () => {
    const dataDir = makeTmp();
    const capturesDir = join(dataDir, "kerr", "pilot", "captures");
    mkdirSync(capturesDir, { recursive: true });
    const insideFile = join(capturesDir, "cap-1.png");
    const outsideFile = join(dataDir, "keep-me.png");
    writeFileSync(insideFile, "fake-png");
    writeFileSync(outsideFile, "keep-me");

    // Path outside capturesDir must NEVER be deleted.
    expect(deleteCaptureFile(dataDir, outsideFile)).toBe(false);
    expect(existsSync(outsideFile)).toBe(true);
    expect(deleteCaptureFile(dataDir, join(capturesDir, "..", "..", "..", "keep-me.png"))).toBe(false);
    expect(existsSync(outsideFile)).toBe(true);

    // Canceling a preview tied to a capture file physically deletes that file.
    const preview = startWindowCapturePreview(dataDir, {
      projectId: "p1",
      jobId: "j1",
      questionId: "q1",
      windowTitle: "Editor",
      imageRef: insideFile,
      rawAccessibilityText: "Hello",
      includeAccessibilityText: true,
    });
    const canceled = cancelWindowCapture(dataDir, preview.id);
    expect(canceled).toEqual({ discarded: true, fileDeleted: true });
    expect(existsSync(insideFile)).toBe(false);
  });

  it("registers and cleanly unregisters Explorer Send To shortcut in an isolated temp directory without touching real HKCU", async () => {
    if (process.platform !== "win32") return;
    const dataDir = makeTmp();
    const fakeSendTo = join(dataDir, "SendTo");
    mkdirSync(fakeSendTo, { recursive: true });

    const before = await getWindowsShareStatus(dataDir, { sendToDir: fakeSendTo, skipRegistry: true });
    expect(before.platformSupported).toBe(true);
    expect(before.sendToRegistered).toBe(false);

    const reg = await registerWindowsShareTarget(dataDir, { sendToDir: fakeSendTo, skipRegistry: true });
    expect(reg.ok).toBe(true);
    if (reg.ok) {
      expect(reg.status.sendToRegistered).toBe(true);
      expect(existsSync(reg.status.sendToShortcutPath)).toBe(true);
      expect(existsSync(reg.status.helperScriptPath)).toBe(true);
    }

    const unreg = await unregisterWindowsShareTarget(dataDir, { sendToDir: fakeSendTo, skipRegistry: true });
    expect(unreg.ok).toBe(true);
    expect(unreg.status.sendToRegistered).toBe(false);
    expect(existsSync(unreg.status.sendToShortcutPath)).toBe(false);
    expect(existsSync(unreg.status.helperScriptPath)).toBe(false);
  });

  it("enumerates visible Windows desktop windows and captures one on demand then deletes PNG cleanly", async () => {
    if (process.platform !== "win32") return;
    const dataDir = makeTmp();
    const res = await listVisibleWindows();
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Array.isArray(res.windows)).toBe(true);
    const target = res.windows.find((w) => w.width >= 120 && w.height >= 80) ?? res.windows[0];
    if (!target) return;
    const cap = await captureLiveWindow(dataDir, { hwnd: target.hwnd, includeAccessibilityText: false });
    expect(cap.ok).toBe(true);
    if (!cap.ok) return;
    expect(cap.capture.continuous).toBe(false);
    expect(cap.capture.imageDataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(existsSync(cap.capture.imagePath)).toBe(true);
    expect(deleteCaptureFile(dataDir, cap.capture.imagePath)).toBe(true);
    expect(existsSync(cap.capture.imagePath)).toBe(false);
  });

  it("18–20: crops & pixel-masks PNG bytes, excludes local path & unapproved a11y text, isolates identical questionIds across two jobs, preserves draft on rejection/IPC-ack, and separates editable dictation", async () => {
    const dataDir = makeTmp();
    const capturesDir = join(dataDir, "kerr", "pilot", "captures");
    mkdirSync(capturesDir, { recursive: true });

    // Create a real 12x12 RGBA PNG: red background [200,40,40,255], white sensitive block [255,255,255,255] at (3..5, 3..4)
    const rgba = new Uint8Array(12 * 12 * 4);
    for (let y = 0; y < 12; y += 1) {
      for (let x = 0; x < 12; x += 1) {
        const p = (y * 12 + x) * 4;
        const sensitive = x >= 3 && x < 6 && y >= 3 && y < 5;
        rgba[p] = sensitive ? 255 : 200;
        rgba[p + 1] = sensitive ? 255 : 40;
        rgba[p + 2] = sensitive ? 255 : 40;
        rgba[p + 3] = 255;
      }
    }
    const origPath = join(capturesDir, "friday-window.png");
    writeFileSync(origPath, encodeSimplePng(12, 12, rgba));

    // Identical questionId "q-delivery" in TWO different jobs MUST stay isolated!
    const dJobA = upsertQuestionDraft(dataDir, { workspaceId: "ws1", projectId: "proj1", jobId: "job-A", questionId: "q-delivery", authorId: "owner", text: "Check Friday screenshot" });
    const dJobB = upsertQuestionDraft(dataDir, { workspaceId: "ws1", projectId: "proj1", jobId: "job-B", questionId: "q-delivery", authorId: "owner", text: "Unrelated job B answer" });
    expect(dJobA.key).not.toBe(dJobB.key);
    expect(draftKey("proj1", "q-delivery", { workspaceId: "ws1", jobId: "job-A", authorId: "owner" })).toBe(dJobA.key);

    // Capture preview -> crop to (2,2,8,6) + mask (3,3,3,2) + EXCLUDE accessibility text
    const preview = startWindowCapturePreview(dataDir, {
      projectId: "proj1",
      jobId: "job-A",
      questionId: "q-delivery",
      windowTitle: "Supplier Portal",
      imageRef: origPath,
      rawAccessibilityText: "SECRET_ACCOUNT_9981",
      includeAccessibilityText: false,
    });
    editWindowCapturePreview(dataDir, preview.id, {
      crop: { x: 2, y: 2, width: 8, height: 6 },
      maskedImageRegions: [{ x: 3, y: 3, width: 3, height: 2 }],
      includeAccessibilityText: false,
    });
    const committed = commitWindowCaptureToDraft(dataDir, preview.id);
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    const capDraftKey = committed.draft.key;
    upsertQuestionDraft(dataDir, { projectId: "proj1", jobId: "job-A", questionId: "q-delivery", text: "Verify cropped delivery date" });

    // 1. Rejected delivery MUST preserve draft intact!
    const failRes = await deliverQuestionDraft(dataDir, capDraftKey, async () => { throw new Error("Network down"); });
    expect(failRes.ok).toBe(false);
    expect(readCaptureState(dataDir).drafts[capDraftKey]?.text).toBe("Verify cropped delivery date");

    // 2. IPC-only acknowledgement MUST NOT clear draft!
    const ipcOnlyRes = await deliverQuestionDraft(dataDir, capDraftKey, async () => ({ ipcAck: true, accepted: false }));
    expect(ipcOnlyRes.ok).toBe(false);
    expect(readCaptureState(dataDir).drafts[capDraftKey]?.text).toBe("Verify cropped delivery date");
    expect(readCaptureState(dataDir).drafts[capDraftKey]?.attachments).toHaveLength(1);

    // 3. Accepted delivery: decode received PNG bytes, verify 8x6 crop & black masked pixels, verify NO local path & NO excluded a11y text!
    let receivedPayload: unknown = null;
    const okRes = await deliverQuestionDraft(dataDir, capDraftKey, async (payload) => {
      receivedPayload = payload;
      const att = payload.attachments[0]!;
      expect(att.imageBytes).toBeInstanceOf(Buffer);
      expect(att.accessibilityText).toBeUndefined();
      expect(JSON.stringify(payload)).not.toContain("SECRET_ACCOUNT_9981");
      expect(JSON.stringify(payload)).not.toContain(origPath);
      const decoded = decodeSimplePng(att.imageBytes!)!;
      expect(decoded.width).toBe(8);
      expect(decoded.height).toBe(6);
      // Original (3,3) maps to cropped (1,1) -> MUST be opaque black [0,0,0,255]
      const maskedIdx = (1 * 8 + 1) * 4;
      expect([decoded.rgba[maskedIdx], decoded.rgba[maskedIdx + 1], decoded.rgba[maskedIdx + 2], decoded.rgba[maskedIdx + 3]]).toEqual([0, 0, 0, 255]);
      // Original (2,2) maps to cropped (0,0) -> MUST stay unmasked red [200,40,40,255]
      expect([decoded.rgba[0], decoded.rgba[1], decoded.rgba[2], decoded.rgba[3]]).toEqual([200, 40, 40, 255]);
      return { accepted: true, receiptId: "srv-msg-101" };
    });
    expect(okRes.ok).toBe(true);
    expect(receivedPayload).not.toBeNull();
    // Job B draft stayed completely untouched!
    expect(readCaptureState(dataDir).drafts[dJobB.key]?.text).toBe("Unrelated job B answer");

    // 4. Proposal 20: dictation creates editable instruction requiring explicit send and retains text on rejection
    const dict = createDictationInstruction(dataDir, { workerId: "builder-1", transcript: "check sheet B" });
    expect(dict.dictation.sent).toBe(false);
    const rejectedDict = await sendDictationInstruction(dataDir, dict.dictation.id, "Check sheet B row 4", async () => ({ accepted: false, error: "Offline" }));
    expect(rejectedDict.ok).toBe(false);
    if (!rejectedDict.ok) expect(rejectedDict.retainedText).toBe("Check sheet B row 4");
    const sentDict = await sendDictationInstruction(dataDir, dict.dictation.id, "Check sheet B row 4", async () => ({ accepted: true, receiptId: "dict-rcpt-1" }));
    expect(sentDict.ok).toBe(true);
  });
});
