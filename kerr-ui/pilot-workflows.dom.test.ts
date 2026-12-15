// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyLayoutToDocument,
  captureDomFocusBookmark,
  CaptureSharePanel,
  DebugComparatorPanel,
  DelegationInboxPanel,
  QuietWorkspacePanel,
  restoreDomFocusBookmark,
  SelectiveReviewPanel,
} from "./PilotWorkflowPanels";
import { QuickAsk } from "./QuickAsk";
import type { Profile } from "./client";

const sampleProfiles: Profile[] = [
  { id: "lead-1", name: "Kerr Lead", role: "Lead", model: "gpt-5", status: "ready" } as unknown as Profile,
];

function mockFetch(responses: Record<string, unknown>) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    const key = body?.action ? `${url}#${String(body.action)}` : url;
    const payload = responses[key] ?? responses[url] ?? {};
    return {
      ok: true,
      status: 200,
      json: async () => payload,
    } as Response;
  });
}

describe("Phase C2/C3 dedicated workflow panels and QuickAsk capture/share", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = mockFetch({
      "/api/kerr/pilot/capture": {
        drafts: {},
        activeProjectId: "default",
        captures: {},
        micState: "idle",
        dictations: [],
        uploadCount: 0,
      },
      "/api/kerr/pilot/capture#share-status": {
        status: {
          platformSupported: true,
          protocolRegistered: false,
          sendToShortcutPath: "C:\\SendTo\\Send to Kerr Quick Ask.lnk",
          sendToRegistered: false,
          helperScriptPath: "C:\\kerr\\bridge.ps1",
          executablePath: "C:\\Kerr.exe",
        },
      },
      "/api/kerr/pilot/capture#list-windows": {
        ok: true,
        windows: [{ hwnd: "1234", title: "Demo Window", processName: "notepad", width: 800, height: 600 }],
      },
      "/api/kerr/pilot/debug": { actions: {}, investigations: {} },
      "/api/kerr/pilot/review": { drafts: {}, forks: {}, operations: {}, queue: [] },
      "/api/kerr/pilot/delegation": {
        advisorOpinions: [],
        directQuestions: [],
        discoveries: [],
        handoffBudgets: {},
        disconnectedWorkers: [],
      },
      "/api/kerr/pilot/routines": { receipts: [], approvals: {}, fieldGuides: {} },
      "/api/kerr/pilot/workspace": { layouts: {}, focusStack: [], quietMode: false, parkedSessionIds: [] },
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete (window as { ogb?: unknown }).ogb;
  });

  it("renders all 5 dedicated Luxury Noir workflow panels cleanly", () => {
    const panels = [
      { el: createElement(CaptureSharePanel, { profiles: sampleProfiles }), text: "Capture & Share" },
      { el: createElement(DebugComparatorPanel, { defaultCwd: "C:/repo" }), text: "Debug Comparator" },
      { el: createElement(SelectiveReviewPanel, { profiles: sampleProfiles }), text: "Selective Review & Safe Undo" },
      { el: createElement(DelegationInboxPanel, { profiles: sampleProfiles }), text: "Delegation Inbox" },
      { el: createElement(QuietWorkspacePanel), text: "Quiet Routines & Workspace Layout" },
    ];
    for (const item of panels) {
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      try {
        flushSync(() => root.render(item.el));
        expect(host.textContent).toContain(item.text);
      } finally {
        flushSync(() => root.unmount());
        host.remove();
      }
    }
  });

  it("stages incoming Windows Share payloads locally in QuickAsk and exposes Capture button", () => {
    let shareCb: ((payload: { kind: string; via: string; label: string; url?: string }) => void) | null = null;
    const resize = vi.fn(async () => true);
    (window as { ogb?: unknown }).ogb = {
      kerrQuick: {
        ask: vi.fn(async () => ({ ok: true })),
        close: vi.fn(async () => undefined),
        resize,
        onShown: () => () => undefined,
        onAsk: () => () => undefined,
        onShare: (cb: (payload: { kind: string; via: string; label: string; url?: string }) => void) => {
          shareCb = cb;
          return () => { shareCb = null; };
        },
      },
    };

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      flushSync(() => root.render(createElement(QuickAsk)));
      expect(host.textContent).toContain("Capture");
      expect(shareCb).not.toBeNull();
      flushSync(() => {
        shareCb?.({ kind: "link", via: "windows-share", label: "Spec Doc", url: "https://example.com/spec" });
      });
      expect(host.textContent).toContain("link: Spec Doc");
      expect(host.textContent).toContain("Staged locally from Windows Share");
      expect(resize).toHaveBeenCalledWith(310);
    } finally {
      flushSync(() => root.unmount());
      host.remove();
    }
  });

  it("37 & 38: applies data-only layout to document and restores real DOM focus, selection range, scrollTop, and nearest heading fallback", () => {
    applyLayoutToDocument({
      screenSize: "wide",
      description: "Wide layout",
      panes: [{ id: "draft", slot: "main", widthPercent: 60 }, { id: "review", slot: "right", widthPercent: 40 }],
      zoom: 1,
      reducedMotion: true,
      executable: false,
      previewOnly: false,
      updatedAt: 1,
    });
    expect(document.documentElement.dataset.kerrLayoutScreen).toBe("wide");
    expect(document.documentElement.dataset.kerrReducedMotion).toBe("true");

    const wrap = document.createElement("div");
    wrap.innerHTML = `<h2 id="sec-h2">Review section</h2><textarea id="draft-box">Hello Friday delivery world</textarea>`;
    document.body.append(wrap);
    try {
      const box = document.getElementById("draft-box") as HTMLTextAreaElement;
      box.focus();
      box.setSelectionRange(6, 12);
      box.scrollTop = 42;
      const captured = captureDomFocusBookmark("work-hub");
      expect(captured).toMatchObject({ view: "work-hub", controlId: "draft-box", selectionStart: 6, selectionEnd: 12, scrollTop: 42 });

      box.blur();
      const restored = restoreDomFocusBookmark({ ...captured, id: "foc-1", savedAt: 1 });
      expect(restored.restored).toBe(true);
      expect(document.activeElement).toBe(box);
      expect(box.selectionStart).toBe(6);
      expect(box.selectionEnd).toBe(12);
      expect(box.scrollTop).toBe(42);

      // Missing control -> focuses nearest safe heading and explains what changed!
      box.remove();
      const fallback = restoreDomFocusBookmark({ ...captured, id: "foc-2", savedAt: 2 });
      expect(fallback.restored).toBe(false);
      expect(fallback.fallbackHeading).toBe("Review section");
      expect(document.activeElement?.id).toBe("sec-h2");
    } finally {
      wrap.remove();
    }
  });
});
