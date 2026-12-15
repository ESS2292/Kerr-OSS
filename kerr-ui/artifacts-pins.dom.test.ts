// @vitest-environment happy-dom
import { webcrypto } from "node:crypto";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ArtifactsPanel } from "./ArtifactsPanel";
import type { ArtifactItem } from "./artifacts";

const imageItem: ArtifactItem = {
  id: "img:bot:thread-1:msg-10:/mock/screen.png",
  title: "screen.png",
  path: "/mock/screen.png",
  kind: "image",
  botId: "bot-1",
  threadId: "thread-1",
  messageId: "msg-10",
  at: 100,
};

const docItem: ArtifactItem = {
  id: "doc:bot:thread-1:msg-11:/mock/spec.txt",
  title: "spec.txt",
  path: "/mock/spec.txt",
  kind: "file",
  botId: "bot-1",
  threadId: "thread-1",
  messageId: "msg-11",
  at: 200,
};

function setInput(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

it("persists two visual notes at two widths, repeats on a paragraph, batches feedback, and restores focus", async () => {
  const actGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  actGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  sessionStorage.clear();

  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);

  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/kerr/artifacts") return Response.json({ items: [imageItem, docItem] });
    if (url.includes("/messages/msg-10/file")) {
      return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { "content-type": "image/png" } });
    }
    if (url.includes("/messages/msg-11/file")) {
      return new Response("First paragraph about onboarding.\n\nSecond paragraph about pricing.", { status: 200, headers: { "content-type": "text/plain" } });
    }
    return Response.json({ ok: true, job: { id: "JOB-001", revision: 1, pins: [] } });
  });

  const objectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:phase2-test");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  const sentBatches: Array<{ feedback: string; count: number; threadId: string }> = [];
  const onPinFeedback = vi.fn(async (feedback: string, pins: readonly unknown[], item: ArtifactItem) => {
    sentBatches.push({ feedback, count: pins.length, threadId: item.threadId });
  });

  const panel = () => createElement(ArtifactsPanel, { onOpen: () => undefined, onPinFeedback });
  const clickText = async (pattern: string | RegExp) => {
    const btn = [...host.querySelectorAll("button")].find((b) => {
      const txt = b.textContent?.trim() ?? "";
      return typeof pattern === "string" ? txt === pattern : pattern.test(txt);
    });
    expect(btn, `Expected button matching ${String(pattern)}`).toBeDefined();
    await act(async () => btn!.click());
    return btn!;
  };

  try {
    await act(async () => root.render(panel()));
    await clickText(/screen\.png/);
    await vi.waitFor(() => expect(host.querySelector("img.artifact-reader-image")).not.toBeNull());

    // Enable Design Mode and add visual note #1 at Desktop width.
    await clickText("Design Mode");
    const img = host.querySelector("img.artifact-reader-image") as HTMLImageElement;
    await act(async () => img.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 20, clientY: 30 })));
    const noteInput1 = host.querySelector('input[aria-label="Review note"]') as HTMLInputElement;
    await act(async () => setInput(noteInput1, "Align header logo"));
    await clickText("Save note");

    // Switch to Mobile (390px) width and add visual note #2.
    await clickText("Mobile (390px)");
    expect(host.querySelector(".design-preview-wrap.width-mobile")).not.toBeNull();
    await act(async () => img.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 60, clientY: 70 })));
    const noteInput2 = host.querySelector('input[aria-label="Review note"]') as HTMLInputElement;
    await act(async () => setInput(noteInput2, "Stack CTA buttons on mobile"));
    await clickText("Save note");

    // Unmount and remount: both notes must persist across reload/tab switch!
    await act(async () => root.render(null));
    await act(async () => root.render(panel()));
    await clickText(/screen\.png/);
    await vi.waitFor(() => expect(host.textContent).toContain("Send 2 notes to turn"));
    expect(host.textContent).toContain("Align header logo");
    expect(host.textContent).toContain("Stack CTA buttons on mobile");

    // Send both visual notes together back to the originating turn and verify focus restores!
    await clickText("Send 2 notes to turn");
    await vi.waitFor(() => expect(sentBatches).toHaveLength(1));
    expect(sentBatches[0]!.count).toBe(2);
    expect(sentBatches[0]!.threadId).toBe("thread-1");
    expect(sentBatches[0]!.feedback).toContain("Align header logo");
    expect(sentBatches[0]!.feedback).toContain("Stack CTA buttons on mobile");
    expect(sentBatches[0]!.feedback).toContain("mobile 390x844");
    expect(document.activeElement).toBe(host.querySelector('[data-testid="design-mode-toggle"]'));

    // Repeat on a paragraph in the text artifact!
    await clickText(/spec\.txt/);
    await vi.waitFor(() => expect(host.querySelector('[data-testid="paragraph-pin-toggle"]')).not.toBeNull());
    await clickText("Pin paragraph");
    await clickText(/Second paragraph about pricing/);
    const paraInput = host.querySelector('input[aria-label="Review note"]') as HTMLInputElement;
    await act(async () => setInput(paraInput, "Add enterprise tier note"));
    await clickText("Save note");
    await clickText("Send 1 note to turn");
    await vi.waitFor(() => expect(sentBatches).toHaveLength(2));
    expect(sentBatches[1]!.feedback).toContain("[paragraph] Paragraph 2");
    expect(sentBatches[1]!.feedback).toContain("Add enterprise tier note");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    sessionStorage.clear();
    objectUrl.mockRestore();
    revoke.mockRestore();
    vi.unstubAllGlobals();
  }
});
